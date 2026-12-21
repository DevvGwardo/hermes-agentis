import type * as THREE from 'three';

/** Maximum allowed bone-weight sum error before flagging a skinning defect (per 3D QA gate). */
export const MAX_WEIGHT_SUM_ERROR_THRESHOLD = 1.19e-7;

/** Maximum allowed loop-closure position delta (meters) or rotation delta (radians). */
export const LOOP_POS_EPSILON = 1e-4;
export const LOOP_ROT_EPSILON_RAD = 1e-3;

export interface Color0RiskInfo {
  meshName: string;
  meshUuid: string;
  arrayType: string;
  hasBaseColorTexture: boolean;
  isUint16: boolean;
  severity: 'warn' | 'fail';
  reason: string;
}

export interface SkinningQaSummary {
  skinnedMeshCount: number;
  unweightedVerts: number;
  over4Influences: number;
  maxWeightSumError: number;
  status: 'pass' | 'warn' | 'fail' | 'n/a';
}

export interface MissingUvInfo {
  meshName: string;
  meshUuid: string;
  hasTexture: boolean;
}

export interface MagentaTextureResult {
  label: string;
  magentaPixels: number;
  sampledPixels: number;
  ratio: number;
  flagged: boolean;
  skipped: boolean;
}

export interface ClipLoopClosureResult {
  clipName: string;
  duration: number;
  maxPositionError: number;
  maxRotationErrorRad: number;
  closed: boolean;
}

export interface GlbQaReport {
  color0Warnings: Color0RiskInfo[];
  skinning: SkinningQaSummary;
  missingUvs: MissingUvInfo[];
  magentaTextures: MagentaTextureResult[];
  colliderMeshNames: string[];
  colliderMeshUuids: string[];
  aoUv2CopiedCount: number;
  loopClosure: ClipLoopClosureResult[];
  unclosedClips: number;
  issueCount: number;
}

export interface RawTrackInput {
  name: string;
  type: 'quaternion' | 'vector' | 'other';
  values: ArrayLike<number>;
  valueSize: number;
}

export interface RawColorAttrInput {
  arrayType: string;
  isUint16: boolean;
  hasBaseColorTexture: boolean;
  meshName: string;
  meshUuid: string;
}

const COLLIDER_NAME_RE = /(?:^col_|collider)/i;

/**
 * Matches collider proxy meshes by naming convention (`COL_*` or `*collider*`, case-insensitive).
 */
export function isColliderMeshName(name: string): boolean {
  if (!name) return false;
  return COLLIDER_NAME_RE.test(name.trim());
}

/**
 * Evaluates a `color` (`COLOR_0`) vertex attribute for the dummy-Uint16 multiplication bug.
 */
export function inspectColor0Attribute(input: RawColorAttrInput): Color0RiskInfo | null {
  if (input.isUint16 && input.hasBaseColorTexture) {
    return {
      meshName: input.meshName,
      meshUuid: input.meshUuid,
      arrayType: input.arrayType,
      hasBaseColorTexture: true,
      isUint16: true,
      severity: 'fail',
      reason: 'Dummy Uint16 COLOR_0 on textured mesh multiplies/darkens baseColor PBR map.',
    };
  }
  if (input.isUint16) {
    return {
      meshName: input.meshName,
      meshUuid: input.meshUuid,
      arrayType: input.arrayType,
      hasBaseColorTexture: false,
      isUint16: true,
      severity: 'warn',
      reason: 'Uint16 COLOR_0 attribute detected; verify it is intentional vertex color.',
    };
  }
  if (input.hasBaseColorTexture) {
    return {
      meshName: input.meshName,
      meshUuid: input.meshUuid,
      arrayType: input.arrayType,
      hasBaseColorTexture: true,
      isUint16: false,
      severity: 'warn',
      reason: 'COLOR_0 present alongside baseColor map; confirm vertex colors are not corrupting albedo.',
    };
  }
  return null;
}

/**
 * Audits vertex skinning weights for unweighted vertices, >4 bone influences, and weight-sum drift.
 * Decoupled from Three.js objects so it runs directly in Node tests.
 */
export function inspectSkinWeightsArray(
  skinWeight: ArrayLike<number>,
  itemSize = 4
): { vertexCount: number; unweightedVerts: number; over4Influences: number; maxWeightSumError: number } {
  const safeSize = Math.max(1, Math.floor(itemSize));
  const vertexCount = Math.floor(skinWeight.length / safeSize);
  let unweightedVerts = 0;
  let over4Influences = 0;
  let maxWeightSumError = 0;

  for (let v = 0; v < vertexCount; v += 1) {
    const base = v * safeSize;
    let sum = 0;
    let nonZeroCount = 0;
    for (let k = 0; k < safeSize; k += 1) {
      const w = Number(skinWeight[base + k] ?? 0);
      if (!Number.isFinite(w)) continue;
      sum += w;
      if (w > 1e-6) nonZeroCount += 1;
    }
    if (sum <= 1e-6) {
      unweightedVerts += 1;
    } else {
      const err = Math.abs(sum - 1.0);
      if (err > maxWeightSumError) maxWeightSumError = err;
    }
    if (nonZeroCount > 4) {
      over4Influences += 1;
    }
  }

  return { vertexCount, unweightedVerts, over4Influences, maxWeightSumError };
}

/**
 * Computes shortest-arc angular error (radians) between two quaternions, handling q / -q sign flips.
 */
function quaternionAngleErrorRad(
  ax: number,
  ay: number,
  az: number,
  aw: number,
  bx: number,
  by: number,
  bz: number,
  bw: number
): number {
  const normA = Math.hypot(ax, ay, az, aw) || 1;
  const normB = Math.hypot(bx, by, bz, bw) || 1;
  const dot = Math.abs(
    (ax * bx + ay * by + az * bz + aw * bw) / (normA * normB)
  );
  const clamped = Math.max(0, Math.min(1, dot));
  return 2 * Math.acos(clamped);
}

/**
 * Verifies loop-closure error between the first and last keyframe of position/rotation tracks.
 */
export function inspectTrackLoopClosure(
  clipName: string,
  duration: number,
  tracks: ReadonlyArray<RawTrackInput>,
  posEpsilon = LOOP_POS_EPSILON,
  rotEpsilonRad = LOOP_ROT_EPSILON_RAD
): ClipLoopClosureResult {
  let maxPositionError = 0;
  let maxRotationErrorRad = 0;

  for (const track of tracks) {
    const size = track.valueSize;
    if (size <= 0) continue;
    const count = Math.floor(track.values.length / size);
    if (count < 2) continue;
    const lastOffset = (count - 1) * size;

    if (track.type === 'quaternion' && size === 4) {
      const err = quaternionAngleErrorRad(
        Number(track.values[0] ?? 0),
        Number(track.values[1] ?? 0),
        Number(track.values[2] ?? 0),
        Number(track.values[3] ?? 1),
        Number(track.values[lastOffset] ?? 0),
        Number(track.values[lastOffset + 1] ?? 0),
        Number(track.values[lastOffset + 2] ?? 0),
        Number(track.values[lastOffset + 3] ?? 1)
      );
      if (err > maxRotationErrorRad) maxRotationErrorRad = err;
    } else if (track.type === 'vector' && size === 3 && /\.position$/i.test(track.name)) {
      const dx = Number(track.values[lastOffset] ?? 0) - Number(track.values[0] ?? 0);
      const dy = Number(track.values[lastOffset + 1] ?? 0) - Number(track.values[1] ?? 0);
      const dz = Number(track.values[lastOffset + 2] ?? 0) - Number(track.values[2] ?? 0);
      const dist = Math.hypot(dx, dy, dz);
      if (dist > maxPositionError) maxPositionError = dist;
    }
  }

  return {
    clipName,
    duration,
    maxPositionError: Number(maxPositionError.toFixed(5)),
    maxRotationErrorRad: Number(maxRotationErrorRad.toFixed(5)),
    closed: maxPositionError <= posEpsilon && maxRotationErrorRad <= rotEpsilonRad,
  };
}

/**
 * Pure RGBA pixel-buffer scanner for missing-texture magenta (`#FF00FF`-like) pixels.
 */
export function scanRgbaForMagentaPixels(
  data: ArrayLike<number>,
  pixelCount: number,
  label = 'texture'
): MagentaTextureResult {
  const safeCount = Math.max(0, Math.min(pixelCount, Math.floor(data.length / 4)));
  if (safeCount === 0) {
    return { label, magentaPixels: 0, sampledPixels: 0, ratio: 0, flagged: false, skipped: true };
  }
  let magentaPixels = 0;
  for (let i = 0; i < safeCount; i += 1) {
    const o = i * 4;
    const r = Number(data[o] ?? 0);
    const g = Number(data[o + 1] ?? 0);
    const b = Number(data[o + 2] ?? 0);
    const a = Number(data[o + 3] ?? 255);
    if (a > 128 && r >= 200 && g <= 60 && b >= 200) {
      magentaPixels += 1;
    }
  }
  const ratio = magentaPixels / safeCount;
  return {
    label,
    magentaPixels,
    sampledPixels: safeCount,
    ratio: Number(ratio.toFixed(5)),
    flagged: magentaPixels >= Math.max(4, Math.floor(safeCount * 0.005)),
    skipped: false,
  };
}

/**
 * Browser-safe texture sampler that downsamples a texture image to <=64x64 and scans for magenta pixels.
 * Gracefully returns `{ skipped: true }` in headless/Node environments without Canvas 2D.
 */
export function scanTextureForMagenta(tex: THREE.Texture | null | undefined, label: string): MagentaTextureResult {
  if (!tex || typeof document === 'undefined') {
    return { label, magentaPixels: 0, sampledPixels: 0, ratio: 0, flagged: false, skipped: true };
  }
  const img = tex.image as (CanvasImageSource & { width?: number; height?: number }) | undefined;
  if (!img || typeof img.width !== 'number' || typeof img.height !== 'number' || img.width <= 0 || img.height <= 0) {
    return { label, magentaPixels: 0, sampledPixels: 0, ratio: 0, flagged: false, skipped: true };
  }
  try {
    const sampleSize = 64;
    const canvas = document.createElement('canvas');
    canvas.width = Math.min(sampleSize, img.width);
    canvas.height = Math.min(sampleSize, img.height);
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) {
      return { label, magentaPixels: 0, sampledPixels: 0, ratio: 0, flagged: false, skipped: true };
    }
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
    return scanRgbaForMagentaPixels(imgData.data, canvas.width * canvas.height, label);
  } catch {
    // Tainted cross-origin texture or unsupported image bitmap
    return { label, magentaPixels: 0, sampledPixels: 0, ratio: 0, flagged: false, skipped: true };
  }
}

/**
 * Runs the full Three.js/Blender QA inspection across a loaded Object3D and its AnimationClips.
 * When `copyAoUv2` is true, copies `uv` -> `uv2` on meshes carrying `aoMap` without `uv2` (r128 parity).
 */
export function inspectLoadedModelQa(
  root: THREE.Object3D,
  clips: ReadonlyArray<THREE.AnimationClip>,
  opts?: { copyAoUv2?: boolean }
): GlbQaReport {
  const copyAoUv2 = opts?.copyAoUv2 ?? true;
  const color0Warnings: Color0RiskInfo[] = [];
  const missingUvs: MissingUvInfo[] = [];
  const colliderMeshNames: string[] = [];
  const colliderMeshUuids: string[] = [];
  const magentaTextures: MagentaTextureResult[] = [];
  const seenTexUuids = new Set<string>();

  let aoUv2CopiedCount = 0;
  let skinnedMeshCount = 0;
  let unweightedVerts = 0;
  let over4Influences = 0;
  let maxWeightSumError = 0;

  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh || !mesh.geometry) return;
    const meshName = mesh.name || 'Unnamed Mesh';

    if (isColliderMeshName(meshName)) {
      colliderMeshNames.push(meshName);
      colliderMeshUuids.push(mesh.uuid);
    }

    const mats = Array.isArray(mesh.material) ? mesh.material : mesh.material ? [mesh.material] : [];
    const hasBaseColorTexture = mats.some((m) => Boolean((m as THREE.MeshStandardMaterial).map));
    const hasAoMap = mats.some((m) => Boolean((m as THREE.MeshStandardMaterial).aoMap));
    const hasAnyTexture = mats.some((m) => {
      const std = m as THREE.MeshStandardMaterial;
      return Boolean(std.map || std.normalMap || std.roughnessMap || std.metalnessMap || std.aoMap || std.emissiveMap);
    });

    // Three.js r128 Cycles aoMap compatibility: copy uv -> uv2
    const uvAttr = mesh.geometry.getAttribute('uv');
    if (copyAoUv2 && hasAoMap && uvAttr && !mesh.geometry.getAttribute('uv2')) {
      mesh.geometry.setAttribute('uv2', uvAttr.clone());
      aoUv2CopiedCount += 1;
    }

    // Missing UVMap check (skip pure collider proxies)
    if (!uvAttr && !isColliderMeshName(meshName)) {
      missingUvs.push({ meshName, meshUuid: mesh.uuid, hasTexture: hasAnyTexture });
    }

    // COLOR_0 dummy Uint16 check
    const colorAttr = mesh.geometry.getAttribute('color');
    if (colorAttr) {
      const arr = colorAttr.array as { constructor?: { name?: string } };
      const arrayType = arr?.constructor?.name || 'TypedArray';
      const isUint16 = colorAttr.array instanceof Uint16Array;
      const risk = inspectColor0Attribute({
        arrayType,
        isUint16,
        hasBaseColorTexture,
        meshName,
        meshUuid: mesh.uuid,
      });
      if (risk) color0Warnings.push(risk);
    }

    // Skinning weight audit
    const skinWeightAttr = mesh.geometry.getAttribute('skinWeight');
    if (skinWeightAttr) {
      skinnedMeshCount += 1;
      const res = inspectSkinWeightsArray(skinWeightAttr.array, skinWeightAttr.itemSize || 4);
      unweightedVerts += res.unweightedVerts;
      over4Influences += res.over4Influences;
      if (res.maxWeightSumError > maxWeightSumError) {
        maxWeightSumError = res.maxWeightSumError;
      }
    }

    // Scan baseColor textures once for missing-texture magenta pixels
    for (const m of mats) {
      const std = m as THREE.MeshStandardMaterial;
      if (std.map && !seenTexUuids.has(std.map.uuid)) {
        seenTexUuids.add(std.map.uuid);
        const label = std.name || meshName;
        const scan = scanTextureForMagenta(std.map, label);
        if (!scan.skipped) magentaTextures.push(scan);
      }
    }
  });

  const skinningStatus: SkinningQaSummary['status'] =
    skinnedMeshCount === 0
      ? 'n/a'
      : unweightedVerts > 0 || over4Influences > 0
      ? 'fail'
      : maxWeightSumError > MAX_WEIGHT_SUM_ERROR_THRESHOLD
      ? 'warn'
      : 'pass';

  const loopClosure: ClipLoopClosureResult[] = clips.map((clip) => {
    const rawTracks: RawTrackInput[] = clip.tracks.map((tr) => {
      const name = tr.name || '';
      const isQuat = /\.quaternion$/i.test(name);
      const isVec = /\.(?:position|scale)$/i.test(name);
      return {
        name,
        type: isQuat ? 'quaternion' : isVec ? 'vector' : 'other',
        values: tr.values,
        valueSize: tr.getValueSize(),
      };
    });
    return inspectTrackLoopClosure(clip.name || 'Clip', clip.duration || 0, rawTracks);
  });

  const unclosedClips = loopClosure.filter((c) => !c.closed).length;
  const flaggedMagenta = magentaTextures.filter((t) => t.flagged).length;

  const issueCount =
    color0Warnings.length +
    missingUvs.length +
    flaggedMagenta +
    unclosedClips +
    (skinningStatus === 'fail' || skinningStatus === 'warn' ? 1 : 0);

  return {
    color0Warnings,
    skinning: {
      skinnedMeshCount,
      unweightedVerts,
      over4Influences,
      maxWeightSumError: Number(maxWeightSumError.toExponential(2)),
      status: skinningStatus,
    },
    missingUvs,
    magentaTextures,
    colliderMeshNames,
    colliderMeshUuids,
    aoUv2CopiedCount,
    loopClosure,
    unclosedClips,
    issueCount,
  };
}

/**
 * Formats a concise QA critique prompt to accompany the 6-view turnaround contact sheet in chat.
 */
export function buildVisualQaPrompt(
  filename: string,
  rawSource: string,
  report: GlbQaReport,
  summaryLine?: string
): string {
  const target = rawSource || filename;
  const findings: string[] = [];

  for (const w of report.color0Warnings) {
    findings.push(`- [${w.severity.toUpperCase()}] COLOR_0 on \`${w.meshName}\` (${w.arrayType}): ${w.reason}`);
  }
  if (report.skinning.status === 'fail' || report.skinning.status === 'warn') {
    findings.push(
      `- [${report.skinning.status.toUpperCase()}] Skinning: ${report.skinning.unweightedVerts} unweighted verts, ${report.skinning.over4Influences} verts >4 influences, max weight-sum error ${report.skinning.maxWeightSumError.toExponential(2)} (threshold <= ${MAX_WEIGHT_SUM_ERROR_THRESHOLD.toExponential(2)})`
    );
  }
  if (report.missingUvs.length > 0) {
    findings.push(
      `- [WARN] Missing UVMap on ${report.missingUvs.length} mesh(es): ${report.missingUvs.slice(0, 4).map((m) => m.meshName).join(', ')}`
    );
  }
  const flaggedMagenta = report.magentaTextures.filter((t) => t.flagged);
  if (flaggedMagenta.length > 0) {
    findings.push(
      `- [FAIL] Magenta missing-texture pixels detected on: ${flaggedMagenta.map((t) => `${t.label} (${(t.ratio * 100).toFixed(1)}%)`).join(', ')}`
    );
  }
  if (report.unclosedClips > 0) {
    const names = report.loopClosure
      .filter((c) => !c.closed)
      .map((c) => `${c.clipName} (pos Δ${c.maxPositionError}m, rot Δ${c.maxRotationErrorRad}rad)`)
      .join(', ');
    findings.push(`- [WARN] Unclosed animation loop(s): ${names}`);
  }

  const header = `Run a visual QA critique on the attached 6-view turnaround contact sheet for \`${target}\`${summaryLine ? ` (${summaryLine})` : ''}.`;
  const qaSection =
    findings.length > 0
      ? `\n\nAutomated GLB QA findings (${findings.length}):\n${findings.join('\n')}`
      : `\n\nAutomated GLB QA: All checks passed (0 COLOR_0 issues, clean UVs/skinning/loops, ${report.colliderMeshNames.length} COL_* collider(s)).`;
  return `${header}${qaSection}\n\nInspect silhouette, proportions, surface normals/winding (FrontSide culling), seams, grounding, and material roughness/albedo contrast across all 6 angles. Return concrete fixes if anything fails.`;
}
