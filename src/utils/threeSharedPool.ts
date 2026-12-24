import * as THREE from 'three';
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js';
import { KTX2Loader } from 'three/examples/jsm/loaders/KTX2Loader.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';

/**
 * Shared Three.js decoder & environment pool for GameModelViewer instances.
 *
 * Reuses DRACOLoader (WASM worker pool), KTX2Loader (Basis transcoder), and
 * RoomEnvironment scene across viewer mounts and model swaps instead of
 * recreating workers on every swap, while still providing deterministic
 * disposal of per-renderer GPU targets and scene objects.
 */

let sharedDracoLoader: DRACOLoader | null = null;
let sharedKtx2Loader: KTX2Loader | null = null;
let sharedRoomEnv: RoomEnvironment | null = null;
let ktx2SupportDetected = false;

export function getSharedDracoLoader(): DRACOLoader {
  if (!sharedDracoLoader) {
    sharedDracoLoader = new DRACOLoader();
    sharedDracoLoader.setDecoderPath('/api/hermes/draco/');
    sharedDracoLoader.setWorkerLimit(2);
  }
  return sharedDracoLoader;
}

export function getSharedKtx2Loader(renderer: THREE.WebGLRenderer): KTX2Loader {
  if (!sharedKtx2Loader) {
    sharedKtx2Loader = new KTX2Loader();
    sharedKtx2Loader.setTranscoderPath('/api/hermes/basis/');
    sharedKtx2Loader.setWorkerLimit(2);
  }
  if (!ktx2SupportDetected) {
    sharedKtx2Loader.detectSupport(renderer);
    ktx2SupportDetected = true;
  }
  return sharedKtx2Loader;
}

export function getSharedRoomEnvironment(): RoomEnvironment {
  if (!sharedRoomEnv) {
    sharedRoomEnv = new RoomEnvironment();
  }
  return sharedRoomEnv;
}

/**
 * Fully disposes all pooled loaders/environments (useful in tests or app teardown).
 */
export function disposeSharedThreePool(): void {
  if (sharedDracoLoader) {
    sharedDracoLoader.dispose();
    sharedDracoLoader = null;
  }
  if (sharedKtx2Loader) {
    sharedKtx2Loader.dispose();
    sharedKtx2Loader = null;
    ktx2SupportDetected = false;
  }
  if (sharedRoomEnv) {
    sharedRoomEnv.dispose();
    sharedRoomEnv = null;
  }
}

/**
 * Deterministically disposes every geometry, material, and material texture
 * under `root` without double-disposing shared materials/textures.
 */
export function disposeObject3DDeterministic(root: THREE.Object3D): {
  geometriesDisposed: number;
  materialsDisposed: number;
  texturesDisposed: number;
} {
  const seenGeos = new Set<THREE.BufferGeometry>();
  const seenMats = new Set<THREE.Material>();
  const seenTex = new Set<THREE.Texture>();

  root.traverse((obj) => {
    const renderable = obj as THREE.Mesh | THREE.Line | THREE.Points;
    if (renderable.geometry && !seenGeos.has(renderable.geometry)) {
      seenGeos.add(renderable.geometry);
      renderable.geometry.dispose();
    }
    const rawMat = renderable.material;
    if (!rawMat) return;
    const mats = Array.isArray(rawMat) ? rawMat : [rawMat];
    for (const m of mats) {
      if (!m || seenMats.has(m)) continue;
      seenMats.add(m);
      const rec = m as unknown as Record<string, unknown>;
      for (const val of Object.values(rec)) {
        if (val instanceof THREE.Texture && !seenTex.has(val)) {
          seenTex.add(val);
          val.dispose();
        }
      }
      m.dispose();
    }
  });

  return {
    geometriesDisposed: seenGeos.size,
    materialsDisposed: seenMats.size,
    texturesDisposed: seenTex.size,
  };
}

/**
 * Safely disposes a Three.js helper's geometry and material(s) (GridHelper,
 * AxesHelper, BoxHelper, SkeletonHelper).
 */
export function disposeHelperObject(helper: THREE.Object3D | null | undefined): void {
  if (!helper) return;
  const h = helper as unknown as {
    geometry?: THREE.BufferGeometry;
    material?: THREE.Material | THREE.Material[];
    dispose?: () => void;
  };
  if (typeof h.dispose === 'function') {
    h.dispose();
    return;
  }
  if (h.geometry) h.geometry.dispose();
  if (h.material) {
    const mats = Array.isArray(h.material) ? h.material : [h.material];
    for (const m of mats) m.dispose();
  }
}

/**
 * Checks for actionable WebGL errors without throwing in headless/mocked contexts.
 */
export function checkWebGlError(renderer: THREE.WebGLRenderer): string | null {
  try {
    const gl = renderer.getContext();
    if (!gl || typeof gl.getError !== 'function') return null;
    const err = gl.getError();
    if (err === 0 || err === gl.NO_ERROR) return null;
    switch (err) {
      case gl.OUT_OF_MEMORY:
        return 'WebGL OUT_OF_MEMORY — try closing extra 3D viewports or disabling Bloom.';
      case gl.CONTEXT_LOST_WEBGL:
        return 'WebGL context lost — waiting for GPU recovery.';
      case gl.INVALID_FRAMEBUFFER_OPERATION:
        return 'WebGL framebuffer incomplete — try toggling Bloom off and back on.';
      default:
        return `WebGL error (0x${err.toString(16)})`;
    }
  } catch {
    return null;
  }
}

/**
 * Classifies a 3D model load error into an actionable user message + fix hint.
 */
export function classifyModelLoadError(
  rawError: unknown,
  filename: string
): { summary: string; hint: string } {
  const raw =
    rawError instanceof Error && rawError.message
      ? rawError.message
      : typeof rawError === 'string'
        ? rawError
        : `Failed to load ${filename}`;
  const lower = raw.toLowerCase();

  if (lower.includes('draco')) {
    return {
      summary: `Draco decoder failed for ${filename}`,
      hint: 'Verify /api/hermes/draco/ is reachable or re-export without Draco mesh compression.',
    };
  }
  if (lower.includes('ktx2') || lower.includes('basis')) {
    return {
      summary: `KTX2 / Basis texture transcoder failed for ${filename}`,
      hint: 'Verify /api/hermes/basis/ transcoder is available or export textures as PNG/WebP.',
    };
  }
  if (lower.includes('404') || lower.includes('not found') || lower.includes('failed to fetch')) {
    return {
      summary: `Asset file or sibling texture not found (${filename})`,
      hint: 'Check that the local path exists and sibling .bin / texture files sit in the same folder.',
    };
  }
  if (lower.includes('json') || lower.includes('unexpected token') || lower.includes('magic') || lower.includes('buffer')) {
    return {
      summary: `Corrupt or incomplete 3D file (${filename})`,
      hint: 'The file may still be writing to disk or have an invalid GLB header. Click Reload to retry.',
    };
  }
  if (lower.includes('unsupported') || lower.includes('extension')) {
    return {
      summary: `Unsupported glTF extension or compression in ${filename}`,
      hint: 'Re-export from Blender with standard PBR + Draco/Meshopt/KTX2 extensions.',
    };
  }
  return {
    summary: raw,
    hint: 'Click Reload to retry, or inspect the file path in the Files tab.',
  };
}
