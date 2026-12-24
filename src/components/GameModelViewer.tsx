import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import type { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import type { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import type { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import type { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import type { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { createOnDemandRenderController } from '../utils/onDemandRender';
import {
  estimateTextureVramBytes,
  formatBytesCompact,
  resourceMonitorStore,
} from '../utils/resourceMonitor';
import {
  checkWebGlError,
  classifyModelLoadError,
  disposeHelperObject,
  disposeObject3DDeterministic,
  getSharedDracoLoader,
  getSharedKtx2Loader,
  getSharedRoomEnvironment,
} from '../utils/threeSharedPool';
import {
  Box,
  Camera,
  Download,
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
  Ruler,
  Scissors,
  Sliders,
  Triangle,
  Video,
  ShieldCheck,
  Sparkles,
  Square,
} from 'lucide-react';
import {
  analyzeUvBounds,
  stepAnimTime,
  auditModelBudget,
  buildOptimizationPrompt,
  type UvBoundsSummary,
  clampExposure,
  computeContactSheetLayout,
  computeMeasure3D,
  TURNAROUND_VIEWS,
  type MeasureDelta,
  type ModelBudgetProfile,
  type TextureDimInfo,
} from '../utils/gameStageTools';
import { buildLocalDirAssetUrl, withAssetCacheBust } from '../utils/threadAssets';
import {
  buildVisualQaPrompt,
  inspectLoadedModelQa,
  type GlbQaReport,
} from '../utils/glbQaInspector';

export type LightingPreset = 'studio' | 'harbor-day' | 'sunset' | 'night' | 'unlit';
export type CameraPreset = 'hero' | 'front' | 'back' | 'left' | 'right' | 'side' | 'top';
export type ShadingMode =
  | 'pbr'
  | 'normals'
  | 'clay'
  | 'uv'
  | 'wire-overlay'
  | 'backface'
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

export interface MorphTargetInfo {
  name: string;
  value: number;
  meshCount: number;
}

export interface PickedMeshInfo {
  uuid: string;
  name: string;
  triangles: number;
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
  qaReport?: GlbQaReport | null;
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
  syncedCamera?: { pos: [number, number, number]; target: [number, number, number]; nonce: number } | null;
  onCameraChange?: (pos: [number, number, number], target: [number, number, number]) => void;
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
  syncedCamera,
  onCameraChange,
}: GameModelViewerProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [errorHint, setErrorHint] = useState<string | null>(null);
  const [retryNonce, setRetryNonce] = useState(0);
  const [showPerfHud, setShowPerfHud] = useState(false);
  const [perfHud, setPerfHud] = useState<{
    fps: number;
    frameMs: number;
    drawCalls: number;
    triangles: number;
    geometries: number;
    textures: number;
    vramBytes: number;
    idle: boolean;
  } | null>(null);
  const showPerfHudRef = useRef(showPerfHud);
  showPerfHudRef.current = showPerfHud;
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
  const [showVertexNormals, setShowVertexNormals] = useState(false);
  const [showSkeleton, setShowSkeleton] = useState(false);
  const [showScaleRef, setShowScaleRef] = useState(false);
  const [showColliders, setShowColliders] = useState(false);
  const [enforceFrontSide, setEnforceFrontSide] = useState(false);
  const [bloomEnabled, setBloomEnabled] = useState(false);
  const [qaReport, setQaReport] = useState<GlbQaReport | null>(null);
  const [sentVisualQa, setSentVisualQa] = useState(false);
  const [boneCount, setBoneCount] = useState(0);
  const [autoRotate, setAutoRotate] = useState(false);
  const [lighting, setLighting] = useState<LightingPreset>('studio');
  const [sentSnap, setSentSnap] = useState(false);
  const [sentSheet, setSentSheet] = useState(false);
  const [orthoMode, setOrthoMode] = useState(false);
  const [exposure, setExposure] = useState(1.1);
  const [sliceEnabled, setSliceEnabled] = useState(false);
  const [sliceAxis, setSliceAxis] = useState<'y' | 'x' | 'z'>('y');
  const [slicePercent, setSlicePercent] = useState(65);
  const [measureMode, setMeasureMode] = useState(false);
  const [measureResult, setMeasureResult] = useState<MeasureDelta | null>(null);
  const [measurePointCount, setMeasurePointCount] = useState(0);
  const [pickedMesh, setPickedMesh] = useState<PickedMeshInfo | null>(null);
  const [morphTargets, setMorphTargets] = useState<MorphTargetInfo[]>([]);
  const [morphsOpen, setMorphsOpen] = useState(false);
  const [uvMapOpen, setUvMapOpen] = useState(false);
  const [uvSummary, setUvSummary] = useState<UvBoundsSummary | null>(null);
  const [exportingGlb, setExportingGlb] = useState(false);
  const uvCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const [recording, setRecording] = useState(false);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const onCameraChangeRef = useRef(onCameraChange);
  onCameraChangeRef.current = onCameraChange;
  const recordedChunksRef = useRef<Blob[]>([]);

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
    showVertexNormals,
    showSkeleton,
    showScaleRef,
    showColliders,
    enforceFrontSide,
    bloomEnabled,
    autoRotate,
    lighting,
    orthoMode,
    exposure,
    sliceEnabled,
    sliceAxis,
    slicePercent,
    measureMode,
    activeClipIdx,
    playingAnim,
    animSpeed,
    recording,
  });
  stateRef.current = {
    shadingMode,
    showGrid,
    showAxes,
    showBBox,
    showVertexNormals,
    showSkeleton,
    showScaleRef,
    showColliders,
    enforceFrontSide,
    bloomEnabled,
    autoRotate,
    lighting,
    orthoMode,
    exposure,
    sliceEnabled,
    sliceAxis,
    slicePercent,
    measureMode,
    activeClipIdx,
    playingAnim,
    animSpeed,
    recording,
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
    setMorphWeight: (name: string, weight: number) => void;
    resetMorphWeights: () => void;
    clearMeasurement: () => void;
    getCanvas: () => HTMLCanvasElement;
    drawUvWireframe: (canvas: HTMLCanvasElement) => void;
    exportGlb: () => Promise<Blob | null>;
    applyExternalCamera: (pos: [number, number, number], target: [number, number, number]) => void;
  } | null>(null);

  useEffect(() => {
    sceneApiRef.current?.applyVisualFlags();
  }, [shadingMode, showGrid, showAxes, showBBox, showVertexNormals, showSkeleton, showScaleRef, showColliders, enforceFrontSide, bloomEnabled, autoRotate, lighting, orthoMode, exposure, sliceEnabled, sliceAxis, slicePercent, measureMode]);

  useEffect(() => {
    sceneApiRef.current?.selectClip(activeClipIdx);
  }, [activeClipIdx]);

  useEffect(() => {
    if (syncedCamera) {
      sceneApiRef.current?.applyExternalCamera(syncedCamera.pos, syncedCamera.target);
    }
  }, [syncedCamera?.nonce]);

  useEffect(() => {
    if (uvMapOpen && uvCanvasRef.current) {
      sceneApiRef.current?.drawUvWireframe(uvCanvasRef.current);
    }
  }, [uvMapOpen, meshNodes, uvSummary]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    let disposed = false;
    setLoading(true);
    setError(null);
    setErrorHint(null);
    setStats(null);
    setMeshNodes([]);
    setMaterialNodes([]);
    setTextureDims([]);
    setClipNames([]);
    setActiveClipIdx(0);
    setBoneCount(0);
    setAnimTime(0);
    setAnimDuration(0);
    setMorphTargets([]);
    setUvSummary(null);
    setQaReport(null);
    setPickedMesh(null);
    setMeasureResult(null);
    setMeasurePointCount(0);

    const width = Math.max(container.clientWidth, 240);
    const height = Math.max(container.clientHeight, 220);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x07090e);

    const perspCamera = new THREE.PerspectiveCamera(42, width / height, 0.01, 2000);
    perspCamera.position.set(2.8, 2.0, 2.8);
    const orthoCamera = new THREE.OrthographicCamera(-2, 2, 2, -2, 0.01, 2000);
    orthoCamera.position.copy(perspCamera.position);
    let activeCamera: THREE.PerspectiveCamera | THREE.OrthographicCamera = perspCamera;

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
    renderer.localClippingEnabled = true;

    // Lazy HalfFloatType (samples: 0) Bloom pipeline with HDR clamp <= 4.5 (prevents ANGLE fireflies)
    const hdrClampShader = {
      uniforms: { tDiffuse: { value: null }, uClamp: { value: 4.5 } },
      vertexShader: `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        uniform sampler2D tDiffuse;
        uniform float uClamp;
        varying vec2 vUv;
        void main() {
          vec4 c = texture2D(tDiffuse, vUv);
          gl_FragColor = vec4(min(max(c.rgb, vec3(0.0)), vec3(uClamp)), c.a);
        }
      `,
    };
    let composer: EffectComposer | null = null;
    let composerTarget: THREE.WebGLRenderTarget | null = null;
    let renderPass: RenderPass | null = null;
    let hdrClampPass: ShaderPass | null = null;
    let bloomPass: UnrealBloomPass | null = null;
    let outputPass: OutputPass | null = null;

    const disposeComposer = () => {
      if (bloomPass) {
        bloomPass.dispose();
        bloomPass = null;
      }
      if (hdrClampPass) {
        hdrClampPass.material.dispose();
        hdrClampPass = null;
      }
      if (outputPass) {
        outputPass.dispose();
        outputPass = null;
      }
      if (renderPass) {
        renderPass = null;
      }
      if (composer) {
        composer.dispose();
        composer = null;
      }
      if (composerTarget) {
        composerTarget.dispose();
        composerTarget = null;
      }
    };

    let composerLoading = false;
    let requestRenderFn: (dampingFrames?: number) => void = () => {};

    const loadComposerAsync = () => {
      if (composer || composerLoading || disposed) return;
      composerLoading = true;
      void Promise.all([
        import('three/examples/jsm/postprocessing/EffectComposer.js'),
        import('three/examples/jsm/postprocessing/RenderPass.js'),
        import('three/examples/jsm/postprocessing/ShaderPass.js'),
        import('three/examples/jsm/postprocessing/UnrealBloomPass.js'),
        import('three/examples/jsm/postprocessing/OutputPass.js'),
      ])
        .then(([ec, rp, sp, ub, op]) => {
          composerLoading = false;
          if (disposed || !stateRef.current.bloomEnabled || composer) return;
          const w = Math.max(container.clientWidth, 1);
          const h = Math.max(container.clientHeight, 1);
          composerTarget = new THREE.WebGLRenderTarget(w, h, {
            type: THREE.HalfFloatType,
            samples: 0,
          });
          composer = new ec.EffectComposer(renderer, composerTarget);
          composer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
          renderPass = new rp.RenderPass(scene, activeCamera);
          hdrClampPass = new sp.ShaderPass(hdrClampShader);
          bloomPass = new ub.UnrealBloomPass(new THREE.Vector2(w, h), 0.35, 0.45, 0.92);
          outputPass = new op.OutputPass();
          composer.addPass(renderPass);
          composer.addPass(hdrClampPass);
          composer.addPass(bloomPass);
          composer.addPass(outputPass);
          requestRenderFn(2);
        })
        .catch(() => {
          composerLoading = false;
        });
    };

    const renderFrame = () => {
      if (stateRef.current.bloomEnabled) {
        if (composer) {
          if (renderPass) renderPass.camera = activeCamera;
          composer.render();
        } else {
          loadComposerAsync();
          renderer.render(scene, activeCamera);
        }
      } else {
        if (composer) disposeComposer();
        renderer.render(scene, activeCamera);
      }
    };

    container.innerHTML = '';
    container.appendChild(renderer.domElement);
    renderer.domElement.style.display = 'block';
    renderer.domElement.style.width = '100%';
    renderer.domElement.style.height = '100%';

    const pmrem = new THREE.PMREMGenerator(renderer);
    let envTarget = pmrem.fromScene(getSharedRoomEnvironment(), 0.04);
    scene.environment = envTarget.texture;

    const controls = new OrbitControls(activeCamera as THREE.Camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.07;
    controls.screenSpacePanning = true;
    controls.minDistance = 0.05;
    controls.maxDistance = 500;

    let applyingExternalCam = false;
    let lastCamEmit = 0;
    const onControlsChange = () => {
      requestRenderFn(24);
      if (applyingExternalCam || !onCameraChangeRef.current) return;
      const now = performance.now();
      if (now - lastCamEmit < 32) return;
      lastCamEmit = now;
      const p = activeCamera.position;
      const t = controls.target;
      onCameraChangeRef.current([p.x, p.y, p.z], [t.x, t.y, t.z]);
    };
    const onControlsStart = () => requestRenderFn(30);
    const onControlsEnd = () => requestRenderFn(45);
    controls.addEventListener('change', onControlsChange);
    controls.addEventListener('start', onControlsStart);
    controls.addEventListener('end', onControlsEnd);

    let contextLost = false;
    const onContextLost = (ev: Event) => {
      ev.preventDefault();
      contextLost = true;
      if (!disposed) {
        setError('WebGL context lost (GPU reset or browser context limit reached).');
        setErrorHint('Waiting for GPU recovery — or click Reload to reinitialize this viewport.');
      }
    };
    const onContextRestored = () => {
      contextLost = false;
      if (disposed) return;
      try {
        envTarget.dispose();
        envTarget = pmrem.fromScene(getSharedRoomEnvironment(), 0.04);
        if (stateRef.current.lighting !== 'unlit') {
          scene.environment = envTarget.texture;
        }
        if (composer) {
          disposeComposer();
          if (stateRef.current.bloomEnabled) loadComposerAsync();
        }
        setError(null);
        setErrorHint(null);
        requestRenderFn(4);
      } catch {
        setError('WebGL context could not be restored automatically.');
        setErrorHint('Click Reload to rebuild the 3D viewport.');
      }
    };
    renderer.domElement.addEventListener('webglcontextlost', onContextLost, false);
    renderer.domElement.addEventListener('webglcontextrestored', onContextRestored, false);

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
    const backfaceMat = new THREE.ShaderMaterial({
      side: THREE.DoubleSide,
      clipping: true,
      vertexShader: `
        varying vec3 vViewNormal;
        void main() {
          vViewNormal = normalize(normalMatrix * normal);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        varying vec3 vViewNormal;
        void main() {
          float ndl = abs(dot(normalize(vViewNormal), normalize(vec3(0.4, 0.7, 0.6))));
          if (gl_FrontFacing) {
            vec3 frontCol = mix(vec3(0.16, 0.21, 0.28), vec3(0.55, 0.64, 0.74), ndl);
            gl_FragColor = vec4(frontCol, 1.0);
          } else {
            vec3 backCol = mix(vec3(0.75, 0.08, 0.42), vec3(0.98, 0.28, 0.64), ndl);
            gl_FragColor = vec4(backCol, 1.0);
          }
        }
      `,
    });

    const clipPlane = new THREE.Plane(new THREE.Vector3(0, -1, 0), 100);
    let modelBox = new THREE.Box3(new THREE.Vector3(-1, 0, -1), new THREE.Vector3(1, 2, 1));
    const morphBindings = new Map<string, Array<{ mesh: THREE.Mesh; index: number }>>();

    // 3D Tape Measure overlay group
    const measureGroup = new THREE.Group();
    measureGroup.name = '__measure_overlay__';
    scene.add(measureGroup);
    const measurePoints: THREE.Vector3[] = [];
    const measureDotGeo = new THREE.SphereGeometry(0.03, 14, 14);
    const measureDotMat = new THREE.MeshBasicMaterial({ color: 0x22d3ee, depthTest: false });
    const measureLineMat = new THREE.LineBasicMaterial({ color: 0x22d3ee, depthTest: false });

    const clearMeasurement = () => {
      measurePoints.length = 0;
      while (measureGroup.children.length > 0) {
        const ch = measureGroup.children[0];
        measureGroup.remove(ch);
        if ((ch as THREE.Line).isLine) {
          (ch as THREE.Line).geometry.dispose();
        }
      }
      setMeasureResult(null);
      setMeasurePointCount(0);
      requestRenderFn(2);
    };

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
    let vertexNormalsHelper: THREE.LineSegments | null = null;
    let skeletonHelper: THREE.SkeletonHelper | null = null;
    const colliderOverlayGroup = new THREE.Group();
    colliderOverlayGroup.name = '__collider_overlay__';
    colliderOverlayGroup.visible = stateRef.current.showColliders;
    scene.add(colliderOverlayGroup);
    const colliderWireMat = new THREE.LineBasicMaterial({
      color: 0xf59e0b,
      transparent: true,
      opacity: 0.9,
      depthTest: false,
    });
    const originalMaterialSides = new Map<THREE.Material, THREE.Side>();
    const scaleRefGroup = createHumanScaleReference();
    scaleRefGroup.visible = stateRef.current.showScaleRef;
    scene.add(scaleRefGroup);
    let loadedRoot: THREE.Object3D | null = null;
    let mixer: THREE.AnimationMixer | null = null;
    let clips: THREE.AnimationClip[] = [];
    let currentAction: THREE.AnimationAction | null = null;
    let frameRadius = 2.0;
    let estimatedVramBytes = 0;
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

    const syncOrthoFrustum = (aspect: number, distHint?: number) => {
      const halfH = Math.max((distHint ?? frameRadius * 2.35) * Math.tan(THREE.MathUtils.degToRad(21)), 0.2);
      orthoCamera.left = -halfH * aspect;
      orthoCamera.right = halfH * aspect;
      orthoCamera.top = halfH;
      orthoCamera.bottom = -halfH;
      orthoCamera.near = 0.005;
      orthoCamera.far = Math.max(frameRadius * 120, 400);
      orthoCamera.updateProjectionMatrix();
    };

    const fitCamera = (preset: CameraPreset) => {
      const dist = Math.max(frameRadius * 2.35, 0.6);
      const target = new THREE.Vector3(0, frameCenterY, 0);
      const nextPos = new THREE.Vector3();
      if (preset === 'front') {
        nextPos.set(0, frameCenterY, dist);
      } else if (preset === 'back') {
        nextPos.set(0, frameCenterY, -dist);
      } else if (preset === 'left') {
        nextPos.set(-dist, frameCenterY, 0);
      } else if (preset === 'side' || preset === 'right') {
        nextPos.set(dist, frameCenterY, 0);
      } else if (preset === 'top') {
        nextPos.set(0, frameCenterY + dist * 1.15, 0.001);
      } else {
        nextPos.set(dist * 0.78, frameCenterY + dist * 0.48, dist * 0.78);
      }
      perspCamera.position.copy(nextPos);
      orthoCamera.position.copy(nextPos);
      orthoCamera.zoom = 1;
      controls.target.copy(target);
      perspCamera.near = Math.max(dist / 500, 0.005);
      perspCamera.far = Math.max(dist * 60, 200);
      perspCamera.updateProjectionMatrix();
      syncOrthoFrustum(perspCamera.aspect, dist);
      controls.update();
      requestRenderFn(3);
    };

    const applyVisualFlags = () => {
      const s = stateRef.current;
      gridHelper.visible = s.showGrid;
      axesHelper.visible = s.showAxes;
      if (boxHelper) boxHelper.visible = s.showBBox;
      if (vertexNormalsHelper) vertexNormalsHelper.visible = s.showVertexNormals;
      if (skeletonHelper) skeletonHelper.visible = s.showSkeleton;
      colliderOverlayGroup.visible = s.showColliders;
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
      } else if (s.lighting === 'harbor-day') {
        scene.background = new THREE.Color(0x0c192c);
        scene.environment = envTarget.texture;
        hemiLight.color.setHex(0xbae6fd);
        hemiLight.groundColor.setHex(0x1e3a5f);
        hemiLight.intensity = 1.25;
        keyLight.color.setHex(0xfff4d6);
        keyLight.intensity = 3.0;
        keyLight.position.set(7, 9, 5);
        rimLight.color.setHex(0x7dd3fc);
        rimLight.intensity = 0.85;
        unlitAmbient.intensity = 0;
        renderer.toneMappingExposure = 1.05;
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

      // Apply user exposure override
      renderer.toneMappingExposure = clampExposure(s.exposure);

      // Sync Orthographic vs Perspective camera seamlessly
      const wantCam = s.orthoMode ? orthoCamera : perspCamera;
      if (wantCam !== activeCamera) {
        const curDist = activeCamera.position.distanceTo(controls.target);
        wantCam.position.copy(activeCamera.position);
        wantCam.quaternion.copy(activeCamera.quaternion);
        if (wantCam === orthoCamera) {
          orthoCamera.zoom = 1;
          syncOrthoFrustum(perspCamera.aspect, curDist);
        }
        activeCamera = wantCam;
        controls.object = activeCamera;
        controls.update();
      }

      // Update section clipping plane
      if (s.sliceEnabled) {
        const t = Math.max(0.01, Math.min(0.99, s.slicePercent / 100));
        if (s.sliceAxis === 'x') {
          clipPlane.normal.set(-1, 0, 0);
          clipPlane.constant = THREE.MathUtils.lerp(modelBox.min.x, modelBox.max.x, t);
        } else if (s.sliceAxis === 'z') {
          clipPlane.normal.set(0, 0, -1);
          clipPlane.constant = THREE.MathUtils.lerp(modelBox.min.z, modelBox.max.z, t);
        } else {
          clipPlane.normal.set(0, -1, 0);
          clipPlane.constant = THREE.MathUtils.lerp(modelBox.min.y, modelBox.max.y, t);
        }
      }
      const activePlanes = s.sliceEnabled ? [clipPlane] : [];
      normalMat.clippingPlanes = activePlanes;
      clayMat.clippingPlanes = activePlanes;
      uvMat.clippingPlanes = activePlanes;
      backfaceMat.clippingPlanes = activePlanes;

      // Apply shading debug mode cleanly without mutating original materials
      for (const [mesh, origMat] of originalMaterials.entries()) {
        const origList = Array.isArray(origMat) ? origMat : [origMat];
        for (const om of origList) {
          if (om) {
            om.clippingPlanes = activePlanes;
            const origSide = originalMaterialSides.get(om);
            if (origSide !== undefined) {
              const targetSide = s.enforceFrontSide ? THREE.FrontSide : origSide;
              if (om.side !== targetSide) {
                om.side = targetSide;
                om.needsUpdate = true;
              }
            }
          }
        }
        if (s.shadingMode === 'normals') {
          mesh.material = normalMat;
        } else if (s.shadingMode === 'clay') {
          mesh.material = clayMat;
        } else if (s.shadingMode === 'uv') {
          mesh.material = uvMat;
        } else if (s.shadingMode === 'backface') {
          mesh.material = backfaceMat;
        } else if (
          s.shadingMode === 'albedo' ||
          s.shadingMode === 'roughness' ||
          s.shadingMode === 'metalness' ||
          s.shadingMode === 'emissive'
        ) {
          const chMat = getChannelMat(origMat, s.shadingMode);
          const chList = Array.isArray(chMat) ? chMat : [chMat];
          for (const cm of chList) {
            if (cm) cm.clippingPlanes = activePlanes;
          }
          mesh.material = chMat;
        } else {
          mesh.material = origMat;
        }
      }

      for (const overlay of wireOverlays) {
        overlay.visible = s.shadingMode === 'wire-overlay';
      }
      requestRenderFn(3);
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
      requestRenderFn(3);
    };

    const seekAnim = (timeSec: number) => {
      if (!mixer || !currentAction) return;
      const dur = currentAction.getClip().duration || 0;
      const clamped = Math.max(0, Math.min(dur, timeSec));
      currentAction.time = clamped;
      mixer.update(0);
      setAnimTime(clamped);
      requestRenderFn(2);
    };

    const captureDataUrl = () => {
      renderFrame();
      return renderer.domElement.toDataURL('image/png');
    };

    const captureTurnaroundSheet = (title: string, subtitle: string) => {
      const savedPos = activeCamera.position.clone();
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
        renderFrame();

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
      perspCamera.position.copy(savedPos);
      orthoCamera.position.copy(savedPos);
      controls.target.copy(savedTarget);
      controls.autoRotate = savedAutoRotate;
      controls.enableDamping = savedDamping;
      controls.update();
      renderFrame();

      return sheet.toDataURL('image/png');
    };

    const toggleMeshVisibility = (uuid: string) => {
      const mesh = meshByUuid.get(uuid);
      if (!mesh) return;
      mesh.visible = !mesh.visible;
      setMeshNodes((prev) =>
        prev.map((n) => (n.uuid === uuid ? { ...n, visible: mesh.visible } : n))
      );
      requestRenderFn(2);
    };

    const showAllMeshes = () => {
      for (const mesh of meshByUuid.values()) {
        mesh.visible = true;
      }
      setMeshNodes((prev) => prev.map((n) => ({ ...n, visible: true })));
      requestRenderFn(2);
    };

    const setMorphWeight = (name: string, weight: number) => {
      const clamped = Math.max(0, Math.min(1, weight));
      const targets = morphBindings.get(name);
      if (targets) {
        for (const t of targets) {
          if (t.mesh.morphTargetInfluences) {
            t.mesh.morphTargetInfluences[t.index] = clamped;
          }
        }
      }
      setMorphTargets((prev) =>
        prev.map((m) => (m.name === name ? { ...m, value: clamped } : m))
      );
      requestRenderFn(2);
    };

    const resetMorphWeights = () => {
      for (const targets of morphBindings.values()) {
        for (const t of targets) {
          if (t.mesh.morphTargetInfluences) {
            t.mesh.morphTargetInfluences[t.index] = 0;
          }
        }
      }
      setMorphTargets((prev) => prev.map((m) => ({ ...m, value: 0 })));
      requestRenderFn(2);
    };

    // Raycast click handler: 3D Tape Measure (Measure mode) or Alt+Click Mesh Picker
    const raycaster = new THREE.Raycaster();
    const pointerNdc = new THREE.Vector2();
    let pointerDownPos: { x: number; y: number } | null = null;

    const onPointerDown = (ev: PointerEvent) => {
      if (ev.button !== 0) return;
      pointerDownPos = { x: ev.clientX, y: ev.clientY };
    };

    const onPointerUp = (ev: PointerEvent) => {
      if (!pointerDownPos || !loadedRoot) return;
      const moveDist = Math.hypot(ev.clientX - pointerDownPos.x, ev.clientY - pointerDownPos.y);
      pointerDownPos = null;
      if (moveDist > 5) return; // was an orbit drag

      const wantMeasure = stateRef.current.measureMode;
      const wantPick = !wantMeasure && ev.altKey;
      if (!wantMeasure && !wantPick) return;

      const rect = renderer.domElement.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      pointerNdc.x = ((ev.clientX - rect.left) / rect.width) * 2 - 1;
      pointerNdc.y = -((ev.clientY - rect.top) / rect.height) * 2 + 1;

      raycaster.setFromCamera(pointerNdc, activeCamera);
      const visibleMeshes = Array.from(meshByUuid.values()).filter((m) => m.visible);
      const hits = raycaster.intersectObjects(visibleMeshes, false);
      if (hits.length === 0) return;

      const hit = hits[0];
      if (wantPick) {
        const mesh = hit.object as THREE.Mesh;
        const geom = mesh.geometry;
        const pos = geom?.getAttribute('position');
        const tris = geom?.index
          ? Math.floor(geom.index.count / 3)
          : pos
          ? Math.floor(pos.count / 3)
          : 0;
        setPickedMesh({
          uuid: mesh.uuid,
          name: mesh.name || 'Unnamed Mesh',
          triangles: tris,
        });
        return;
      }

      // Measure mode: drop point A, then point B
      if (measurePoints.length >= 2) {
        clearMeasurement();
      }
      const pt = hit.point.clone();
      measurePoints.push(pt);
      const dotScale = Math.max(frameRadius * 0.45, 0.25);
      const dot = new THREE.Mesh(measureDotGeo, measureDotMat);
      dot.position.copy(pt);
      dot.scale.setScalar(dotScale);
      dot.renderOrder = 999;
      measureGroup.add(dot);
      setMeasurePointCount(measurePoints.length);

      if (measurePoints.length === 2) {
        const lineGeo = new THREE.BufferGeometry().setFromPoints([
          measurePoints[0],
          measurePoints[1],
        ]);
        const line = new THREE.Line(lineGeo, measureLineMat);
        line.renderOrder = 998;
        measureGroup.add(line);
        setMeasureResult(computeMeasure3D(measurePoints[0], measurePoints[1]));
      }
      requestRenderFn(2);
    };

    renderer.domElement.addEventListener('pointerdown', onPointerDown);
    renderer.domElement.addEventListener('pointerup', onPointerUp);

    sceneApiRef.current = {
      setCameraPreset: fitCamera,
      applyVisualFlags,
      selectClip,
      seekAnim,
      captureDataUrl,
      captureTurnaroundSheet,
      toggleMeshVisibility,
      showAllMeshes,
      setMorphWeight,
      resetMorphWeights,
      clearMeasurement,
      getCanvas: () => renderer.domElement,
      drawUvWireframe: (canvas: HTMLCanvasElement) => {
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        const size = canvas.width;
        const pad = 16;
        const inner = size - pad * 2;
        ctx.fillStyle = '#07090E';
        ctx.fillRect(0, 0, size, size);

        // 4x4 UV grid inside [0, 1]
        ctx.strokeStyle = 'rgba(255,255,255,0.08)';
        ctx.lineWidth = 1;
        for (let i = 0; i <= 4; i += 1) {
          const p = pad + (inner * i) / 4;
          ctx.beginPath();
          ctx.moveTo(p, pad);
          ctx.lineTo(p, pad + inner);
          ctx.moveTo(pad, p);
          ctx.lineTo(pad + inner, p);
          ctx.stroke();
        }
        ctx.strokeStyle = 'rgba(56,189,248,0.45)';
        ctx.strokeRect(pad + 0.5, pad + 0.5, inner - 1, inner - 1);

        // Draw UV triangle edges across visible meshes (capped for 60fps safety)
        ctx.strokeStyle = 'rgba(52, 211, 153, 0.55)';
        ctx.lineWidth = 0.75;
        ctx.beginPath();
        let drawnTris = 0;
        const MAX_TRIS = 24000;
        for (const mesh of meshByUuid.values()) {
          if (!mesh.visible) continue;
          const uvAttr = mesh.geometry?.getAttribute('uv');
          if (!uvAttr) continue;
          const idx = mesh.geometry.index;
          const triCount = idx ? Math.floor(idx.count / 3) : Math.floor(uvAttr.count / 3);
          const stride = triCount > 8000 ? Math.ceil(triCount / 8000) : 1;
          for (let t = 0; t < triCount && drawnTris < MAX_TRIS; t += stride) {
            const i0 = idx ? idx.getX(t * 3) : t * 3;
            const i1 = idx ? idx.getX(t * 3 + 1) : t * 3 + 1;
            const i2 = idx ? idx.getX(t * 3 + 2) : t * 3 + 2;
            const x0 = pad + uvAttr.getX(i0) * inner;
            const y0 = pad + (1 - uvAttr.getY(i0)) * inner;
            const x1 = pad + uvAttr.getX(i1) * inner;
            const y1 = pad + (1 - uvAttr.getY(i1)) * inner;
            const x2 = pad + uvAttr.getX(i2) * inner;
            const y2 = pad + (1 - uvAttr.getY(i2)) * inner;
            ctx.moveTo(x0, y0);
            ctx.lineTo(x1, y1);
            ctx.lineTo(x2, y2);
            ctx.lineTo(x0, y0);
            drawnTris += 1;
          }
        }
        ctx.stroke();
      },
      exportGlb: () =>
        new Promise<Blob | null>((resolve) => {
          const rootToExport = loadedRoot;
          if (!rootToExport) {
            resolve(null);
            return;
          }
          // Temporarily restore original PBR materials and hide wire overlays for a clean game-ready GLB
          const prevMats = new Map<THREE.Mesh, THREE.Material | THREE.Material[]>();
          for (const [mat, origSide] of originalMaterialSides.entries()) {
            mat.side = origSide;
            mat.needsUpdate = true;
          }
          for (const [mesh, origMat] of originalMaterials.entries()) {
            prevMats.set(mesh, mesh.material);
            mesh.material = origMat;
          }
          const prevWireVis = wireOverlays.map((w) => w.visible);
          wireOverlays.forEach((w) => {
            w.visible = false;
          });

          void import('three/examples/jsm/exporters/GLTFExporter.js').then(({ GLTFExporter }) => {
          const exporter = new GLTFExporter();
          exporter.parse(
            rootToExport,
            (result) => {
              for (const [mesh, m] of prevMats.entries()) mesh.material = m;
              wireOverlays.forEach((w, i) => {
                w.visible = prevWireVis[i];
              });
              if (result instanceof ArrayBuffer) {
                resolve(new Blob([result], { type: 'model/gltf-binary' }));
              } else {
                resolve(new Blob([JSON.stringify(result)], { type: 'model/gltf+json' }));
              }
            },
            () => {
              for (const [mesh, m] of prevMats.entries()) mesh.material = m;
              wireOverlays.forEach((w, i) => {
                w.visible = prevWireVis[i];
              });
              resolve(null);
            },
            { binary: true, animations: clips, onlyVisible: true }
          );
          }).catch(() => resolve(null));
        }),
      applyExternalCamera: (pos, target) => {
        applyingExternalCam = true;
        perspCamera.position.set(pos[0], pos[1], pos[2]);
        orthoCamera.position.set(pos[0], pos[1], pos[2]);
        controls.target.set(target[0], target[1], target[2]);
        controls.update();
        applyingExternalCam = false;
        requestRenderFn(3);
      },
    };

    const attachLoadedModel = (root: THREE.Object3D, loadedClips: THREE.AnimationClip[]) => {
      if (disposed) {
        disposeObject3DDeterministic(root);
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
          for (const m of mats) {
            matSet.add(m);
            if (!originalMaterialSides.has(m)) originalMaterialSides.set(m, m.side);
          }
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

      // Build sampled batched vertex-normals hedgehog overlay (<= 2500 vertices for 0-lag)
      root.updateMatrixWorld(true);
      const vnPositions: number[] = [];
      const maxDim = Math.max(size.x, size.y, size.z, 0.1);
      const normalLen = Math.max(maxDim * 0.035, 0.015);
      let totalVerts = 0;
      root.traverse((obj) => {
        if ((obj as THREE.Mesh).isMesh) {
          const geom = (obj as THREE.Mesh).geometry;
          if (geom?.attributes?.position && geom?.attributes?.normal) {
            totalVerts += geom.attributes.position.count;
          }
        }
      });
      const stride = Math.max(1, Math.ceil(totalVerts / 2500));
      const vPos = new THREE.Vector3();
      const vNorm = new THREE.Vector3();
      const normalMat = new THREE.Matrix3();
      root.traverse((obj) => {
        if (!(obj as THREE.Mesh).isMesh) return;
        const mesh = obj as THREE.Mesh;
        const posAttr = mesh.geometry?.attributes?.position;
        const normAttr = mesh.geometry?.attributes?.normal;
        if (!posAttr || !normAttr) return;
        normalMat.getNormalMatrix(mesh.matrixWorld);
        for (let i = 0; i < posAttr.count; i += stride) {
          vPos.fromBufferAttribute(posAttr, i).applyMatrix4(mesh.matrixWorld);
          vNorm.fromBufferAttribute(normAttr, i).applyMatrix3(normalMat).normalize();
          vnPositions.push(
            vPos.x, vPos.y, vPos.z,
            vPos.x + vNorm.x * normalLen,
            vPos.y + vNorm.y * normalLen,
            vPos.z + vNorm.z * normalLen,
          );
        }
      });
      if (vnPositions.length > 0) {
        const vnGeo = new THREE.BufferGeometry();
        vnGeo.setAttribute('position', new THREE.Float32BufferAttribute(vnPositions, 3));
        const vnMat = new THREE.LineBasicMaterial({
          color: 0x38bdf8,
          transparent: true,
          opacity: 0.78,
        });
        vertexNormalsHelper = new THREE.LineSegments(vnGeo, vnMat);
        vertexNormalsHelper.visible = stateRef.current.showVertexNormals;
        scene.add(vertexNormalsHelper);
      }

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

      modelBox = new THREE.Box3().setFromObject(root);
      const sphere = new THREE.Sphere();
      modelBox.getBoundingSphere(sphere);

      // Collect morph targets / blendshapes across all meshes
      morphBindings.clear();
      root.traverse((obj) => {
        const mesh = obj as THREE.Mesh;
        if (!mesh.isMesh || !mesh.morphTargetDictionary || !mesh.morphTargetInfluences) return;
        for (const [mName, idx] of Object.entries(mesh.morphTargetDictionary)) {
          const list = morphBindings.get(mName) ?? [];
          list.push({ mesh, index: idx });
          morphBindings.set(mName, list);
        }
      });
      const collectedMorphs: MorphTargetInfo[] = Array.from(morphBindings.entries()).map(
        ([name, list]) => ({
          name,
          value: list[0]?.mesh.morphTargetInfluences?.[list[0].index] ?? 0,
          meshCount: list.length,
        })
      );
      setMorphTargets(collectedMorphs);

      // Summarize UV bounds across meshes
      const sampleUvs: number[] = [];
      root.traverse((obj) => {
        const mesh = obj as THREE.Mesh;
        if (!mesh.isMesh) return;
        const uvAttr = mesh.geometry?.getAttribute('uv');
        if (!uvAttr) return;
        const step = uvAttr.count > 10000 ? Math.ceil(uvAttr.count / 10000) : 1;
        for (let i = 0; i < uvAttr.count; i += step) {
          sampleUvs.push(uvAttr.getX(i), uvAttr.getY(i));
        }
      });
      setUvSummary(sampleUvs.length > 0 ? analyzeUvBounds(sampleUvs) : null);
      frameRadius = Math.max(sphere.radius, 0.25);
      frameCenterY = Math.max(size.y * 0.5, 0.1);

      const gridScale = Math.max(1, Math.ceil(frameRadius * 1.2));
      gridHelper.scale.set(gridScale, 1, gridScale);
      axesHelper.scale.setScalar(Math.max(0.5, frameRadius * 0.7));
      scaleRefGroup.position.set(-Math.max(size.x * 0.6 + 0.55, 1.05), 0, 0);

      // Run live GLB QA inspection (also copies uv -> uv2 for r128 aoMap parity)
      const qa = inspectLoadedModelQa(root, loadedClips, { copyAoUv2: true });
      setQaReport(qa);

      // Build translucent amber wireframe overlays for COL_* / *collider* meshes
      root.updateMatrixWorld(true);
      const colUuidSet = new Set(qa.colliderMeshUuids);
      root.traverse((obj) => {
        const mesh = obj as THREE.Mesh;
        if (!mesh.isMesh || !mesh.geometry || !colUuidSet.has(mesh.uuid)) return;
        const cGeo = new THREE.WireframeGeometry(mesh.geometry);
        const cLines = new THREE.LineSegments(cGeo, colliderWireMat);
        cLines.matrixAutoUpdate = false;
        cLines.matrix.copy(mesh.matrixWorld);
        cLines.matrixWorld.copy(mesh.matrixWorld);
        cLines.renderOrder = 10;
        colliderOverlayGroup.add(cLines);
      });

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
        qaReport: qa,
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
      estimatedVramBytes = estimateTextureVramBytes(collectedTexDims);
      setTextureDims(collectedTexDims);
      onStatsReady?.(computedStats);

      applyVisualFlags();
      fitCamera('hero');
      setLoading(false);
    };

    const ext = extension.toLowerCase();
    const onLoadError = (err: unknown) => {
      if (disposed) return;
      const classified = classifyModelLoadError(err, filename);
      setError(classified.summary);
      setErrorHint(classified.hint);
      setLoading(false);
    };

    // For local multi-file .gltf and .obj, use path-scoped /api/hermes/local-dir so
    // Three.js resolves sibling .bin, .mtl, and texture files automatically!
    const siblingBaseUrl =
      isLocalFile && rawSource && (ext === '.gltf' || ext === '.obj' || ext === '.fbx')
        ? buildLocalDirAssetUrl(rawSource)
        : null;
    const effectiveSrc = siblingBaseUrl
      ? withAssetCacheBust(siblingBaseUrl, reloadNonce)
      : src;

    if (ext === '.glb' || ext === '.gltf') {
      const loader = new GLTFLoader();
      loader.setDRACOLoader(getSharedDracoLoader());
      loader.setKTX2Loader(getSharedKtx2Loader(renderer));
      loader.setMeshoptDecoder(MeshoptDecoder);
      loader.load(
        effectiveSrc,
        (gltf) => attachLoadedModel(gltf.scene, gltf.animations || []),
        undefined,
        onLoadError
      );
    } else if (ext === '.obj') {
      void Promise.all([
        import('three/examples/jsm/loaders/OBJLoader.js'),
        import('three/examples/jsm/loaders/MTLLoader.js'),
      ])
        .then(([{ OBJLoader }, { MTLLoader }]) => {
          if (disposed) return;
          const loadObj = (materials?: InstanceType<typeof MTLLoader.MaterialCreator>) => {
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
        })
        .catch(onLoadError);
    } else if (ext === '.stl') {
      void import('three/examples/jsm/loaders/STLLoader.js')
        .then(({ STLLoader }) => {
          if (disposed) return;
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
        })
        .catch(onLoadError);
    } else if (ext === '.fbx') {
      void import('three/examples/jsm/loaders/FBXLoader.js')
        .then(({ FBXLoader }) => {
          if (disposed) return;
          const loader = new FBXLoader();
          loader.load(
            effectiveSrc,
            (fbx) => {
              fbx.traverse((child) => {
                const mesh = child as THREE.Mesh;
                if (mesh.isMesh && !mesh.material) {
                  mesh.material = new THREE.MeshStandardMaterial({
                    color: 0xcbd5e1,
                    roughness: 0.55,
                    metalness: 0.15,
                  });
                }
              });
              attachLoadedModel(fbx, fbx.animations || []);
            },
            undefined,
            onLoadError
          );
        })
        .catch(onLoadError);
    } else if (ext === '.ply') {
      void import('three/examples/jsm/loaders/PLYLoader.js')
        .then(({ PLYLoader }) => {
          if (disposed) return;
          const loader = new PLYLoader();
          loader.load(
            effectiveSrc,
            (geometry) => {
              if (!geometry.getAttribute('normal')) {
                geometry.computeVertexNormals();
              }
              const hasVertexColors = Boolean(geometry.getAttribute('color'));
              const mat = new THREE.MeshStandardMaterial({
                color: hasVertexColors ? 0xffffff : 0x94a3b8,
                vertexColors: hasVertexColors,
                roughness: 0.5,
                metalness: 0.15,
              });
              const mesh = new THREE.Mesh(geometry, mat);
              const group = new THREE.Group();
              group.add(mesh);
              attachLoadedModel(group, []);
            },
            undefined,
            onLoadError
          );
        })
        .catch(onLoadError);
    } else {
      setError(`Unsupported 3D format: ${ext}`);
      setErrorHint('Supported formats: .glb, .gltf, .obj, .stl, .fbx, .ply');
      setLoading(false);
    }

    const renderCtrl = createOnDemandRenderController(true);
    const clock = new THREE.Clock();
    let rafId = 0;
    let animUiAcc = 0;
    let perfFrames = 0;
    let perfWorkMsAcc = 0;
    let perfWindowStart = performance.now();
    let glErrorChecked = false;

    const pushStageMetrics = (idle: boolean, fps: number, frameMs: number) => {
      const info = renderer.info;
      if (showPerfHudRef.current) {
        setPerfHud({
          fps: idle ? 0 : fps,
          frameMs: idle ? 0 : frameMs,
          drawCalls: info.render.calls,
          triangles: info.render.triangles,
          geometries: info.memory.geometries,
          textures: info.memory.textures,
          vramBytes: estimatedVramBytes,
          idle,
        });
      }
      resourceMonitorStore.reportUiTab('stage', {
        avgFrameMs: idle ? 0 : frameMs,
        gpuDrawCalls: info.render.calls,
        gpuTriangles: info.render.triangles,
        gpuGeometries: info.memory.geometries,
        gpuTextures: info.memory.textures,
        estimatedVramBytes,
        activeRafCount: idle ? 0 : 1,
      });
    };

    const scheduleNextFrame = () => {
      if (disposed || rafId !== 0 || contextLost) return;
      rafId = window.requestAnimationFrame(animate);
    };

    requestRenderFn = (dampingFrames = 2) => {
      if (disposed || contextLost) return;
      renderCtrl.markDirty(dampingFrames);
      scheduleNextFrame();
    };

    const resizeObserver = new ResizeObserver((entries) => {
      if (disposed) return;
      const rect = entries[0]?.contentRect;
      if (!rect || rect.width < 10 || rect.height < 10) return;
      perspCamera.aspect = rect.width / rect.height;
      perspCamera.updateProjectionMatrix();
      syncOrthoFrustum(perspCamera.aspect);
      renderer.setSize(rect.width, rect.height, false);
      if (composer) {
        composer.setSize(rect.width, rect.height);
        bloomPass?.resolution.set(rect.width, rect.height);
      }
      requestRenderFn(2);
    });
    resizeObserver.observe(container);

    const onVisibilityChange = () => {
      if (typeof document !== 'undefined' && !document.hidden) {
        requestRenderFn(2);
      }
    };
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibilityChange);
    }

    const animate = () => {
      rafId = 0;
      if (disposed || contextLost) return;
      const hasActiveAnim = Boolean(mixer && stateRef.current.playingAnim && clips.length > 0);
      const isHidden = typeof document !== 'undefined' ? document.hidden : false;
      const shouldRender = renderCtrl.shouldRenderFrame({
        hasActiveAnimation: hasActiveAnim,
        autoRotate: stateRef.current.autoRotate,
        recording: stateRef.current.recording,
        documentHidden: isHidden,
      });
      if (!shouldRender) {
        pushStageMetrics(true, 0, 0);
        return;
      }

      const frameStart = performance.now();
      const dt = Math.min(clock.getDelta(), 0.1);
      if (hasActiveAnim && mixer) {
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
      renderFrame();
      renderCtrl.consumeFrame();

      if (!glErrorChecked && loadedRoot) {
        glErrorChecked = true;
        const glErr = checkWebGlError(renderer);
        if (glErr) {
          setError(glErr);
          setErrorHint('Try disabling Bloom or clicking Reload.');
        }
      }

      const frameWork = performance.now() - frameStart;
      perfFrames += 1;
      perfWorkMsAcc += frameWork;
      const now = performance.now();
      const windowElapsed = now - perfWindowStart;
      if (windowElapsed >= 500) {
        const fps = Math.round((perfFrames * 1000) / windowElapsed);
        const avgMs = Number((perfWorkMsAcc / Math.max(1, perfFrames)).toFixed(2));
        pushStageMetrics(false, fps, avgMs);
        perfFrames = 0;
        perfWorkMsAcc = 0;
        perfWindowStart = now;
      }

      // Continue rAF ONLY if another frame is needed; otherwise go completely idle!
      if (
        renderCtrl.shouldRenderFrame({
          hasActiveAnimation: hasActiveAnim,
          autoRotate: stateRef.current.autoRotate,
          recording: stateRef.current.recording,
          documentHidden: isHidden,
        })
      ) {
        scheduleNextFrame();
      } else {
        pushStageMetrics(true, 0, Number(frameWork.toFixed(2)));
      }
    };
    scheduleNextFrame();

    return () => {
      disposed = true;
      sceneApiRef.current = null;
      window.cancelAnimationFrame(rafId);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibilityChange);
      }
      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
        try {
          mediaRecorderRef.current.stop();
        } catch {
          // ignore
        }
      }
      resizeObserver.disconnect();
      renderer.domElement.removeEventListener('pointerdown', onPointerDown);
      renderer.domElement.removeEventListener('pointerup', onPointerUp);
      controls.removeEventListener('change', onControlsChange);
      controls.removeEventListener('start', onControlsStart);
      controls.removeEventListener('end', onControlsEnd);
      renderer.domElement.removeEventListener('webglcontextlost', onContextLost);
      renderer.domElement.removeEventListener('webglcontextrestored', onContextRestored);
      clearMeasurement();
      scene.remove(measureGroup);
      measureDotGeo.dispose();
      measureDotMat.dispose();
      measureLineMat.dispose();
      backfaceMat.dispose();
      controls.dispose();
      // Restore original materials before disposing root so shared debug mats aren't double-disposed
      for (const [mesh, origMat] of originalMaterials.entries()) {
        mesh.material = origMat;
      }
      originalMaterials.clear();
      for (const overlay of wireOverlays) {
        overlay.geometry.dispose();
      }
      wireOverlays.length = 0;
      if (vertexNormalsHelper) {
        scene.remove(vertexNormalsHelper);
        disposeHelperObject(vertexNormalsHelper);
        vertexNormalsHelper = null;
      }
      if (boxHelper) {
        scene.remove(boxHelper);
        disposeHelperObject(boxHelper);
        boxHelper = null;
      }
      if (skeletonHelper) {
        scene.remove(skeletonHelper);
        disposeHelperObject(skeletonHelper);
        skeletonHelper = null;
      }
      while (colliderOverlayGroup.children.length > 0) {
        const ch = colliderOverlayGroup.children[0] as THREE.LineSegments;
        colliderOverlayGroup.remove(ch);
        if (ch.geometry) ch.geometry.dispose();
      }
      scene.remove(colliderOverlayGroup);
      colliderWireMat.dispose();
      for (const [mat, origSide] of originalMaterialSides.entries()) {
        mat.side = origSide;
      }
      originalMaterialSides.clear();
      scene.remove(scaleRefGroup);
      disposeObject3DDeterministic(scaleRefGroup);
      if (loadedRoot) {
        scene.remove(loadedRoot);
        disposeObject3DDeterministic(loadedRoot);
        loadedRoot = null;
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
      disposeHelperObject(gridHelper);
      disposeHelperObject(axesHelper);
      disposeComposer();
      envTarget.dispose();
      pmrem.dispose();
      renderer.dispose();
      resourceMonitorStore.reportUiTab('stage', {
        avgFrameMs: 0,
        gpuDrawCalls: 0,
        gpuTriangles: 0,
        gpuGeometries: 0,
        gpuTextures: 0,
        estimatedVramBytes: 0,
        activeRafCount: 0,
      });
      if (renderer.domElement.parentNode === container) {
        container.removeChild(renderer.domElement);
      }
    };
  }, [src, rawSource, isLocalFile, filename, extension, reloadNonce, retryNonce]);

  const cycleLighting = () => {
    const order: LightingPreset[] = ['studio', 'harbor-day', 'sunset', 'night', 'unlit'];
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

  const handleRunVisualQa = async () => {
    if (!qaReport) return;
    const summaryLine = stats
      ? `${formatCompactCount(stats.triangles)} tris · ${stats.meshes} meshes · ${stats.materials} mats · ${formatDim(stats.width)}×${formatDim(stats.height)}×${formatDim(stats.depth)}m`
      : '';
    const prompt = buildVisualQaPrompt(filename, rawSource || filename, qaReport, summaryLine);
    const dataUrl = sceneApiRef.current?.captureTurnaroundSheet(filename, summaryLine);
    const stem = filename.replace(/\.[^.]+$/, '') || 'model';
    if (onSendSnapshotToChat && dataUrl) {
      await onSendSnapshotToChat(dataUrl, `${stem}-visual-qa-6view.png`);
    }
    if (onPrefillPrompt) {
      onPrefillPrompt(prompt);
    }
    setSentVisualQa(true);
    window.setTimeout(() => setSentVisualQa(false), 1800);
  };

  const handleToggleRecording = () => {
    if (recording && mediaRecorderRef.current) {
      mediaRecorderRef.current.stop();
      setRecording(false);
      return;
    }
    const canvas = sceneApiRef.current?.getCanvas();
    if (!canvas || typeof MediaRecorder === 'undefined' || typeof canvas.captureStream !== 'function') {
      return;
    }
    try {
      const stream = canvas.captureStream(30);
      const mimeType = MediaRecorder.isTypeSupported('video/webm;codecs=vp9')
        ? 'video/webm;codecs=vp9'
        : 'video/webm';
      const rec = new MediaRecorder(stream, { mimeType });
      recordedChunksRef.current = [];
      rec.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) recordedChunksRef.current.push(ev.data);
      };
      rec.onstop = () => {
        const blob = new Blob(recordedChunksRef.current, { type: 'video/webm' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        const stem = filename.replace(/\.[^.]+$/, '') || 'model';
        a.download = `${stem}-turntable.webm`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        window.setTimeout(() => URL.revokeObjectURL(url), 4000);
        stream.getTracks().forEach((t) => t.stop());
      };
      mediaRecorderRef.current = rec;
      rec.start();
      setRecording(true);
    } catch {
      setRecording(false);
    }
  };

  const handleExportGlb = async () => {
    if (exportingGlb) return;
    setExportingGlb(true);
    try {
      const blob = await sceneApiRef.current?.exportGlb();
      if (!blob) return;
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      const stem = filename.replace(/\.[^.]+$/, '') || 'model';
      a.download = `${stem}-export.glb`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 4000);
    } finally {
      setExportingGlb(false);
    }
  };

  const handleViewerKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const tag = (e.target as HTMLElement | null)?.tagName?.toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const k = e.key.toLowerCase();
    if (k === '1') sceneApiRef.current?.setCameraPreset('hero');
    else if (k === '2') sceneApiRef.current?.setCameraPreset('front');
    else if (k === '3') sceneApiRef.current?.setCameraPreset('back');
    else if (k === '4') sceneApiRef.current?.setCameraPreset('side');
    else if (k === '5') sceneApiRef.current?.setCameraPreset('top');
    else if (k === 'r') sceneApiRef.current?.setCameraPreset('hero');
    else if (k === 'w') setShadingMode((m) => (m === 'wire-overlay' ? 'pbr' : 'wire-overlay'));
    else if (k === 'c') setShowColliders((v) => !v);
    else if (k === 'f') setEnforceFrontSide((v) => !v);
    else if (k === 'b') setBloomEnabled((v) => !v);
    else if (k === 'p') setShowPerfHud((v) => !v);
    else if (k === 'q' && e.shiftKey) void handleRunVisualQa();
    else if (k === 'o') setOrthoMode((o) => !o);
    else if (k === ' ' && clipNames.length > 0) {
      e.preventDefault();
      setPlayingAnim((p) => !p);
    }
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
        qaReport,
      })
    : null;

  return (
    <div
      data-testid="game-model-viewer"
      tabIndex={0}
      onKeyDown={handleViewerKeyDown}
      className={`relative flex flex-col bg-[#07090E] select-none focus:outline-none ${className}`}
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
          <div
            role="alert"
            data-testid="game-model-error"
            className="absolute inset-0 bg-[#07090E]/94 flex flex-col items-center justify-center gap-2 p-5 text-center"
          >
            <Box className="w-6 h-6 text-rose-400/80" />
            <span className="font-mono text-xs text-zinc-100">{filename}</span>
            <span className="font-mono text-[10.5px] text-rose-300/95 max-w-[300px] break-words">
              {error}
            </span>
            {errorHint && (
              <span className="font-mono text-[9.5px] text-zinc-400 max-w-[300px] break-words">
                {errorHint}
              </span>
            )}
            <button
              type="button"
              onClick={() => setRetryNonce((n) => n + 1)}
              className="mt-1 h-7 px-3 rounded-lg border border-white/15 bg-white/[0.06] hover:bg-white/[0.12] font-mono text-[10.5px] text-zinc-100 inline-flex items-center gap-1.5 cursor-pointer transition-colors"
            >
              <RefreshCw className="w-3 h-3" />
              <span>Reload Viewport</span>
            </button>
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
            {qaReport && qaReport.color0Warnings.length > 0 && (
              <button
                type="button"
                onClick={() => setAuditOpen(true)}
                title={qaReport.color0Warnings[0].reason}
                className="pointer-events-auto px-1.5 py-0.5 rounded bg-rose-950/85 border border-rose-400/55 font-mono text-[9.5px] text-rose-200 cursor-pointer"
              >
                COLOR_0 ({qaReport.color0Warnings.length})
              </button>
            )}
            {qaReport && (qaReport.skinning.status === 'fail' || qaReport.skinning.status === 'warn') && (
              <button
                type="button"
                onClick={() => setAuditOpen(true)}
                title="Skinning QA issue detected — click to inspect"
                className="pointer-events-auto px-1.5 py-0.5 rounded bg-amber-950/85 border border-amber-400/55 font-mono text-[9.5px] text-amber-200 cursor-pointer"
              >
                Rig {qaReport.skinning.status === 'fail' ? '!' : '⚠'}
              </button>
            )}
            {qaReport && qaReport.missingUvs.length > 0 && (
              <button
                type="button"
                onClick={() => setAuditOpen(true)}
                title="Missing UVMap detected — click to inspect"
                className="pointer-events-auto px-1.5 py-0.5 rounded bg-amber-950/85 border border-amber-400/55 font-mono text-[9.5px] text-amber-200 cursor-pointer"
              >
                No UV ({qaReport.missingUvs.length})
              </button>
            )}
            {qaReport && qaReport.magentaTextures.some((t) => t.flagged) && (
              <button
                type="button"
                onClick={() => setAuditOpen(true)}
                title="Missing-texture magenta pixels detected"
                className="pointer-events-auto px-1.5 py-0.5 rounded bg-fuchsia-950/85 border border-fuchsia-400/55 font-mono text-[9.5px] text-fuchsia-200 cursor-pointer"
              >
                Pink Tex
              </button>
            )}
            {qaReport && qaReport.aoUv2CopiedCount > 0 && (
              <span
                title="Auto-copied uv -> uv2 for Three.js r128 aoMap parity"
                className="px-1.5 py-0.5 rounded bg-sky-950/80 border border-sky-400/40 font-mono text-[9.5px] text-sky-200"
              >
                uv2+{qaReport.aoUv2CopiedCount}
              </span>
            )}
          </div>
        )}

        {/* Toggleable Live WebGL2 Perf HUD (P) */}
        {showPerfHud && !loading && !error && (
          <div
            data-testid="game-model-perf-hud"
            className="absolute bottom-2 left-2 z-10 px-2 py-1.5 rounded-lg bg-black/82 border border-emerald-400/30 font-mono text-[9.5px] text-zinc-200 tabular-nums pointer-events-none space-y-0.5"
          >
            <div className="flex items-center gap-2">
              <span className={perfHud?.idle ? 'text-zinc-400' : 'text-emerald-300'}>
                {perfHud?.idle ? 'IDLE (0 FPS)' : `${perfHud?.fps ?? 0} FPS · ${perfHud?.frameMs ?? 0}ms`}
              </span>
              <span className="text-zinc-500">|</span>
              <span>{perfHud?.drawCalls ?? 0} dc</span>
              <span className="text-zinc-500">|</span>
              <span>{formatCompactCount(perfHud?.triangles ?? 0)} tris</span>
            </div>
            <div className="flex items-center gap-2 text-zinc-400">
              <span>{perfHud?.geometries ?? 0} geos</span>
              <span>·</span>
              <span>{perfHud?.textures ?? 0} tex</span>
              <span>·</span>
              <span>VRAM ~{formatBytesCompact(perfHud?.vramBytes ?? 0)}</span>
            </div>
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
            <button
              type="button"
              data-testid="game-model-perf-toggle"
              onClick={() => setShowPerfHud((v) => !v)}
              aria-pressed={showPerfHud}
              title="Toggle Live WebGL Perf HUD (P)"
              className={`px-1.5 py-0.5 rounded border font-mono text-[9.5px] uppercase transition-colors cursor-pointer ${
                showPerfHud
                  ? 'bg-emerald-500/25 border-emerald-400/55 text-emerald-100'
                  : 'bg-black/68 hover:bg-black/90 border-white/12 text-zinc-300 hover:text-white'
              }`}
            >
              Perf
            </button>
            <button
              type="button"
              data-testid="game-model-ortho-toggle"
              onClick={() => setOrthoMode((o) => !o)}
              aria-pressed={orthoMode}
              title={orthoMode ? 'Switch to Perspective camera' : 'Switch to Orthographic camera'}
              className={`px-1.5 py-0.5 rounded border font-mono text-[9.5px] uppercase transition-colors cursor-pointer ${
                orthoMode
                  ? 'bg-cyan-500/25 border-cyan-400/55 text-cyan-100'
                  : 'bg-black/68 hover:bg-black/90 border-white/12 text-zinc-300 hover:text-white'
              }`}
            >
              {orthoMode ? 'Ortho' : 'Persp'}
            </button>
          </div>
        )}

        {/* Bottom-Left Measure / Picked Mesh HUD */}
        {!loading && !error && (measureMode || pickedMesh) && (
          <div className="absolute bottom-2 left-2 z-10 flex flex-wrap items-center gap-1.5">
            {measureMode && (
              <div
                data-testid="game-model-measure-hud"
                className="px-2 py-1 rounded-md bg-black/82 border border-cyan-400/45 font-mono text-[10px] text-cyan-100 flex items-center gap-2"
              >
                <Ruler className="w-3 h-3 text-cyan-300 shrink-0" />
                {measureResult ? (
                  <span className="tabular-nums">
                    <strong>{measureResult.label}</strong> (Δ {measureResult.dx.toFixed(2)}×{measureResult.dy.toFixed(2)}×{measureResult.dz.toFixed(2)}m)
                  </span>
                ) : (
                  <span>
                    {measurePointCount === 0
                      ? 'Click point A on mesh'
                      : 'Click point B on mesh'}
                  </span>
                )}
                {measurePointCount > 0 && (
                  <button
                    type="button"
                    onClick={() => sceneApiRef.current?.clearMeasurement()}
                    className="text-cyan-300 hover:text-white underline cursor-pointer"
                  >
                    Clear
                  </button>
                )}
              </div>
            )}
            {pickedMesh && !measureMode && (
              <div
                data-testid="game-model-picked-hud"
                className="px-2 py-1 rounded-md bg-black/82 border border-white/18 font-mono text-[10px] text-zinc-200 flex items-center gap-2"
              >
                <span className="truncate max-w-[160px]">{pickedMesh.name}</span>
                <span className="text-zinc-400 tabular-nums">
                  {formatCompactCount(pickedMesh.triangles)} tris
                </span>
                <button
                  type="button"
                  onClick={() => {
                    sceneApiRef.current?.toggleMeshVisibility(pickedMesh.uuid);
                    setPickedMesh(null);
                  }}
                  className="text-rose-300 hover:text-white cursor-pointer"
                >
                  Hide
                </button>
                <button
                  type="button"
                  onClick={() => setPickedMesh(null)}
                  className="text-zinc-400 hover:text-white cursor-pointer"
                >
                  ×
                </button>
              </div>
            )}
          </div>
        )}

        {/* Bottom-Right Drag Hint */}
        {!loading && !error && (
          <div className="absolute bottom-1.5 right-2 z-10 font-mono text-[9.5px] text-zinc-500 pointer-events-none">
            Drag orbit · Alt+click pick · Scroll zoom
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
              { id: 'backface', label: 'Back' },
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
            data-testid="game-model-vnorms-toggle"
            onClick={() => setShowVertexNormals((v) => !v)}
            aria-pressed={showVertexNormals}
            title="Toggle 3D vertex normals hedgehog overlay"
            className={`h-6 px-1.5 rounded-md border font-mono text-[10px] transition-colors cursor-pointer ${
              showVertexNormals
                ? 'border-sky-400/55 bg-sky-500/20 text-sky-100'
                : 'border-white/10 bg-white/[0.03] text-zinc-400 hover:text-white'
            }`}
          >
            VNorms
          </button>
          <button
            type="button"
            data-testid="game-model-bloom-toggle"
            onClick={() => setBloomEnabled((b) => !b)}
            aria-pressed={bloomEnabled}
            title="Toggle HalfFloatType (samples: 0, HDR clamp <= 4.5) selective bloom"
            className={`h-6 px-1.5 rounded-md border font-mono text-[10px] inline-flex items-center gap-1 transition-colors cursor-pointer ${
              bloomEnabled
                ? 'border-amber-300/60 bg-amber-500/22 text-amber-100'
                : 'border-white/10 bg-white/[0.03] text-zinc-400 hover:text-white'
            }`}
          >
            <Sparkles className="w-2.5 h-2.5" />
            <span>Bloom</span>
          </button>
          <button
            type="button"
            data-testid="game-model-frontside-toggle"
            onClick={() => setEnforceFrontSide((f) => !f)}
            aria-pressed={enforceFrontSide}
            title="Enforce THREE.FrontSide culling to catch inverted normals on caps/hats"
            className={`h-6 px-1.5 rounded-md border font-mono text-[10px] transition-colors cursor-pointer ${
              enforceFrontSide
                ? 'border-rose-400/55 bg-rose-500/20 text-rose-100'
                : 'border-white/10 bg-white/[0.03] text-zinc-400 hover:text-white'
            }`}
          >
            Front
          </button>
          {qaReport && qaReport.colliderMeshNames.length > 0 && (
            <button
              type="button"
              data-testid="game-model-colliders-toggle"
              onClick={() => setShowColliders((c) => !c)}
              aria-pressed={showColliders}
              title={`Toggle COL_* collider wireframe overlay (${qaReport.colliderMeshNames.length} found)`}
              className={`h-6 px-1.5 rounded-md border font-mono text-[10px] transition-colors cursor-pointer ${
                showColliders
                  ? 'border-amber-400/60 bg-amber-500/20 text-amber-100'
                  : 'border-white/10 bg-white/[0.03] text-zinc-400 hover:text-white'
              }`}
            >
              COL ({qaReport.colliderMeshNames.length})
            </button>
          )}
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
            data-testid="game-model-slice-toggle"
            onClick={() => setSliceEnabled((sl) => !sl)}
            aria-pressed={sliceEnabled}
            title="Toggle interactive section clipping plane"
            className={`h-6 px-1.5 rounded-md border font-mono text-[10px] inline-flex items-center gap-1 transition-colors cursor-pointer ${
              sliceEnabled
                ? 'border-fuchsia-400/55 bg-fuchsia-500/20 text-fuchsia-100'
                : 'border-white/10 bg-white/[0.03] text-zinc-400 hover:text-white'
            }`}
          >
            <Scissors className="w-2.5 h-2.5" />
            <span>Slice</span>
          </button>
          <button
            type="button"
            data-testid="game-model-measure-toggle"
            onClick={() => {
              setMeasureMode((m) => {
                if (m) sceneApiRef.current?.clearMeasurement();
                return !m;
              });
            }}
            aria-pressed={measureMode}
            title="3D Tape Measure: click 2 points on the mesh to measure distance in meters"
            className={`h-6 px-1.5 rounded-md border font-mono text-[10px] inline-flex items-center gap-1 transition-colors cursor-pointer ${
              measureMode
                ? 'border-cyan-400/55 bg-cyan-500/20 text-cyan-100'
                : 'border-white/10 bg-white/[0.03] text-zinc-400 hover:text-white'
            }`}
          >
            <Ruler className="w-2.5 h-2.5" />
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
          <label
            title={`Tone-mapping exposure: ${exposure.toFixed(2)}`}
            className="h-6 px-1.5 rounded-md border border-white/10 bg-white/[0.03] font-mono text-[9.5px] text-zinc-400 inline-flex items-center gap-1"
          >
            <span>EV</span>
            <input
              type="range"
              aria-label="Viewport exposure"
              min={0.3}
              max={2.5}
              step={0.05}
              value={exposure}
              onChange={(e) => setExposure(clampExposure(Number(e.target.value)))}
              className="w-12 accent-[var(--ui-accent)] cursor-pointer"
            />
          </label>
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
          {morphTargets.length > 0 && (
            <button
              type="button"
              data-testid="game-model-morphs-toggle"
              onClick={() => setMorphsOpen((o) => !o)}
              aria-pressed={morphsOpen}
              title="Inspect and scrub morph targets / blendshapes"
              className={`h-6 px-2 rounded-md border font-mono text-[10px] inline-flex items-center gap-1 transition-colors cursor-pointer ${
                morphsOpen
                  ? 'border-[rgba(var(--ui-accent-rgb),0.55)] bg-[rgba(var(--ui-accent-rgb),0.18)] text-white'
                  : 'border-white/10 bg-white/[0.03] text-zinc-300 hover:text-white'
              }`}
            >
              <Sliders className="w-2.5 h-2.5" />
              <span>Shapes ({morphTargets.length})</span>
            </button>
          )}
          {uvSummary && (
            <button
              type="button"
              data-testid="game-model-uvmap-toggle"
              onClick={() => setUvMapOpen((o) => !o)}
              aria-pressed={uvMapOpen}
              title="Inspect 2D UV wireframe layout & [0,1] bounds"
              className={`h-6 px-2 rounded-md border font-mono text-[10px] inline-flex items-center gap-1 transition-colors cursor-pointer ${
                uvMapOpen
                  ? 'border-emerald-400/55 bg-emerald-500/20 text-emerald-100'
                  : 'border-white/10 bg-white/[0.03] text-zinc-300 hover:text-white'
              }`}
            >
              <span>UV Map</span>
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
            data-testid="game-model-record-webm"
            onClick={handleToggleRecording}
            aria-pressed={recording}
            title={recording ? 'Stop recording and save .webm video' : 'Record 30fps WebM turntable video'}
            className={`h-6 px-2 rounded-md border font-mono text-[10px] inline-flex items-center gap-1 transition-colors cursor-pointer ${
              recording
                ? 'border-rose-400/60 bg-rose-500/25 text-rose-100'
                : 'border-white/10 bg-white/[0.03] hover:bg-white/[0.08] text-zinc-300 hover:text-white'
            }`}
          >
            {recording ? (
              <>
                <Square className="w-2.5 h-2.5 fill-current" />
                <span>Stop</span>
              </>
            ) : (
              <>
                <Video className="w-2.5 h-2.5" />
                <span>Rec</span>
              </>
            )}
          </button>
          <button
            type="button"
            data-testid="game-model-export-glb"
            onClick={() => void handleExportGlb()}
            disabled={exportingGlb || loading}
            title="Export visible meshes & materials as binary .glb"
            className="h-6 px-2 rounded-md border border-white/10 bg-white/[0.03] hover:bg-white/[0.08] disabled:opacity-45 font-mono text-[10px] text-zinc-300 hover:text-white inline-flex items-center gap-1 transition-colors cursor-pointer"
          >
            <Download className="w-2.5 h-2.5" />
            <span>{exportingGlb ? '…' : 'GLB'}</span>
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
          {(onSendSnapshotToChat || onPrefillPrompt) && qaReport && (
            <button
              type="button"
              data-testid="game-model-run-visual-qa"
              onClick={() => void handleRunVisualQa()}
              title="Capture 6-view sheet and prefill a structured GLB QA critique prompt"
              className="h-6 px-2 rounded-md border border-amber-400/40 bg-amber-500/14 hover:bg-amber-500/24 font-mono text-[10px] text-amber-100 hover:text-white inline-flex items-center gap-1 transition-colors cursor-pointer"
            >
              {sentVisualQa ? (
                <>
                  <Check className="w-2.5 h-2.5" />
                  <span>QA Sent</span>
                </>
              ) : (
                <>
                  <ShieldCheck className="w-2.5 h-2.5" />
                  <span>Visual QA</span>
                </>
              )}
            </button>
          )}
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

      {/* Interactive Section Clipping Plane Bar */}
      {sliceEnabled && (
        <div
          data-testid="game-model-slice-bar"
          className="flex flex-wrap items-center justify-between gap-2 px-2.5 py-1.5 border-t border-fuchsia-400/20 bg-fuchsia-950/20"
        >
          <div className="flex items-center gap-1.5">
            <Scissors className="w-3 h-3 text-fuchsia-300" />
            <span className="font-mono text-[10px] text-fuchsia-200 uppercase">Section Slice</span>
            <div className="flex items-center gap-0.5 ml-1">
              {(['y', 'x', 'z'] as const).map((ax) => (
                <button
                  key={ax}
                  type="button"
                  onClick={() => setSliceAxis(ax)}
                  className={`h-5 px-1.5 rounded border font-mono text-[9.5px] uppercase cursor-pointer transition-colors ${
                    sliceAxis === ax
                      ? 'border-fuchsia-400/60 bg-fuchsia-500/25 text-white'
                      : 'border-white/10 bg-white/[0.03] text-zinc-400 hover:text-white'
                  }`}
                >
                  {ax}
                </button>
              ))}
            </div>
          </div>
          <div className="flex items-center gap-2 flex-1 max-w-[240px]">
            <input
              type="range"
              aria-label="Section slice height"
              min={2}
              max={98}
              step={1}
              value={slicePercent}
              onChange={(e) => setSlicePercent(Number(e.target.value))}
              className="flex-1 accent-fuchsia-400 cursor-pointer"
            />
            <span className="font-mono text-[10px] text-fuchsia-200 tabular-nums w-8 text-right">
              {slicePercent}%
            </span>
          </div>
        </div>
      )}

      {/* Collapsible Morph Targets / Blendshapes Drawer */}
      {morphsOpen && morphTargets.length > 0 && (
        <div
          data-testid="game-model-morph-drawer"
          className="max-h-[170px] overflow-y-auto cyber-scroll border-t border-white/[0.07] bg-[#090C13] px-2.5 py-2 space-y-1.5"
        >
          <div className="flex items-center justify-between pb-0.5">
            <span className="font-mono text-[9.5px] uppercase tracking-wider text-zinc-500">
              Morph Targets / Blendshapes ({morphTargets.length})
            </span>
            <button
              type="button"
              onClick={() => sceneApiRef.current?.resetMorphWeights()}
              className="font-mono text-[10px] text-[var(--ui-accent-soft)] hover:text-white cursor-pointer"
            >
              Reset all
            </button>
          </div>
          {morphTargets.map((mt) => (
            <div key={mt.name} className="flex items-center gap-2">
              <span className="font-mono text-[10px] text-zinc-300 truncate w-28 shrink-0" title={mt.name}>
                {mt.name}
              </span>
              <input
                type="range"
                aria-label={`Blendshape ${mt.name}`}
                min={0}
                max={1}
                step={0.01}
                value={mt.value}
                onChange={(e) => sceneApiRef.current?.setMorphWeight(mt.name, Number(e.target.value))}
                className="flex-1 accent-[var(--ui-accent)] cursor-pointer"
              />
              <span className="font-mono text-[9.5px] text-zinc-400 tabular-nums w-9 text-right">
                {Math.round(mt.value * 100)}%
              </span>
            </div>
          ))}
        </div>
      )}

      {/* Collapsible 2D UV Layout Wireframe Drawer */}
      {uvMapOpen && uvSummary && (
        <div
          data-testid="game-model-uvmap-drawer"
          className="border-t border-white/[0.07] bg-[#090C13] px-2.5 py-2 flex flex-wrap items-start gap-3"
        >
          <canvas
            ref={uvCanvasRef}
            width={220}
            height={220}
            aria-label="2D UV wireframe layout"
            className="w-[180px] h-[180px] rounded-md border border-white/12 bg-[#07090E] shrink-0"
          />
          <div className="flex-1 min-w-[160px] space-y-1.5 font-mono text-[10px]">
            <div className="text-[9.5px] uppercase tracking-wider text-zinc-500">
              2D UV Layout ([0, 1] Tile)
            </div>
            <div className="text-zinc-300 tabular-nums">
              U: [{uvSummary.minU}, {uvSummary.maxU}] · V: [{uvSummary.minV}, {uvSummary.maxV}]
            </div>
            <div
              className={
                uvSummary.hasUdimOrTiling ? 'text-amber-300' : 'text-emerald-300'
              }
            >
              {uvSummary.hasUdimOrTiling
                ? `Tiling / UDIM detected (${uvSummary.outOfBoundsCount} sampled UVs outside 0–1)`
                : 'All sampled UVs packed cleanly inside [0, 1]'}
            </div>
            {onSendSnapshotToChat && (
              <button
                type="button"
                onClick={async () => {
                  if (!uvCanvasRef.current) return;
                  const stem = filename.replace(/\.[^.]+$/, '') || 'model';
                  await onSendSnapshotToChat(uvCanvasRef.current.toDataURL('image/png'), `${stem}-uv-map.png`);
                }}
                className="h-6 px-2 rounded-md border border-emerald-400/35 bg-emerald-500/14 hover:bg-emerald-500/24 text-emerald-200 hover:text-white inline-flex items-center gap-1 cursor-pointer transition-colors"
              >
                <MessageSquarePlus className="w-2.5 h-2.5" />
                <span>Send UV to Hermes</span>
              </button>
            )}
          </div>
        </div>
      )}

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
                  buildOptimizationPrompt(filename, rawSource || filename, audit, qaReport)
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
            <button
              type="button"
              data-testid="game-model-anim-prev-frame"
              onClick={() => {
                setPlayingAnim(false);
                sceneApiRef.current?.seekAnim(stepAnimTime(animTime, animDuration, -1, 30));
              }}
              title="Step animation back 1 frame (-1/30s)"
              className="h-6 px-1.5 rounded-md border border-white/12 bg-white/[0.04] hover:bg-white/[0.1] font-mono text-[9.5px] text-zinc-300 hover:text-white shrink-0 cursor-pointer"
            >
              -1f
            </button>
            <button
              type="button"
              data-testid="game-model-anim-next-frame"
              onClick={() => {
                setPlayingAnim(false);
                sceneApiRef.current?.seekAnim(stepAnimTime(animTime, animDuration, 1, 30));
              }}
              title="Step animation forward 1 frame (+1/30s)"
              className="h-6 px-1.5 rounded-md border border-white/12 bg-white/[0.04] hover:bg-white/[0.1] font-mono text-[9.5px] text-zinc-300 hover:text-white shrink-0 cursor-pointer"
            >
              +1f
            </button>
            {qaReport && qaReport.loopClosure[activeClipIdx] && (
              <span
                data-testid="game-model-loop-badge"
                title={`Loop delta: pos ${qaReport.loopClosure[activeClipIdx].maxPositionError}m, rot ${qaReport.loopClosure[activeClipIdx].maxRotationErrorRad}rad`}
                className={`px-1.5 py-0.5 rounded border font-mono text-[9px] shrink-0 ${
                  qaReport.loopClosure[activeClipIdx].closed
                    ? 'border-emerald-400/40 bg-emerald-500/15 text-emerald-200'
                    : 'border-amber-400/50 bg-amber-500/18 text-amber-200'
                }`}
              >
                {qaReport.loopClosure[activeClipIdx].closed ? 'Loop OK' : 'Loop Δ'}
              </span>
            )}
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
            {[0.25, 0.5, 1, 2].map((spd) => (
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
