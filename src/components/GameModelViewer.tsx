import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { OBJLoader } from 'three/examples/jsm/loaders/OBJLoader.js';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import {
  Box,
  Camera,
  Grid,
  Loader2,
  Pause,
  Play,
  RefreshCw,
  RotateCw,
  Sun,
  Triangle,
} from 'lucide-react';

export type LightingPreset = 'studio' | 'sunset' | 'night' | 'unlit';
export type CameraPreset = 'hero' | 'front' | 'side' | 'top';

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

interface GameModelViewerProps {
  src: string;
  filename: string;
  extension: string;
  reloadNonce?: number;
  compact?: boolean;
  className?: string;
  onStatsReady?: (stats: ModelStats) => void;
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
  filename,
  extension,
  reloadNonce = 0,
  compact = false,
  className = '',
  onStatsReady,
}: GameModelViewerProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [stats, setStats] = useState<ModelStats | null>(null);

  const [wireframe, setWireframe] = useState(false);
  const [showGrid, setShowGrid] = useState(true);
  const [showAxes, setShowAxes] = useState(false);
  const [autoRotate, setAutoRotate] = useState(false);
  const [lighting, setLighting] = useState<LightingPreset>('studio');

  const [clipNames, setClipNames] = useState<string[]>([]);
  const [activeClipIdx, setActiveClipIdx] = useState(0);
  const [playingAnim, setPlayingAnim] = useState(true);
  const [animSpeed, setAnimSpeed] = useState(1);

  // Refs to synchronize React state with the live Three.js loop without recreating WebGL context
  const stateRef = useRef({
    wireframe,
    showGrid,
    showAxes,
    autoRotate,
    lighting,
    activeClipIdx,
    playingAnim,
    animSpeed,
  });
  stateRef.current = {
    wireframe,
    showGrid,
    showAxes,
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
    captureSnapshot: () => void;
  } | null>(null);

  useEffect(() => {
    sceneApiRef.current?.applyVisualFlags();
  }, [wireframe, showGrid, showAxes, autoRotate, lighting]);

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
    setClipNames([]);
    setActiveClipIdx(0);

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

    let loadedRoot: THREE.Object3D | null = null;
    let mixer: THREE.AnimationMixer | null = null;
    let clips: THREE.AnimationClip[] = [];
    let currentAction: THREE.AnimationAction | null = null;
    let frameRadius = 2.0;
    let frameCenterY = 0.75;

    const fitCamera = (preset: CameraPreset) => {
      const dist = Math.max(frameRadius * 2.35, 0.6);
      const target = new THREE.Vector3(0, frameCenterY, 0);
      if (preset === 'front') {
        camera.position.set(0, frameCenterY, dist);
      } else if (preset === 'side') {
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
        // unlit / flat albedo check
        scene.background = new THREE.Color(0x11141c);
        scene.environment = null;
        hemiLight.intensity = 0;
        keyLight.intensity = 0;
        rimLight.intensity = 0;
        unlitAmbient.intensity = 2.6;
        renderer.toneMappingExposure = 1.0;
      }

      if (loadedRoot) {
        loadedRoot.traverse((obj) => {
          const mesh = obj as THREE.Mesh;
          if (!mesh.isMesh || !mesh.material) return;
          const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
          for (const m of mats) {
            if ('wireframe' in m) {
              (m as THREE.MeshStandardMaterial).wireframe = s.wireframe;
            }
          }
        });
      }
    };

    const selectClip = (idx: number) => {
      if (!mixer || clips.length === 0) return;
      const safeIdx = Math.max(0, Math.min(idx, clips.length - 1));
      if (currentAction) {
        currentAction.stop();
      }
      currentAction = mixer.clipAction(clips[safeIdx]);
      currentAction.reset().play();
    };

    const captureSnapshot = () => {
      renderer.render(scene, camera);
      const dataUrl = renderer.domElement.toDataURL('image/png');
      const a = document.createElement('a');
      a.href = dataUrl;
      const stem = filename.replace(/\.[^.]+$/, '') || 'model';
      a.download = `${stem}-snapshot.png`;
      document.body.appendChild(a);
      a.click();
      a.remove();
    };

    sceneApiRef.current = {
      setCameraPreset: fitCamera,
      applyVisualFlags,
      selectClip,
      captureSnapshot,
    };

    const attachLoadedModel = (root: THREE.Object3D, loadedClips: THREE.AnimationClip[]) => {
      if (disposed) {
        disposeObject3D(root);
        return;
      }

      // Compute raw stats & bounding box before centering
      let triangles = 0;
      let vertices = 0;
      let meshes = 0;
      const matSet = new Set<THREE.Material>();

      root.traverse((obj) => {
        const mesh = obj as THREE.Mesh;
        if (!mesh.isMesh || !mesh.geometry) return;
        meshes += 1;
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        const pos = mesh.geometry.attributes.position;
        if (pos) vertices += pos.count;
        if (mesh.geometry.index) {
          triangles += Math.round(mesh.geometry.index.count / 3);
        } else if (pos) {
          triangles += Math.round(pos.count / 3);
        }
        if (mesh.material) {
          const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
          for (const m of mats) matSet.add(m);
        }
      });

      const box = new THREE.Box3().setFromObject(root);
      const size = new THREE.Vector3();
      const center = new THREE.Vector3();
      box.getSize(size);
      box.getCenter(center);

      // Center horizontally and rest bottom on y=0 ground plane
      root.position.x -= center.x;
      root.position.z -= center.z;
      root.position.y -= box.min.y;

      scene.add(root);
      loadedRoot = root;

      const sphere = new THREE.Sphere();
      new THREE.Box3().setFromObject(root).getBoundingSphere(sphere);
      frameRadius = Math.max(sphere.radius, 0.25);
      frameCenterY = Math.max(size.y * 0.5, 0.1);

      // Scale grid proportionally to model footprint
      const gridScale = Math.max(1, Math.ceil(frameRadius * 1.2));
      gridHelper.scale.set(gridScale, 1, gridScale);
      axesHelper.scale.setScalar(Math.max(0.5, frameRadius * 0.7));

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
      setStats(computedStats);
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

    if (ext === '.glb' || ext === '.gltf') {
      const loader = new GLTFLoader();
      loader.load(
        src,
        (gltf) => attachLoadedModel(gltf.scene, gltf.animations || []),
        undefined,
        onLoadError
      );
    } else if (ext === '.obj') {
      const loader = new OBJLoader();
      loader.load(
        src,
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
    } else if (ext === '.stl') {
      const loader = new STLLoader();
      loader.load(
        src,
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
    const animate = () => {
      if (disposed) return;
      rafId = window.requestAnimationFrame(animate);
      const dt = Math.min(clock.getDelta(), 0.1);
      if (mixer && stateRef.current.playingAnim) {
        mixer.update(dt * stateRef.current.animSpeed);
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
      if (loadedRoot) {
        scene.remove(loadedRoot);
        disposeObject3D(loadedRoot);
      }
      gridHelper.geometry.dispose();
      axesHelper.geometry.dispose();
      envTarget.dispose();
      pmrem.dispose();
      renderer.dispose();
      if (renderer.domElement.parentNode === container) {
        container.removeChild(renderer.domElement);
      }
    };
  }, [src, filename, extension, reloadNonce]);

  const cycleLighting = () => {
    const order: LightingPreset[] = ['studio', 'sunset', 'night', 'unlit'];
    setLighting((cur) => order[(order.indexOf(cur) + 1) % order.length]);
  };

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

        {/* Top-Left Telemetry Badge (Triangles / Dimensions) */}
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
            {(['hero', 'front', 'side', 'top'] as const).map((preset) => (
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

      {/* Inspector Controls Bar */}
      <div className="flex flex-wrap items-center justify-between gap-1.5 px-2.5 py-1.5 border-t border-white/[0.07] bg-[#0B0E16]">
        <div className="flex flex-wrap items-center gap-1">
          <button
            type="button"
            onClick={() => setWireframe((w) => !w)}
            aria-pressed={wireframe}
            title="Toggle wireframe topology"
            className={`h-6 px-2 rounded-md border font-mono text-[10px] inline-flex items-center gap-1 transition-colors cursor-pointer ${
              wireframe
                ? 'border-[rgba(var(--ui-accent-rgb),0.55)] bg-[rgba(var(--ui-accent-rgb),0.2)] text-white'
                : 'border-white/10 bg-white/[0.03] text-zinc-400 hover:text-white'
            }`}
          >
            <Triangle className="w-2.5 h-2.5" />
            <span>Wire</span>
          </button>
          <button
            type="button"
            onClick={() => setShowGrid((g) => !g)}
            aria-pressed={showGrid}
            title="Toggle 1m reference grid"
            className={`h-6 px-2 rounded-md border font-mono text-[10px] inline-flex items-center gap-1 transition-colors cursor-pointer ${
              showGrid
                ? 'border-[rgba(var(--ui-accent-rgb),0.55)] bg-[rgba(var(--ui-accent-rgb),0.2)] text-white'
                : 'border-white/10 bg-white/[0.03] text-zinc-400 hover:text-white'
            }`}
          >
            <Grid className="w-2.5 h-2.5" />
            <span>Grid</span>
          </button>
          <button
            type="button"
            onClick={() => setShowAxes((a) => !a)}
            aria-pressed={showAxes}
            title="Toggle XYZ origin axes"
            className={`h-6 px-2 rounded-md border font-mono text-[10px] inline-flex items-center gap-1 transition-colors cursor-pointer ${
              showAxes
                ? 'border-[rgba(var(--ui-accent-rgb),0.55)] bg-[rgba(var(--ui-accent-rgb),0.2)] text-white'
                : 'border-white/10 bg-white/[0.03] text-zinc-400 hover:text-white'
            }`}
          >
            <span>XYZ</span>
          </button>
          <button
            type="button"
            onClick={() => setAutoRotate((r) => !r)}
            aria-pressed={autoRotate}
            title="Toggle turntable auto-rotate"
            className={`h-6 px-2 rounded-md border font-mono text-[10px] inline-flex items-center gap-1 transition-colors cursor-pointer ${
              autoRotate
                ? 'border-[rgba(var(--ui-accent-rgb),0.55)] bg-[rgba(var(--ui-accent-rgb),0.2)] text-white'
                : 'border-white/10 bg-white/[0.03] text-zinc-400 hover:text-white'
            }`}
          >
            <RotateCw className="w-2.5 h-2.5" />
            <span>Spin</span>
          </button>
          <button
            type="button"
            onClick={cycleLighting}
            title={`Lighting preset: ${lighting} (click to cycle)`}
            className="h-6 px-2 rounded-md border border-white/10 bg-white/[0.03] hover:bg-white/[0.08] font-mono text-[10px] text-zinc-300 hover:text-white inline-flex items-center gap-1 transition-colors cursor-pointer capitalize"
          >
            <Sun className="w-2.5 h-2.5 text-amber-300/80" />
            <span>{lighting}</span>
          </button>
        </div>

        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => sceneApiRef.current?.setCameraPreset('hero')}
            title="Reset camera framing"
            className="h-6 px-1.5 rounded-md border border-white/10 bg-white/[0.03] hover:bg-white/[0.08] font-mono text-[10px] text-zinc-400 hover:text-white inline-flex items-center gap-1 transition-colors cursor-pointer"
          >
            <RefreshCw className="w-2.5 h-2.5" />
          </button>
          <button
            type="button"
            onClick={() => sceneApiRef.current?.captureSnapshot()}
            title="Save current 3D view as PNG"
            className="h-6 px-2 rounded-md border border-white/10 bg-white/[0.03] hover:bg-white/[0.08] font-mono text-[10px] text-zinc-300 hover:text-white inline-flex items-center gap-1 transition-colors cursor-pointer"
          >
            <Camera className="w-2.5 h-2.5" />
            <span>Snap</span>
          </button>
        </div>
      </div>

      {/* Animation Clip Bar (shown automatically when GLB/GLTF contains animations) */}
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
    </div>
  );
}
