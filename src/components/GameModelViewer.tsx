import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { OBJLoader } from 'three/examples/jsm/loaders/OBJLoader.js';
import { MTLLoader } from 'three/examples/jsm/loaders/MTLLoader.js';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import {
  Box,
  Camera,
  Check,
  Eye,
  EyeOff,
  Grid,
  Layers,
  Loader2,
  MessageSquarePlus,
  Palette,
  Pause,
  Play,
  Gauge,
  RefreshCw,
  Wrench,
  RotateCw,
  Sun,
  Triangle,
} from 'lucide-react';
import {
  auditModelBudget,
  buildOptimizationPrompt,
  computeContactSheetLayout,
  TURNAROUND_VIEWS,
  type ModelBudgetProfile,
  type TextureDimInfo,
} from '../utils/gameStageTools';
import { buildLocalDirAssetUrl, withAssetCacheBust } from '../utils/threadAssets';

export type LightingPreset = 'studio' | 'sunset' | 'night' | 'unlit';
export type CameraPreset = 'hero' | 'front' | 'back' | 'left' | 'right' | 'side' | 'top';
export type ShadingMode =
  | 'pbr'
  | 'normals'
  | 'clay'
  | 'uv'
  | 'wire-overlay'
  | 'albedo'
  | 'roughness'
  | 'metalness'
  | 'emissive';

export type PbrChannelMode = 'albedo' | 'roughness' | 'metalness' | 'emissive';

export interface MaterialChannelSlot {
  label: string;
  resolution?: string;
}

export interface MaterialNodeInfo {
  uuid: string;
  name: string;
  colorHex: string | null;
  roughness: number | null;
  metalness: number | null;
  channels: MaterialChannelSlot[];
}

export interface ModelStats {
  triangles: number;
  vertices: number;
  meshes: number;
  materials: number;
  animations: number;
  width: number;
  height: number;
  depth: number;
}

export interface MeshNodeInfo {
  uuid: string;
  name: string;
  triangles: number;
  visible: boolean;
}

interface GameModelViewerProps {
  src: string;
  rawSource?: string;
  isLocalFile?: boolean;
  filename: string;
  extension: string;
  reloadNonce?: number;
  compact?: boolean;
  className?: string;
  onStatsReady?: (stats: ModelStats) => void;
  onSendSnapshotToChat?: (dataUri: string, filename: string) => Promise<void> | void;
  onPrefillPrompt?: (prompt: string) => void;
}

function formatCompactCount(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}

function formatDim(n: number): string {
  if (!Number.isFinite(n)) return '0';
  if (n >= 100) return n.toFixed(0);
  if (n >= 10) return n.toFixed(1);
  return n.toFixed(2);
}

function createUvCheckerTexture(): THREE.CanvasTexture {
  const size = 512;
  const cells = 8;
  const cellPx = size / cells;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const palette = ['#1e293b', '#334155', '#0f766e', '#1d4ed8'];
    for (let y = 0; y < cells; y += 1) {
      for (let x = 0; x < cells; x += 1) {
        const isEven = (x + y) % 2 === 0;
        ctx.fillStyle = isEven ? '#e2e8f0' : palette[(x + y * 2) % palette.length];
        ctx.fillRect(x * cellPx, y * cellPx, cellPx, cellPx);
        ctx.strokeStyle = 'rgba(15,23,42,0.45)';
        ctx.lineWidth = 2;
        ctx.strokeRect(x * cellPx + 1, y * cellPx + 1, cellPx - 2, cellPx - 2);
        ctx.fillStyle = isEven ? '#0f172a' : '#f8fafc';
        ctx.font = 'bold 18px monospace';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        const label = `${String.fromCharCode(65 + x)}${y + 1}`;
        ctx.fillText(label, x * cellPx + cellPx / 2, y * cellPx + cellPx / 2);
      }
    }
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 4;
  return tex;
}

function formatTextureRes(tex: unknown): string | undefined {
  if (!tex || typeof tex !== 'object') return undefined;
  const img = (tex as { image?: { width?: number; height?: number } }).image;
  if (!img || typeof img.width !== 'number' || typeof img.height !== 'number') return undefined;
  if (img.width <= 0 || img.height <= 0) return undefined;
  return img.width === img.height ? `${img.width}²` : `${img.width}×${img.height}`;
}

function inspectMaterialNode(mat: THREE.Material, fallbackIdx: number): MaterialNodeInfo {
  const std = mat as THREE.MeshStandardMaterial;
  const channels: MaterialChannelSlot[] = [];
  const slots: Array<[string, unknown]> = [
    ['Albedo', std.map],
    ['Normal', std.normalMap],
    ['Rough', std.roughnessMap],
    ['Metal', std.metalnessMap],
    ['AO', std.aoMap],
    ['Emissive', std.emissiveMap],
  ];
  for (const [label, tex] of slots) {
    if (tex) {
      channels.push({ label, resolution: formatTextureRes(tex) });
    }
  }
  return {
    uuid: mat.uuid,
    name: mat.name || `Material ${fallbackIdx}`,
    colorHex: std.color instanceof THREE.Color ? `#${std.color.getHexString()}` : null,
    roughness: typeof std.roughness === 'number' ? std.roughness : null,
    metalness: typeof std.metalness === 'number' ? std.metalness : null,
    channels,
  };
}

function createChannelOverrideMaterial(
  orig: THREE.Material,
  mode: PbrChannelMode
): THREE.MeshBasicMaterial {
  const std = orig as THREE.MeshStandardMaterial;
  if (mode === 'albedo') {
    return new THREE.MeshBasicMaterial({
      color: std.color instanceof THREE.Color ? std.color.clone() : new THREE.Color(0xffffff),
      map: std.map ?? null,
      side: orig.side,
      transparent: orig.transparent,
      opacity: orig.opacity,
      alphaTest: orig.alphaTest,
    });
  }
  if (mode === 'roughness') {
    const r = typeof std.roughness === 'number' ? std.roughness : 0.5;
    return new THREE.MeshBasicMaterial({
      color: std.roughnessMap ? new THREE.Color(0xffffff) : new THREE.Color(r, r, r),
      map: std.roughnessMap ?? null,
      side: orig.side,
    });
  }
  if (mode === 'metalness') {
    const m = typeof std.metalness === 'number' ? std.metalness : 0.0;
    return new THREE.MeshBasicMaterial({
      color: std.metalnessMap ? new THREE.Color(0xffffff) : new THREE.Color(m, m, m),
      map: std.metalnessMap ?? null,
      side: orig.side,
    });
  }
  return new THREE.MeshBasicMaterial({
    color: std.emissive instanceof THREE.Color ? std.emissive.clone() : new THREE.Color(0x000000),
    map: std.emissiveMap ?? null,
    side: orig.side,
  });
}

function createHumanScaleReference(): THREE.Group {
  const group = new THREE.Group();
  group.name = '__human_scale_ref_1_8m__';
  const mat = new THREE.MeshStandardMaterial({
    color: 0x38bdf8,
    roughness: 0.55,
    metalness: 0.1,
    transparent: true,
    opacity: 0.34,
  });

  // Total height = 1.80m (legs 0.88m + torso 0.62m + neck/head 0.30m)
  const addPart = (geo: THREE.BufferGeometry, x: number, y: number, z: number) => {
    const m = new THREE.Mesh(geo, mat);
    m.position.set(x, y, z);
    group.add(m);
  };

  addPart(new THREE.CylinderGeometry(0.065, 0.055, 0.88, 10), -0.1, 0.44, 0);
  addPart(new THREE.CylinderGeometry(0.065, 0.055, 0.88, 10), 0.1, 0.44, 0);
  addPart(new THREE.BoxGeometry(0.38, 0.60, 0.20), 0, 1.18, 0);
  addPart(new THREE.CylinderGeometry(0.048, 0.042, 0.64, 10), -0.25, 1.15, 0);
  addPart(new THREE.CylinderGeometry(0.048, 0.042, 0.64, 10), 0.25, 1.15, 0);
  addPart(new THREE.SphereGeometry(0.115, 14, 12), 0, 1.685, 0);
  return group;
}

function disposeObject3D(root: THREE.Object3D): void {
  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (mesh.geometry) {
      mesh.geometry.dispose();
    }
    if (mesh.material) {
      const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      for (const m of mats) {
        const matRec = m as unknown as Record<string, unknown>;
        for (const val of Object.values(matRec)) {
          if (val instanceof THREE.Texture) {
            val.dispose();
          }
        }
        m.dispose();
      }
    }
  });
}

export function GameModelViewer({
  src,
  rawSource,
  isLocalFile = false,
  filename,
  extension,
  reloadNonce = 0,
  compact = false,
  className = '',
  onStatsReady,
  onSendSnapshotToChat,
  onPrefillPrompt,
}: GameModelViewerProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [stats, setStats] = useState<ModelStats | null>(null);
  const [meshNodes, setMeshNodes] = useState<MeshNodeInfo[]>([]);
  const [meshTreeOpen, setMeshTreeOpen] = useState(false);
  const [materialNodes, setMaterialNodes] = useState<MaterialNodeInfo[]>([]);
  const [materialsOpen, setMaterialsOpen] = useState(false);
  const [textureDims, setTextureDims] = useState<TextureDimInfo[]>([]);
  const [auditOpen, setAuditOpen] = useState(false);
  const [auditProfile, setAuditProfile] = useState<ModelBudgetProfile>('pc');

  const [shadingMode, setShadingMode] = useState<ShadingMode>('pbr');
  const [showGrid, setShowGrid] = useState(true);
  const [showAxes, setShowAxes] = useState(false);
  const [showBBox, setShowBBox] = useState(false);
  const [showSkeleton, setShowSkeleton] = useState(false);
  const [showScaleRef, setShowScaleRef] = useState(false);
  const [boneCount, setBoneCount] = useState(0);
  const [autoRotate, setAutoRotate] = useState(false);
  const [lighting, setLighting] = useState<LightingPreset>('studio');
  const [sentSnap, setSentSnap] = useState(false);
  const [sentSheet, setSentSheet] = useState(false);

  const [clipNames, setClipNames] = useState<string[]>([]);
  const [activeClipIdx, setActiveClipIdx] = useState(0);
  const [playingAnim, setPlayingAnim] = useState(true);
  const [animSpeed, setAnimSpeed] = useState(1);
  const [animTime, setAnimTime] = useState(0);
  const [animDuration, setAnimDuration] = useState(0);

  const stateRef = useRef({
    shadingMode,
    showGrid,
    showAxes,
    showBBox,
    showSkeleton,
    showScaleRef,
    autoRotate,
    lighting,
    activeClipIdx,
    playingAnim,
    animSpeed,
  });
  stateRef.current = {
    shadingMode,
    showGrid,
    showAxes,
    showBBox,
    showSkeleton,
    showScaleRef,
    autoRotate,
    lighting,
    activeClipIdx,
    playingAnim,
    animSpeed,
  };

  const sceneApiRef = useRef<{
    setCameraPreset: (preset: CameraPreset) => void;
    applyVisualFlags: () => void;
    selectClip: (idx: number) => void;
    seekAnim: (timeSec: number) => void;
    captureDataUrl: () => string;
    captureTurnaroundSheet: (title: string, subtitle: string) => string;
    toggleMeshVisibility: (uuid: string) => void;
    showAllMeshes: () => void;
  } | null>(null);

  useEffect(() => {
    sceneApiRef.current?.applyVisualFlags();
  }, [shadingMode, showGrid, showAxes, showBBox, showSkeleton, showScaleRef, autoRotate, lighting]);

  useEffect(() => {
    sceneApiRef.current?.selectClip(activeClipIdx);
  }, [activeClipIdx]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    let disposed = false;
    setLoading(true);
    setError(null);
    setStats(null);
    setMeshNodes([]);
    setMaterialNodes([]);
    setTextureDims([]);
    setClipNames([]);
    setActiveClipIdx(0);
    setBoneCount(0);
    setAnimTime(0);
    setAnimDuration(0);

    const width = Math.max(container.clientWidth, 240);
    const height = Math.max(container.clientHeight, 220);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x07090e);

    const camera = new THREE.PerspectiveCamera(42, width / height, 0.01, 2000);
    camera.position.set(2.8, 2.0, 2.8);

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({
        antialias: true,
        alpha: false,
        preserveDrawingBuffer: true,
        powerPreference: 'high-performance',
      });
    } catch {
      setLoading(false);
      setError('WebGL is unavailable in this browser context.');
      return;
    }

    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(width, height);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.1;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    container.innerHTML = '';
    container.appendChild(renderer.domElement);
    renderer.domElement.style.display = 'block';
    renderer.domElement.style.width = '100%';
    renderer.domElement.style.height = '100%';

    const pmrem = new THREE.PMREMGenerator(renderer);
    const envTarget = pmrem.fromScene(new RoomEnvironment(), 0.04);
    scene.environment = envTarget.texture;

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.07;
    controls.screenSpacePanning = true;
    controls.minDistance = 0.05;
    controls.maxDistance = 500;

    // Debug materials (disposed on unmount)
    const normalMat = new THREE.MeshNormalMaterial({ flatShading: false });
    const clayMat = new THREE.MeshStandardMaterial({
      color: 0xd4d4d8,
      roughness: 0.78,
      metalness: 0.05,
    });
    const uvTexture = createUvCheckerTexture();
    const uvMat = new THREE.MeshStandardMaterial({
      map: uvTexture,
      roughness: 0.65,
      metalness: 0.05,
    });
    const wireOverlayMat = new THREE.LineBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.55,
    });

    // Lights
    const hemiLight = new THREE.HemisphereLight(0xdbeafe, 0x1e293b, 0.9);
    scene.add(hemiLight);

    const keyLight = new THREE.DirectionalLight(0xffffff, 2.2);
    keyLight.position.set(5, 8, 6);
    keyLight.castShadow = true;
    keyLight.shadow.mapSize.set(1024, 1024);
    scene.add(keyLight);

    const rimLight = new THREE.DirectionalLight(0x60a5fa, 1.0);
    rimLight.position.set(-6, 4, -5);
    scene.add(rimLight);

    const unlitAmbient = new THREE.AmbientLight(0xffffff, 0.0);
    scene.add(unlitAmbient);

    // Helpers
    const gridHelper = new THREE.GridHelper(10, 20, 0x334155, 0x1e293b);
    gridHelper.visible = stateRef.current.showGrid;
    scene.add(gridHelper);

    const axesHelper = new THREE.AxesHelper(1.5);
    axesHelper.visible = stateRef.current.showAxes;
    scene.add(axesHelper);

    let boxHelper: THREE.BoxHelper | null = null;
    let skeletonHelper: THREE.SkeletonHelper | null = null;
    const scaleRefGroup = createHumanScaleReference();
    scaleRefGroup.visible = stateRef.current.showScaleRef;
    scene.add(scaleRefGroup);
    let loadedRoot: THREE.Object3D | null = null;
    let mixer: THREE.AnimationMixer | null = null;
    let clips: THREE.AnimationClip[] = [];
    let currentAction: THREE.AnimationAction | null = null;
    let frameRadius = 2.0;
    let frameCenterY = 0.75;

    const originalMaterials = new Map<THREE.Mesh, THREE.Material | THREE.Material[]>();
    const channelOverrideCache = new Map<string, THREE.MeshBasicMaterial>();

    const getChannelMat = (
      orig: THREE.Material | THREE.Material[],
      mode: PbrChannelMode
    ): THREE.Material | THREE.Material[] => {
      const resolveOne = (m: THREE.Material) => {
        const key = `${m.uuid}:${mode}`;
        let cached = channelOverrideCache.get(key);
        if (!cached) {
          cached = createChannelOverrideMaterial(m, mode);
          channelOverrideCache.set(key, cached);
        }
        return cached;
      };
      return Array.isArray(orig) ? orig.map(resolveOne) : resolveOne(orig);
    };
    const wireOverlays: THREE.LineSegments[] = [];
    const meshByUuid = new Map<string, THREE.Mesh>();

    const fitCamera = (preset: CameraPreset) => {
      const dist = Math.max(frameRadius * 2.35, 0.6);
      const target = new THREE.Vector3(0, frameCenterY, 0);
      if (preset === 'front') {
        camera.position.set(0, frameCenterY, dist);
      } else if (preset === 'back') {
        camera.position.set(0, frameCenterY, -dist);
      } else if (preset === 'left') {
        camera.position.set(-dist, frameCenterY, 0);
      } else if (preset === 'side' || preset === 'right') {
        camera.position.set(dist, frameCenterY, 0);
      } else if (preset === 'top') {
        camera.position.set(0, frameCenterY + dist * 1.15, 0.001);
      } else {
        camera.position.set(dist * 0.78, frameCenterY + dist * 0.48, dist * 0.78);
      }
      controls.target.copy(target);
      camera.near = Math.max(dist / 500, 0.005);
      camera.far = Math.max(dist * 60, 200);
      camera.updateProjectionMatrix();
      controls.update();
    };

    const applyVisualFlags = () => {
      const s = stateRef.current;
      gridHelper.visible = s.showGrid;
      axesHelper.visible = s.showAxes;
      if (boxHelper) boxHelper.visible = s.showBBox;
      if (skeletonHelper) skeletonHelper.visible = s.showSkeleton;
      scaleRefGroup.visible = s.showScaleRef;
      controls.autoRotate = s.autoRotate;
      controls.autoRotateSpeed = 2.2;

      if (s.lighting === 'studio') {
        scene.background = new THREE.Color(0x07090e);
        scene.environment = envTarget.texture;
        hemiLight.color.setHex(0xdbeafe);
        hemiLight.groundColor.setHex(0x1e293b);
        hemiLight.intensity = 0.9;
        keyLight.color.setHex(0xffffff);
        keyLight.intensity = 2.2;
        keyLight.position.set(5, 8, 6);
        rimLight.color.setHex(0x60a5fa);
        rimLight.intensity = 1.0;
        unlitAmbient.intensity = 0;
        renderer.toneMappingExposure = 1.1;
      } else if (s.lighting === 'sunset') {
        scene.background = new THREE.Color(0x120d14);
        scene.environment = envTarget.texture;
        hemiLight.color.setHex(0xfdba74);
        hemiLight.groundColor.setHex(0x1e1b4b);
        hemiLight.intensity = 0.95;
        keyLight.color.setHex(0xffb067);
        keyLight.intensity = 2.8;
        keyLight.position.set(8, 3.5, 4);
        rimLight.color.setHex(0x818cf8);
        rimLight.intensity = 1.25;
        unlitAmbient.intensity = 0;
        renderer.toneMappingExposure = 1.15;
      } else if (s.lighting === 'night') {
        scene.background = new THREE.Color(0x04060c);
        scene.environment = envTarget.texture;
        hemiLight.color.setHex(0x38bdf8);
        hemiLight.groundColor.setHex(0x090d16);
        hemiLight.intensity = 0.45;
        keyLight.color.setHex(0x93c5fd);
        keyLight.intensity = 1.35;
        keyLight.position.set(-4, 7, 5);
        rimLight.color.setHex(0x34d399);
        rimLight.intensity = 1.6;
        unlitAmbient.intensity = 0;
        renderer.toneMappingExposure = 1.0;
      } else {
        scene.background = new THREE.Color(0x11141c);
        scene.environment = null;
        hemiLight.intensity = 0;
        keyLight.intensity = 0;
        rimLight.intensity = 0;
        unlitAmbient.intensity = 2.6;
        renderer.toneMappingExposure = 1.0;
      }

      // Apply shading debug mode cleanly without mutating original materials
      for (const [mesh, origMat] of originalMaterials.entries()) {
        if (s.shadingMode === 'normals') {
          mesh.material = normalMat;
        } else if (s.shadingMode === 'clay') {
          mesh.material = clayMat;
        } else if (s.shadingMode === 'uv') {
          mesh.material = uvMat;
        } else if (
          s.shadingMode === 'albedo' ||
          s.shadingMode === 'roughness' ||
          s.shadingMode === 'metalness' ||
          s.shadingMode === 'emissive'
        ) {
          mesh.material = getChannelMat(origMat, s.shadingMode);
        } else {
          mesh.material = origMat;
        }
      }

      for (const overlay of wireOverlays) {
        overlay.visible = s.shadingMode === 'wire-overlay';
      }
    };

    const selectClip = (idx: number) => {
      if (!mixer || clips.length === 0) return;
      const safeIdx = Math.max(0, Math.min(idx, clips.length - 1));
      if (currentAction) {
        currentAction.stop();
      }
      const clip = clips[safeIdx];
      currentAction = mixer.clipAction(clip);
      currentAction.reset().play();
      setAnimDuration(clip.duration || 0);
      setAnimTime(0);
    };

    const seekAnim = (timeSec: number) => {
      if (!mixer || !currentAction) return;
      const dur = currentAction.getClip().duration || 0;
      const clamped = Math.max(0, Math.min(dur, timeSec));
      currentAction.time = clamped;
      mixer.update(0);
      setAnimTime(clamped);
    };

    const captureDataUrl = () => {
      renderer.render(scene, camera);
      return renderer.domElement.toDataURL('image/png');
    };

    const captureTurnaroundSheet = (title: string, subtitle: string) => {
      const savedPos = camera.position.clone();
      const savedTarget = controls.target.clone();
      const savedAutoRotate = controls.autoRotate;
      const savedDamping = controls.enableDamping;

      controls.autoRotate = false;
      controls.enableDamping = false;

      const layout = computeContactSheetLayout({
        cellWidth: 480,
        cellHeight: 320,
        cols: 3,
        rows: 2,
        headerHeight: 44,
        gap: 8,
      });

      const sheet = document.createElement('canvas');
      sheet.width = layout.totalWidth;
      sheet.height = layout.totalHeight;
      const ctx = sheet.getContext('2d');
      if (!ctx) {
        controls.autoRotate = savedAutoRotate;
        controls.enableDamping = savedDamping;
        return captureDataUrl();
      }

      ctx.fillStyle = '#07090E';
      ctx.fillRect(0, 0, sheet.width, sheet.height);

      // Header bar
      ctx.fillStyle = '#0B0F1A';
      ctx.fillRect(0, 0, sheet.width, layout.headerHeight);
      ctx.strokeStyle = 'rgba(255,255,255,0.10)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, layout.headerHeight - 0.5);
      ctx.lineTo(sheet.width, layout.headerHeight - 0.5);
      ctx.stroke();

      ctx.font = '600 14px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.fillStyle = '#F4F4F5';
      ctx.textBaseline = 'middle';
      ctx.textAlign = 'left';
      ctx.fillText(`6-VIEW TURNAROUND · ${title}`, 14, layout.headerHeight / 2);

      if (subtitle) {
        ctx.font = '500 12px ui-monospace, SFMono-Regular, Menlo, monospace';
        ctx.fillStyle = '#A1A1AA';
        ctx.textAlign = 'right';
        ctx.fillText(subtitle, sheet.width - 14, layout.headerHeight / 2);
      }

      const srcW = renderer.domElement.width || 1;
      const srcH = renderer.domElement.height || 1;

      TURNAROUND_VIEWS.forEach((view, idx) => {
        const cell = layout.cells[idx];
        if (!cell) return;
        fitCamera(view.preset);
        renderer.render(scene, camera);

        ctx.save();
        ctx.beginPath();
        ctx.rect(cell.x, cell.y, cell.width, cell.height);
        ctx.clip();

        ctx.fillStyle = '#07090E';
        ctx.fillRect(cell.x, cell.y, cell.width, cell.height);

        // Aspect-fit source WebGL canvas into the cell without distortion
        const scale = Math.min(cell.width / srcW, cell.height / srcH);
        const drawW = srcW * scale;
        const drawH = srcH * scale;
        const drawX = cell.x + (cell.width - drawW) / 2;
        const drawY = cell.y + (cell.height - drawH) / 2;
        ctx.drawImage(renderer.domElement, drawX, drawY, drawW, drawH);

        // Angle pill badge
        ctx.font = '600 11px ui-monospace, SFMono-Regular, Menlo, monospace';
        const textW = ctx.measureText(view.label).width;
        const badgeW = textW + 14;
        const badgeH = 20;
        ctx.fillStyle = 'rgba(0,0,0,0.72)';
        ctx.fillRect(cell.x + 8, cell.y + 8, badgeW, badgeH);
        ctx.strokeStyle = 'rgba(255,255,255,0.16)';
        ctx.lineWidth = 1;
        ctx.strokeRect(cell.x + 8.5, cell.y + 8.5, badgeW - 1, badgeH - 1);
        ctx.fillStyle = '#E4E4E7';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText(view.label, cell.x + 15, cell.y + 8 + badgeH / 2);

        ctx.restore();

        // Cell frame border
        ctx.strokeStyle = 'rgba(255,255,255,0.12)';
        ctx.lineWidth = 1;
        ctx.strokeRect(cell.x + 0.5, cell.y + 0.5, cell.width - 1, cell.height - 1);
      });

      // Restore user camera seamlessly
      camera.position.copy(savedPos);
      controls.target.copy(savedTarget);
      controls.autoRotate = savedAutoRotate;
      controls.enableDamping = savedDamping;
      controls.update();
      renderer.render(scene, camera);

      return sheet.toDataURL('image/png');
    };

    const toggleMeshVisibility = (uuid: string) => {
      const mesh = meshByUuid.get(uuid);
      if (!mesh) return;
      mesh.visible = !mesh.visible;
      setMeshNodes((prev) =>
        prev.map((n) => (n.uuid === uuid ? { ...n, visible: mesh.visible } : n))
      );
    };

    const showAllMeshes = () => {
      for (const mesh of meshByUuid.values()) {
        mesh.visible = true;
      }
      setMeshNodes((prev) => prev.map((n) => ({ ...n, visible: true })));
    };

    sceneApiRef.current = {
      setCameraPreset: fitCamera,
      applyVisualFlags,
      selectClip,
      seekAnim,
      captureDataUrl,
      captureTurnaroundSheet,
      toggleMeshVisibility,
      showAllMeshes,
    };

    const attachLoadedModel = (root: THREE.Object3D, loadedClips: THREE.AnimationClip[]) => {
      if (disposed) {
        disposeObject3D(root);
        return;
      }

      let triangles = 0;
      let vertices = 0;
      let meshes = 0;
      const matSet = new Set<THREE.Material>();
      const collectedNodes: MeshNodeInfo[] = [];

      root.traverse((obj) => {
        const mesh = obj as THREE.Mesh;
        if (!mesh.isMesh || !mesh.geometry) return;
        meshes += 1;
        mesh.castShadow = true;
        mesh.receiveShadow = true;

        const pos = mesh.geometry.attributes.position;
        if (pos) vertices += pos.count;
        let meshTris = 0;
        if (mesh.geometry.index) {
          meshTris = Math.round(mesh.geometry.index.count / 3);
        } else if (pos) {
          meshTris = Math.round(pos.count / 3);
        }
        triangles += meshTris;

        if (mesh.material) {
          originalMaterials.set(mesh, mesh.material);
          const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
          for (const m of mats) matSet.add(m);
        }

        // Attach hidden wireframe overlay child for Wire+ inspection
        const wireGeo = new THREE.WireframeGeometry(mesh.geometry);
        const wireLines = new THREE.LineSegments(wireGeo, wireOverlayMat);
        wireLines.visible = stateRef.current.shadingMode === 'wire-overlay';
        wireLines.renderOrder = 2;
        mesh.add(wireLines);
        wireOverlays.push(wireLines);

        meshByUuid.set(mesh.uuid, mesh);
        collectedNodes.push({
          uuid: mesh.uuid,
          name: mesh.name || `Mesh ${meshes}`,
          triangles: meshTris,
          visible: mesh.visible,
        });
      });

      const box = new THREE.Box3().setFromObject(root);
      const size = new THREE.Vector3();
      const center = new THREE.Vector3();
      box.getSize(size);
      box.getCenter(center);

      root.position.x -= center.x;
      root.position.z -= center.z;
      root.position.y -= box.min.y;

      scene.add(root);
      loadedRoot = root;

      boxHelper = new THREE.BoxHelper(root, 0x38bdf8);
      boxHelper.visible = stateRef.current.showBBox;
      scene.add(boxHelper);

      let bonesFound = 0;
      root.traverse((obj) => {
        if ((obj as THREE.Bone).isBone) bonesFound += 1;
      });
      setBoneCount(bonesFound);
      if (bonesFound > 0) {
        skeletonHelper = new THREE.SkeletonHelper(root);
        skeletonHelper.visible = stateRef.current.showSkeleton;
        scene.add(skeletonHelper);
      }

      const sphere = new THREE.Sphere();
      new THREE.Box3().setFromObject(root).getBoundingSphere(sphere);
      frameRadius = Math.max(sphere.radius, 0.25);
      frameCenterY = Math.max(size.y * 0.5, 0.1);

      const gridScale = Math.max(1, Math.ceil(frameRadius * 1.2));
      gridHelper.scale.set(gridScale, 1, gridScale);
      axesHelper.scale.setScalar(Math.max(0.5, frameRadius * 0.7));
      scaleRefGroup.position.set(-Math.max(size.x * 0.6 + 0.55, 1.05), 0, 0);

      if (loadedClips.length > 0) {
        clips = loadedClips;
        mixer = new THREE.AnimationMixer(root);
        setClipNames(loadedClips.map((c, i) => c.name || `Clip ${i + 1}`));
        selectClip(0);
      }

      const computedStats: ModelStats = {
        triangles,
        vertices,
        meshes,
        materials: matSet.size,
        animations: loadedClips.length,
        width: size.x,
        height: size.y,
        depth: size.z,
      };
      const collectedMaterials = Array.from(matSet).map((m, idx) =>
        inspectMaterialNode(m, idx + 1)
      );
      setStats(computedStats);
      setMeshNodes(collectedNodes);
      const seenTex = new Set<string>();
      const collectedTexDims: TextureDimInfo[] = [];
      for (const m of matSet) {
        const std = m as THREE.MeshStandardMaterial;
        const slots: Array<[string, THREE.Texture | null | undefined]> = [
          ['Albedo', std.map],
          ['Normal', std.normalMap],
          ['Rough', std.roughnessMap],
          ['Metal', std.metalnessMap],
          ['AO', std.aoMap],
          ['Emissive', std.emissiveMap],
        ];
        for (const [label, tex] of slots) {
          if (!tex || seenTex.has(tex.uuid)) continue;
          seenTex.add(tex.uuid);
          const img = tex.image as { width?: number; height?: number } | undefined;
          if (img && typeof img.width === 'number' && typeof img.height === 'number' && img.width > 0 && img.height > 0) {
            collectedTexDims.push({ label, width: img.width, height: img.height });
          }
        }
      }
      setMaterialNodes(collectedMaterials);
      setTextureDims(collectedTexDims);
      onStatsReady?.(computedStats);

      applyVisualFlags();
      fitCamera('hero');
      setLoading(false);
    };

    const ext = extension.toLowerCase();
    const onLoadError = (err: unknown) => {
      if (disposed) return;
      const msg =
        err instanceof Error && err.message
          ? err.message
          : `Failed to load ${filename}`;
      setError(msg);
      setLoading(false);
    };

    // For local multi-file .gltf and .obj, use path-scoped /api/hermes/local-dir so
    // Three.js resolves sibling .bin, .mtl, and texture files automatically!
    const siblingBaseUrl =
      isLocalFile && rawSource && (ext === '.gltf' || ext === '.obj')
        ? buildLocalDirAssetUrl(rawSource)
        : null;
    const effectiveSrc = siblingBaseUrl
      ? withAssetCacheBust(siblingBaseUrl, reloadNonce)
      : src;

    if (ext === '.glb' || ext === '.gltf') {
      const loader = new GLTFLoader();
      loader.load(
        effectiveSrc,
        (gltf) => attachLoadedModel(gltf.scene, gltf.animations || []),
        undefined,
        onLoadError
      );
    } else if (ext === '.obj') {
      const loadObj = (materials?: MTLLoader.MaterialCreator) => {
        const loader = new OBJLoader();
        if (materials) loader.setMaterials(materials);
        loader.load(
          effectiveSrc,
          (obj) => {
            obj.traverse((child) => {
              const mesh = child as THREE.Mesh;
              if (mesh.isMesh && !mesh.material) {
                mesh.material = new THREE.MeshStandardMaterial({
                  color: 0xcbd5e1,
                  roughness: 0.55,
                  metalness: 0.15,
                });
              }
            });
            attachLoadedModel(obj, []);
          },
          undefined,
          onLoadError
        );
      };

      if (siblingBaseUrl) {
        const mtlUrl = siblingBaseUrl.replace(/\.obj$/i, '.mtl');
        const mtlLoader = new MTLLoader();
        mtlLoader.load(
          withAssetCacheBust(mtlUrl, reloadNonce),
          (materials) => {
            materials.preload();
            loadObj(materials);
          },
          undefined,
          () => loadObj()
        );
      } else {
        loadObj();
      }
    } else if (ext === '.stl') {
      const loader = new STLLoader();
      loader.load(
        effectiveSrc,
        (geometry) => {
          geometry.computeVertexNormals();
          const mat = new THREE.MeshStandardMaterial({
            color: 0x94a3b8,
            roughness: 0.42,
            metalness: 0.25,
          });
          const mesh = new THREE.Mesh(geometry, mat);
          const group = new THREE.Group();
          group.add(mesh);
          attachLoadedModel(group, []);
        },
        undefined,
        onLoadError
      );
    } else {
      setError(`Unsupported 3D format: ${ext}`);
      setLoading(false);
    }

    const resizeObserver = new ResizeObserver((entries) => {
      if (disposed) return;
      const rect = entries[0]?.contentRect;
      if (!rect || rect.width < 10 || rect.height < 10) return;
      camera.aspect = rect.width / rect.height;
      camera.updateProjectionMatrix();
      renderer.setSize(rect.width, rect.height, false);
    });
    resizeObserver.observe(container);

    const clock = new THREE.Clock();
    let rafId = 0;
    let animUiAcc = 0;
    const animate = () => {
      if (disposed) return;
      rafId = window.requestAnimationFrame(animate);
      const dt = Math.min(clock.getDelta(), 0.1);
      if (mixer && stateRef.current.playingAnim) {
        mixer.update(dt * stateRef.current.animSpeed);
        if (currentAction) {
          animUiAcc += dt;
          if (animUiAcc >= 0.065) {
            animUiAcc = 0;
            const dur = currentAction.getClip().duration || 0;
            setAnimTime(dur > 0 ? currentAction.time % dur : currentAction.time);
          }
        }
      }
      controls.update();
      renderer.render(scene, camera);
    };
    animate();

    return () => {
      disposed = true;
      sceneApiRef.current = null;
      window.cancelAnimationFrame(rafId);
      resizeObserver.disconnect();
      controls.dispose();
      // Restore original materials before disposing root so shared debug mats aren't double-disposed
      for (const [mesh, origMat] of originalMaterials.entries()) {
        mesh.material = origMat;
      }
      for (const overlay of wireOverlays) {
        overlay.geometry.dispose();
      }
      if (boxHelper) {
        scene.remove(boxHelper);
        boxHelper.geometry.dispose();
      }
      if (skeletonHelper) {
        scene.remove(skeletonHelper);
        skeletonHelper.geometry.dispose();
      }
      scene.remove(scaleRefGroup);
      disposeObject3D(scaleRefGroup);
      if (loadedRoot) {
        scene.remove(loadedRoot);
        disposeObject3D(loadedRoot);
      }
      for (const cachedMat of channelOverrideCache.values()) {
        cachedMat.dispose();
      }
      channelOverrideCache.clear();
      normalMat.dispose();
      clayMat.dispose();
      uvMat.dispose();
      uvTexture.dispose();
      wireOverlayMat.dispose();
      gridHelper.geometry.dispose();
      axesHelper.geometry.dispose();
      envTarget.dispose();
      pmrem.dispose();
      renderer.dispose();
      if (renderer.domElement.parentNode === container) {
        container.removeChild(renderer.domElement);
      }
    };
  }, [src, rawSource, isLocalFile, filename, extension, reloadNonce]);

  const cycleLighting = () => {
    const order: LightingPreset[] = ['studio', 'sunset', 'night', 'unlit'];
    setLighting((cur) => order[(order.indexOf(cur) + 1) % order.length]);
  };

  const handleDownloadSnapshot = () => {
    const dataUrl = sceneApiRef.current?.captureDataUrl();
    if (!dataUrl) return;
    const a = document.createElement('a');
    a.href = dataUrl;
    const stem = filename.replace(/\.[^.]+$/, '') || 'model';
    a.download = `${stem}-snapshot.png`;
    document.body.appendChild(a);
    a.click();
    a.remove();
  };

  const handleSendAngleToChat = async () => {
    if (!onSendSnapshotToChat) return;
    const dataUrl = sceneApiRef.current?.captureDataUrl();
    if (!dataUrl) return;
    const stem = filename.replace(/\.[^.]+$/, '') || 'model';
    await onSendSnapshotToChat(dataUrl, `${stem}-angle.png`);
    setSentSnap(true);
    window.setTimeout(() => setSentSnap(false), 1600);
  };

  const handleTurnaroundSheet = async (downloadOnly = false) => {
    const subtitle = stats
      ? `${formatCompactCount(stats.triangles)} tris · ${stats.meshes} ${
          stats.meshes === 1 ? 'mesh' : 'meshes'
        } · ${formatDim(stats.width)}×${formatDim(stats.height)}×${formatDim(stats.depth)}m`
      : '';
    const dataUrl = sceneApiRef.current?.captureTurnaroundSheet(filename, subtitle);
    if (!dataUrl) return;
    const stem = filename.replace(/\.[^.]+$/, '') || 'model';
    const sheetName = `${stem}-6view-sheet.png`;
    if (downloadOnly || !onSendSnapshotToChat) {
      const a = document.createElement('a');
      a.href = dataUrl;
      a.download = sheetName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      return;
    }
    await onSendSnapshotToChat(dataUrl, sheetName);
    setSentSheet(true);
    window.setTimeout(() => setSentSheet(false), 1800);
  };

  const hiddenMeshCount = meshNodes.filter((n) => !n.visible).length;
  const audit = stats
    ? auditModelBudget({
        profile: auditProfile,
        triangles: stats.triangles,
        meshes: stats.meshes,
        materials: stats.materials,
        width: stats.width,
        height: stats.height,
        depth: stats.depth,
        textures: textureDims,
      })
    : null;

  return (
    <div
      data-testid="game-model-viewer"
      className={`relative flex flex-col bg-[#07090E] select-none ${className}`}
    >
      {/* 3D Canvas Viewport */}
      <div
        className={`relative w-full overflow-hidden ${
          compact ? 'h-[260px]' : 'h-[340px]'
        }`}
      >
        <div ref={containerRef} className="w-full h-full cursor-grab active:cursor-grabbing" />

        {/* Loading Overlay */}
        {loading && (
          <div className="absolute inset-0 bg-[#07090E]/82 backdrop-blur-xs flex flex-col items-center justify-center gap-2 pointer-events-none">
            <Loader2 className="w-5 h-5 text-[var(--ui-accent-soft)] motion-safe-only animate-spin" />
            <span className="font-mono text-[11px] text-zinc-300">Loading {filename}…</span>
          </div>
        )}

        {/* Error Overlay */}
        {error && !loading && (
          <div className="absolute inset-0 bg-[#07090E]/92 flex flex-col items-center justify-center gap-2 p-5 text-center">
            <Box className="w-6 h-6 text-rose-400/80" />
            <span className="font-mono text-xs text-zinc-200">{filename}</span>
            <span className="font-mono text-[10.5px] text-rose-300/90 max-w-[280px] break-words">
              {error}
            </span>
          </div>
        )}

        {/* Top-Left Telemetry Badge */}
        {stats && !loading && !error && (
          <div
            data-testid="game-model-stats"
            className="absolute top-2 left-2 z-10 flex flex-wrap items-center gap-1.5 pointer-events-none"
          >
            <span className="px-1.5 py-0.5 rounded bg-black/72 border border-white/12 font-mono text-[10px] text-zinc-200 tabular-nums">
              {formatCompactCount(stats.triangles)} tris
            </span>
            <span className="px-1.5 py-0.5 rounded bg-black/72 border border-white/12 font-mono text-[10px] text-zinc-300 tabular-nums">
              {stats.meshes} {stats.meshes === 1 ? 'mesh' : 'meshes'}
            </span>
            <span className="px-1.5 py-0.5 rounded bg-black/72 border border-white/12 font-mono text-[10px] text-zinc-400 tabular-nums">
              {formatDim(stats.width)}×{formatDim(stats.height)}×{formatDim(stats.depth)}m
            </span>
          </div>
        )}

        {/* Top-Right Camera Presets */}
        {!loading && !error && (
          <div className="absolute top-2 right-2 z-10 flex items-center gap-1">
            {(['hero', 'front', 'back', 'side', 'top'] as const).map((preset) => (
              <button
                key={preset}
                type="button"
                onClick={() => sceneApiRef.current?.setCameraPreset(preset)}
                title={`Camera view: ${preset}`}
                className="px-1.5 py-0.5 rounded bg-black/68 hover:bg-black/90 border border-white/12 font-mono text-[9.5px] uppercase text-zinc-300 hover:text-white transition-colors cursor-pointer"
              >
                {preset === 'hero' ? '3/4' : preset}
              </button>
            ))}
          </div>
        )}

        {/* Bottom-Right Drag Hint */}
        {!loading && !error && (
          <div className="absolute bottom-1.5 right-2 z-10 font-mono text-[9.5px] text-zinc-500 pointer-events-none">
            Drag orbit · Right-drag pan · Scroll zoom
          </div>
        )}
      </div>

      {/* Row 1: Shading Debug Modes + Viewport Helpers */}
      <div className="flex flex-wrap items-center justify-between gap-1.5 px-2.5 py-1.5 border-t border-white/[0.07] bg-[#0B0E16]">
        <div className="flex flex-wrap items-center gap-1">
          {(
            [
              { id: 'pbr', label: 'PBR' },
              { id: 'wire-overlay', label: 'Wire+' },
              { id: 'normals', label: 'Norm' },
              { id: 'clay', label: 'Clay' },
              { id: 'uv', label: 'UV' },
            ] as const
          ).map((mode) => (
            <button
              key={mode.id}
              type="button"
              onClick={() => setShadingMode(mode.id)}
              aria-pressed={shadingMode === mode.id}
              title={`Shading mode: ${mode.label}`}
              className={`h-6 px-1.5 rounded-md border font-mono text-[10px] inline-flex items-center gap-1 transition-colors cursor-pointer ${
                shadingMode === mode.id
                  ? 'border-[rgba(var(--ui-accent-rgb),0.55)] bg-[rgba(var(--ui-accent-rgb),0.22)] text-white'
                  : 'border-white/10 bg-white/[0.03] text-zinc-400 hover:text-white'
              }`}
            >
              {mode.id === 'wire-overlay' && <Triangle className="w-2.5 h-2.5" />}
              <span>{mode.label}</span>
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-1">
          <button
            type="button"
            onClick={() => setShowGrid((g) => !g)}
            aria-pressed={showGrid}
            title="Toggle 1m reference grid"
            className={`h-6 px-1.5 rounded-md border font-mono text-[10px] inline-flex items-center gap-1 transition-colors cursor-pointer ${
              showGrid
                ? 'border-[rgba(var(--ui-accent-rgb),0.55)] bg-[rgba(var(--ui-accent-rgb),0.2)] text-white'
                : 'border-white/10 bg-white/[0.03] text-zinc-400 hover:text-white'
            }`}
          >
            <Grid className="w-2.5 h-2.5" />
          </button>
          <button
            type="button"
            onClick={() => setShowAxes((a) => !a)}
            aria-pressed={showAxes}
            title="Toggle XYZ origin axes"
            className={`h-6 px-1.5 rounded-md border font-mono text-[10px] transition-colors cursor-pointer ${
              showAxes
                ? 'border-[rgba(var(--ui-accent-rgb),0.55)] bg-[rgba(var(--ui-accent-rgb),0.2)] text-white'
                : 'border-white/10 bg-white/[0.03] text-zinc-400 hover:text-white'
            }`}
          >
            XYZ
          </button>
          <button
            type="button"
            onClick={() => setShowBBox((b) => !b)}
            aria-pressed={showBBox}
            title="Toggle bounding box helper"
            className={`h-6 px-1.5 rounded-md border font-mono text-[10px] transition-colors cursor-pointer ${
              showBBox
                ? 'border-[rgba(var(--ui-accent-rgb),0.55)] bg-[rgba(var(--ui-accent-rgb),0.2)] text-white'
                : 'border-white/10 bg-white/[0.03] text-zinc-400 hover:text-white'
            }`}
          >
            BBox
          </button>
          <button
            type="button"
            data-testid="game-model-scale-ref-toggle"
            onClick={() => setShowScaleRef((sr) => !sr)}
            aria-pressed={showScaleRef}
            title="Toggle 1.8m human scale reference silhouette"
            className={`h-6 px-1.5 rounded-md border font-mono text-[10px] transition-colors cursor-pointer ${
              showScaleRef
                ? 'border-cyan-400/55 bg-cyan-500/20 text-cyan-100'
                : 'border-white/10 bg-white/[0.03] text-zinc-400 hover:text-white'
            }`}
          >
            1.8m
          </button>
          {boneCount > 0 && (
            <button
              type="button"
              data-testid="game-model-bones-toggle"
              onClick={() => setShowSkeleton((sk) => !sk)}
              aria-pressed={showSkeleton}
              title={`Toggle skeleton rig overlay (${boneCount} bones)`}
              className={`h-6 px-1.5 rounded-md border font-mono text-[10px] transition-colors cursor-pointer ${
                showSkeleton
                  ? 'border-emerald-400/55 bg-emerald-500/20 text-emerald-100'
                  : 'border-white/10 bg-white/[0.03] text-zinc-400 hover:text-white'
              }`}
            >
              Rig ({boneCount})
            </button>
          )}
          <button
            type="button"
            onClick={() => setAutoRotate((r) => !r)}
            aria-pressed={autoRotate}
            title="Toggle turntable spin"
            className={`h-6 px-1.5 rounded-md border font-mono text-[10px] inline-flex items-center gap-1 transition-colors cursor-pointer ${
              autoRotate
                ? 'border-[rgba(var(--ui-accent-rgb),0.55)] bg-[rgba(var(--ui-accent-rgb),0.2)] text-white'
                : 'border-white/10 bg-white/[0.03] text-zinc-400 hover:text-white'
            }`}
          >
            <RotateCw className="w-2.5 h-2.5" />
          </button>
          <button
            type="button"
            onClick={cycleLighting}
            title={`Lighting preset: ${lighting} (click to cycle)`}
            className="h-6 px-1.5 rounded-md border border-white/10 bg-white/[0.03] hover:bg-white/[0.08] font-mono text-[10px] text-zinc-300 hover:text-white inline-flex items-center gap-1 transition-colors cursor-pointer capitalize"
          >
            <Sun className="w-2.5 h-2.5 text-amber-300/80" />
            <span>{lighting}</span>
          </button>
        </div>
      </div>

      {/* Row 2: Scene Graph Toggle + Camera Reset + Snapshot & Send Angle to Chat */}
      <div className="flex flex-wrap items-center justify-between gap-1.5 px-2.5 py-1.5 border-t border-white/[0.06] bg-black/30">
        <div className="flex items-center gap-1.5">
          {meshNodes.length > 0 && (
            <button
              type="button"
              data-testid="game-model-mesh-tree-toggle"
              onClick={() => setMeshTreeOpen((o) => !o)}
              aria-pressed={meshTreeOpen}
              className={`h-6 px-2 rounded-md border font-mono text-[10px] inline-flex items-center gap-1 transition-colors cursor-pointer ${
                meshTreeOpen || hiddenMeshCount > 0
                  ? 'border-[rgba(var(--ui-accent-rgb),0.55)] bg-[rgba(var(--ui-accent-rgb),0.18)] text-white'
                  : 'border-white/10 bg-white/[0.03] text-zinc-300 hover:text-white'
              }`}
            >
              <Layers className="w-2.5 h-2.5" />
              <span>
                Meshes ({meshNodes.length}
                {hiddenMeshCount > 0 ? ` · ${hiddenMeshCount} hidden` : ''})
              </span>
            </button>
          )}
          {materialNodes.length > 0 && (
            <button
              type="button"
              data-testid="game-model-materials-toggle"
              onClick={() => setMaterialsOpen((o) => !o)}
              aria-pressed={materialsOpen}
              className={`h-6 px-2 rounded-md border font-mono text-[10px] inline-flex items-center gap-1 transition-colors cursor-pointer ${
                materialsOpen ||
                shadingMode === 'albedo' ||
                shadingMode === 'roughness' ||
                shadingMode === 'metalness' ||
                shadingMode === 'emissive'
                  ? 'border-[rgba(var(--ui-accent-rgb),0.55)] bg-[rgba(var(--ui-accent-rgb),0.18)] text-white'
                  : 'border-white/10 bg-white/[0.03] text-zinc-300 hover:text-white'
              }`}
            >
              <Palette className="w-2.5 h-2.5" />
              <span>Mats ({materialNodes.length})</span>
            </button>
          )}
          {audit && (
            <button
              type="button"
              data-testid="game-model-audit-toggle"
              onClick={() => setAuditOpen((o) => !o)}
              aria-pressed={auditOpen}
              title={`Game-engine budget audit (${audit.profile.toUpperCase()}): Grade ${audit.grade}`}
              className={`h-6 px-2 rounded-md border font-mono text-[10px] inline-flex items-center gap-1 transition-colors cursor-pointer ${
                audit.grade === 'A'
                  ? 'border-emerald-400/40 bg-emerald-500/12 text-emerald-200 hover:text-white'
                  : audit.grade === 'B'
                  ? 'border-amber-400/45 bg-amber-500/15 text-amber-200 hover:text-white'
                  : 'border-rose-400/50 bg-rose-500/18 text-rose-200 hover:text-white'
              }`}
            >
              <Gauge className="w-2.5 h-2.5" />
              <span>Audit {audit.grade}</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => sceneApiRef.current?.setCameraPreset('hero')}
            title="Reset camera framing"
            className="h-6 px-1.5 rounded-md border border-white/10 bg-white/[0.03] hover:bg-white/[0.08] font-mono text-[10px] text-zinc-400 hover:text-white inline-flex items-center gap-1 transition-colors cursor-pointer"
          >
            <RefreshCw className="w-2.5 h-2.5" />
            <span>Fit</span>
          </button>
        </div>

        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={handleDownloadSnapshot}
            title="Download current 3D view as PNG"
            className="h-6 px-2 rounded-md border border-white/10 bg-white/[0.03] hover:bg-white/[0.08] font-mono text-[10px] text-zinc-300 hover:text-white inline-flex items-center gap-1 transition-colors cursor-pointer"
          >
            <Camera className="w-2.5 h-2.5" />
            <span>Snap</span>
          </button>
          <button
            type="button"
            data-testid="game-model-6view-sheet"
            onClick={(e) => void handleTurnaroundSheet(e.shiftKey)}
            title={
              onSendSnapshotToChat
                ? 'Render 6-angle turnaround contact sheet and attach to chat (Shift+click to download PNG)'
                : 'Download 6-angle turnaround contact sheet PNG'
            }
            className="h-6 px-2 rounded-md border border-sky-400/35 bg-sky-500/14 hover:bg-sky-500/24 font-mono text-[10px] text-sky-200 hover:text-white inline-flex items-center gap-1 transition-colors cursor-pointer"
          >
            {sentSheet ? (
              <>
                <Check className="w-2.5 h-2.5" />
                <span>6-View ✓</span>
              </>
            ) : (
              <>
                <Grid className="w-2.5 h-2.5" />
                <span>6-View</span>
              </>
            )}
          </button>
          {onSendSnapshotToChat && (
            <button
              type="button"
              data-testid="game-model-send-angle"
              onClick={() => void handleSendAngleToChat()}
              title="Attach current 3D angle to chat so Hermes can inspect or fix it"
              className="h-6 px-2 rounded-md border border-emerald-400/35 bg-emerald-500/14 hover:bg-emerald-500/24 font-mono text-[10px] text-emerald-200 hover:text-white inline-flex items-center gap-1 transition-colors cursor-pointer"
            >
              {sentSnap ? (
                <>
                  <Check className="w-2.5 h-2.5" />
                  <span>Attached</span>
                </>
              ) : (
                <>
                  <MessageSquarePlus className="w-2.5 h-2.5" />
                  <span>Ask Hermes</span>
                </>
              )}
            </button>
          )}
        </div>
      </div>

      {/* Collapsible Scene Graph / Mesh Hierarchy Panel */}
      {meshTreeOpen && meshNodes.length > 0 && (
        <div
          data-testid="game-model-mesh-tree"
          className="max-h-[150px] overflow-y-auto cyber-scroll border-t border-white/[0.07] bg-[#090C13] px-2.5 py-2 space-y-1"
        >
          <div className="flex items-center justify-between pb-1">
            <span className="font-mono text-[9.5px] uppercase tracking-wider text-zinc-500">
              Scene Graph Meshes
            </span>
            {hiddenMeshCount > 0 && (
              <button
                type="button"
                onClick={() => sceneApiRef.current?.showAllMeshes()}
                className="font-mono text-[10px] text-[var(--ui-accent-soft)] hover:text-white cursor-pointer"
              >
                Show all
              </button>
            )}
          </div>
          {meshNodes.map((node) => (
            <button
              key={node.uuid}
              type="button"
              onClick={() => sceneApiRef.current?.toggleMeshVisibility(node.uuid)}
              className={`w-full flex items-center justify-between gap-2 px-2 py-1 rounded-md border text-left transition-colors cursor-pointer ${
                node.visible
                  ? 'border-white/[0.07] bg-white/[0.02] hover:bg-white/[0.06] text-zinc-200'
                  : 'border-white/[0.04] bg-black/40 text-zinc-500'
              }`}
            >
              <div className="flex items-center gap-1.5 min-w-0">
                {node.visible ? (
                  <Eye className="w-3 h-3 text-[var(--ui-accent-soft)] shrink-0" />
                ) : (
                  <EyeOff className="w-3 h-3 text-zinc-600 shrink-0" />
                )}
                <span className="font-mono text-[10.5px] truncate">{node.name}</span>
              </div>
              <span className="font-mono text-[9.5px] text-zinc-500 tabular-nums shrink-0">
                {formatCompactCount(node.triangles)} tris
              </span>
            </button>
          ))}
        </div>
      )}

      {/* Collapsible PBR Material & Texture Channel Inspector */}
      {materialsOpen && materialNodes.length > 0 && (
        <div
          data-testid="game-model-material-inspector"
          className="max-h-[190px] overflow-y-auto cyber-scroll border-t border-white/[0.07] bg-[#090C13] px-2.5 py-2 space-y-2"
        >
          <div className="flex flex-wrap items-center justify-between gap-1.5">
            <span className="font-mono text-[9.5px] uppercase tracking-wider text-zinc-500">
              PBR Channel Isolate
            </span>
            <div className="flex flex-wrap items-center gap-1">
              {(
                [
                  { id: 'pbr', label: 'Lit' },
                  { id: 'albedo', label: 'Albedo' },
                  { id: 'roughness', label: 'Rough' },
                  { id: 'metalness', label: 'Metal' },
                  { id: 'emissive', label: 'Emissive' },
                ] as const
              ).map((ch) => (
                <button
                  key={ch.id}
                  type="button"
                  onClick={() => setShadingMode(ch.id)}
                  aria-pressed={shadingMode === ch.id}
                  className={`h-5 px-1.5 rounded border font-mono text-[9.5px] cursor-pointer transition-colors ${
                    shadingMode === ch.id
                      ? 'border-[rgba(var(--ui-accent-rgb),0.55)] bg-[rgba(var(--ui-accent-rgb),0.22)] text-white'
                      : 'border-white/10 bg-white/[0.03] text-zinc-400 hover:text-white'
                  }`}
                >
                  {ch.label}
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-1">
            {materialNodes.map((mat) => (
              <div
                key={mat.uuid}
                className="rounded-md border border-white/[0.07] bg-white/[0.02] px-2 py-1.5 space-y-1"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 min-w-0">
                    {mat.colorHex && (
                      <span
                        style={{ backgroundColor: mat.colorHex }}
                        className="w-3 h-3 rounded-sm border border-white/25 shrink-0"
                        title={`Base color ${mat.colorHex}`}
                      />
                    )}
                    <span className="font-mono text-[10.5px] text-zinc-200 truncate">
                      {mat.name}
                    </span>
                  </div>
                  {(mat.roughness !== null || mat.metalness !== null) && (
                    <span className="font-mono text-[9.5px] text-zinc-400 tabular-nums shrink-0">
                      {mat.roughness !== null ? `R:${mat.roughness.toFixed(2)}` : ''}
                      {mat.roughness !== null && mat.metalness !== null ? ' · ' : ''}
                      {mat.metalness !== null ? `M:${mat.metalness.toFixed(2)}` : ''}
                    </span>
                  )}
                </div>
                {mat.channels.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1">
                    {mat.channels.map((slot) => (
                      <span
                        key={slot.label}
                        className="px-1.5 py-0.5 rounded bg-black/45 border border-white/10 font-mono text-[9px] text-zinc-300 tabular-nums"
                      >
                        {slot.label}
                        {slot.resolution ? ` ${slot.resolution}` : ''}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Collapsible 3D Game-Engine Budget Audit Panel */}
      {auditOpen && audit && (
        <div
          data-testid="game-model-audit-panel"
          className="border-t border-white/[0.07] bg-[#090C13] px-2.5 py-2 space-y-2"
        >
          <div className="flex flex-wrap items-center justify-between gap-1.5">
            <span className="font-mono text-[9.5px] uppercase tracking-wider text-zinc-500">
              Engine Budget Audit · Grade {audit.grade}
            </span>
            <div className="flex items-center gap-1">
              {(['mobile', 'pc', 'hero'] as const).map((prof) => (
                <button
                  key={prof}
                  type="button"
                  onClick={() => setAuditProfile(prof)}
                  className={`h-5 px-1.5 rounded border font-mono text-[9.5px] uppercase cursor-pointer transition-colors ${
                    auditProfile === prof
                      ? 'border-[rgba(var(--ui-accent-rgb),0.55)] bg-[rgba(var(--ui-accent-rgb),0.22)] text-white'
                      : 'border-white/10 bg-white/[0.03] text-zinc-400 hover:text-white'
                  }`}
                >
                  {prof}
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-1">
            {audit.checks.map((chk) => (
              <div
                key={chk.id}
                className="flex items-start justify-between gap-2 rounded-md border border-white/[0.07] bg-white/[0.02] px-2 py-1"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 font-mono text-[10px]">
                    <span
                      className={`px-1 py-0.2 rounded text-[8.5px] uppercase font-semibold ${
                        chk.status === 'pass'
                          ? 'bg-emerald-500/20 text-emerald-200'
                          : chk.status === 'warn'
                          ? 'bg-amber-500/20 text-amber-200'
                          : 'bg-rose-500/22 text-rose-200'
                      }`}
                    >
                      {chk.status}
                    </span>
                    <span className="text-zinc-200">{chk.label}</span>
                    <span className="text-zinc-400 tabular-nums">{chk.value}</span>
                  </div>
                  <div className="font-mono text-[9.5px] text-zinc-500 mt-0.5">
                    {chk.detail}
                  </div>
                </div>
              </div>
            ))}
          </div>

          {onPrefillPrompt && (audit.failCount > 0 || audit.warnCount > 0) && (
            <button
              type="button"
              data-testid="game-model-audit-fix"
              onClick={() =>
                onPrefillPrompt(
                  buildOptimizationPrompt(filename, rawSource || filename, audit)
                )
              }
              className="w-full h-7 rounded-md border border-emerald-400/40 bg-emerald-500/15 hover:bg-emerald-500/25 font-mono text-[10.5px] text-emerald-100 inline-flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
            >
              <Wrench className="w-3 h-3" />
              <span>Ask Hermes to Optimize ({audit.failCount + audit.warnCount} findings)</span>
            </button>
          )}
        </div>
      )}

      {/* Animation Clip Bar */}
      {clipNames.length > 0 && (
        <div
          data-testid="game-model-animations"
          className="flex items-center justify-between gap-2 px-2.5 py-1.5 border-t border-white/[0.07] bg-black/35"
        >
          <div className="flex items-center gap-1.5 min-w-0">
            <button
              type="button"
              onClick={() => setPlayingAnim((p) => !p)}
              aria-label={playingAnim ? 'Pause animation' : 'Play animation'}
              className="w-6 h-6 rounded-md border border-white/12 bg-white/[0.05] hover:bg-white/[0.12] text-white inline-flex items-center justify-center shrink-0 cursor-pointer"
            >
              {playingAnim ? (
                <Pause className="w-3 h-3" />
              ) : (
                <Play className="w-3 h-3" />
              )}
            </button>
            <select
              value={activeClipIdx}
              onChange={(e) => setActiveClipIdx(Number(e.target.value))}
              aria-label="Select 3D animation clip"
              className="h-6 max-w-[170px] rounded-md border border-white/12 bg-[#0D111A] px-1.5 font-mono text-[10.5px] text-zinc-200 focus:outline-none focus:border-[var(--ui-accent)]"
            >
              {clipNames.map((name, idx) => (
                <option key={`${name}-${idx}`} value={idx}>
                  {name}
                </option>
              ))}
            </select>
          </div>
          <div className="flex items-center gap-1 shrink-0">
            {[0.5, 1, 2].map((spd) => (
              <button
                key={spd}
                type="button"
                onClick={() => setAnimSpeed(spd)}
                className={`px-1.5 py-0.5 rounded font-mono text-[10px] border cursor-pointer transition-colors ${
                  animSpeed === spd
                    ? 'border-[rgba(var(--ui-accent-rgb),0.55)] bg-[rgba(var(--ui-accent-rgb),0.2)] text-white'
                    : 'border-white/10 bg-white/[0.03] text-zinc-400 hover:text-white'
                }`}
              >
                {spd}x
              </button>
            ))}
          </div>
        </div>
      )}
      {clipNames.length > 0 && animDuration > 0 && (
        <div
          data-testid="game-model-anim-scrubber"
          className="px-2.5 py-1 border-t border-white/[0.05] bg-black/40 flex items-center gap-2"
        >
          <span className="font-mono text-[9.5px] text-zinc-400 tabular-nums shrink-0">
            {animTime.toFixed(2)}s / {animDuration.toFixed(2)}s
          </span>
          <input
            type="range"
            min={0}
            max={animDuration}
            step={0.01}
            value={Math.min(animTime, animDuration)}
            onChange={(e) => {
              setPlayingAnim(false);
              sceneApiRef.current?.seekAnim(Number(e.target.value));
            }}
            aria-label="Scrub 3D animation timeline"
            className="flex-1 accent-[var(--ui-accent)] cursor-pointer h-1.5"
          />
        </div>
      )}
    </div>
  );
}
