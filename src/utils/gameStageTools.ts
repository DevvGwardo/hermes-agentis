import type { ThreadAssetItem } from './threadAssets';
import { MAX_WEIGHT_SUM_ERROR_THRESHOLD, type GlbQaReport } from './glbQaInspector';

export interface SpriteFrameRect {
  x: number;
  y: number;
  width: number;
  height: number;
  col: number;
  row: number;
  clampedIndex: number;
  totalFrames: number;
}

/**
 * Computes the pixel source rectangle for a given frame index in a uniform
 * `cols × rows` sprite sheet, safely wrapping out-of-bounds indices.
 */
export function computeSpriteFrameRect(opts: {
  sheetWidth: number;
  sheetHeight: number;
  cols: number;
  rows: number;
  frameIndex: number;
}): SpriteFrameRect {
  const cols = Math.max(1, Math.min(64, Math.floor(opts.cols) || 1));
  const rows = Math.max(1, Math.min(64, Math.floor(opts.rows) || 1));
  const totalFrames = cols * rows;
  const rawIdx = Math.floor(opts.frameIndex) || 0;
  const clampedIndex = ((rawIdx % totalFrames) + totalFrames) % totalFrames;
  const col = clampedIndex % cols;
  const row = Math.floor(clampedIndex / cols);
  const frameW = opts.sheetWidth > 0 ? opts.sheetWidth / cols : 0;
  const frameH = opts.sheetHeight > 0 ? opts.sheetHeight / rows : 0;
  return {
    x: col * frameW,
    y: row * frameH,
    width: frameW,
    height: frameH,
    col,
    row,
    clampedIndex,
    totalFrames,
  };
}

/**
 * Heuristic initial `cols × rows` guess for common horizontal strips and square sprite sheets.
 */
export function guessSpriteGrid(width: number, height: number): { cols: number; rows: number } {
  if (width <= 0 || height <= 0) return { cols: 4, rows: 1 };
  const ratio = width / height;
  if (ratio >= 1.8) {
    const rounded = Math.round(ratio);
    if (rounded >= 2 && rounded <= 16 && Math.abs(ratio - rounded) < 0.2) {
      return { cols: rounded, rows: 1 };
    }
    return { cols: 4, rows: 1 };
  }
  if (ratio <= 0.55) {
    const rounded = Math.round(height / width);
    if (rounded >= 2 && rounded <= 16 && Math.abs(height / width - rounded) < 0.2) {
      return { cols: 1, rows: rounded };
    }
    return { cols: 1, rows: 4 };
  }
  return { cols: 4, rows: 4 };
}

/**
 * Clamps a split-wipe divider ratio to [0.02, 0.98] so both sides stay grabbable.
 */
export function clampSplitRatio(ratio: number): number {
  if (!Number.isFinite(ratio)) return 0.5;
  return Math.max(0.02, Math.min(0.98, ratio));
}

/**
 * Picks the best default "Before" partner for Before/After comparison among
 * assets of the same kind (`image` or `3d`): prefers the immediately preceding
 * item of the same kind, or the next one if `activeItem` is first.
 */
export function pickDefaultComparePartner(
  items: ReadonlyArray<ThreadAssetItem>,
  activeItem: ThreadAssetItem | null
): ThreadAssetItem | null {
  if (!activeItem) return null;
  const sameKind = items.filter((it) => it.kind === activeItem.kind);
  if (sameKind.length < 2) return null;
  const idx = sameKind.findIndex((it) => it.key === activeItem.key);
  if (idx === -1) return sameKind[0] ?? null;
  if (idx > 0) return sameKind[idx - 1];
  return sameKind[1] ?? null;
}

export interface WaveformSummary {
  peaks: number[];
  rms: number[];
  peakLinear: number;
  peakDbfs: number;
  clipping: boolean;
}

/**
 * Downsamples raw PCM samples into `bucketCount` peak and RMS bars in `[0, 1]`,
 * plus overall peak dBFS and clipping detection for SFX inspection.
 */
export function computeWaveformPeaks(
  samples: ArrayLike<number>,
  bucketCount: number
): WaveformSummary {
  const count = Math.max(8, Math.min(512, Math.floor(bucketCount) || 96));
  const len = samples.length;
  if (len === 0) {
    return {
      peaks: new Array<number>(count).fill(0),
      rms: new Array<number>(count).fill(0),
      peakLinear: 0,
      peakDbfs: -96,
      clipping: false,
    };
  }

  const peaks: number[] = new Array<number>(count);
  const rms: number[] = new Array<number>(count);
  let globalPeak = 0;

  for (let b = 0; b < count; b += 1) {
    const start = Math.floor((b * len) / count);
    const end = Math.max(start + 1, Math.floor(((b + 1) * len) / count));
    let bucketPeak = 0;
    let sumSq = 0;
    let n = 0;
    for (let i = start; i < end && i < len; i += 1) {
      const v = Math.abs(samples[i] || 0);
      if (v > bucketPeak) bucketPeak = v;
      sumSq += v * v;
      n += 1;
    }
    if (bucketPeak > globalPeak) globalPeak = bucketPeak;
    peaks[b] = Math.min(1, bucketPeak);
    rms[b] = Math.min(1, n > 0 ? Math.sqrt(sumSq / n) : 0);
  }

  const peakDbfs =
    globalPeak <= 0.000015 ? -96 : Math.max(-96, Math.min(0, 20 * Math.log10(globalPeak)));

  return {
    peaks,
    rms,
    peakLinear: Math.min(1, globalPeak),
    peakDbfs,
    clipping: globalPeak >= 0.99,
  };
}

/**
 * Formats an audio timestamp in seconds as `MM:SS.cc` for game SFX inspection.
 */
export function formatAudioTimestamp(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '00:00.00';
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  const cs = Math.floor((seconds - Math.floor(seconds)) * 100);
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${String(cs).padStart(2, '0')}`;
}

export type ModelBudgetProfile = 'mobile' | 'pc' | 'hero';
export type AuditStatus = 'pass' | 'warn' | 'fail';

export interface TextureDimInfo {
  label: string;
  width: number;
  height: number;
}

export interface ModelAuditCheck {
  id: string;
  label: string;
  value: string;
  status: AuditStatus;
  detail: string;
}

export interface ModelBudgetAudit {
  profile: ModelBudgetProfile;
  grade: 'A' | 'B' | 'C' | 'D';
  failCount: number;
  warnCount: number;
  checks: ModelAuditCheck[];
}

const BUDGET_LIMITS: Record<
  ModelBudgetProfile,
  { maxTris: number; maxMeshes: number; maxMaterials: number; maxTexPx: number }
> = {
  mobile: { maxTris: 15_000, maxMeshes: 6, maxMaterials: 4, maxTexPx: 1024 },
  pc: { maxTris: 65_000, maxMeshes: 16, maxMaterials: 10, maxTexPx: 2048 },
  hero: { maxTris: 180_000, maxMeshes: 32, maxMaterials: 16, maxTexPx: 4096 },
};

function isPowerOfTwo(n: number): boolean {
  return n > 0 && (n & (n - 1)) === 0;
}

/**
 * Evaluates a loaded 3D model against real-time game-engine budgets (triangles,
 * draw calls, materials, real-world scale sanity, and texture resolution/NPOT).
 */
export function auditModelBudget(opts: {
  profile: ModelBudgetProfile;
  triangles: number;
  meshes: number;
  materials: number;
  width: number;
  height: number;
  depth: number;
  textures?: ReadonlyArray<TextureDimInfo>;
  qaReport?: GlbQaReport | null;
}): ModelBudgetAudit {
  const limits = BUDGET_LIMITS[opts.profile];
  const checks: ModelAuditCheck[] = [];

  // 1. Triangle budget
  const triStatus: AuditStatus =
    opts.triangles > limits.maxTris
      ? 'fail'
      : opts.triangles > limits.maxTris * 0.8
      ? 'warn'
      : 'pass';
  checks.push({
    id: 'triangles',
    label: 'Triangles',
    value: `${opts.triangles.toLocaleString()} / ${limits.maxTris.toLocaleString()}`,
    status: triStatus,
    detail:
      triStatus === 'fail'
        ? `Exceeds ${opts.profile.toUpperCase()} poly budget; decimate or bake LODs.`
        : triStatus === 'warn'
        ? `Approaching ${opts.profile.toUpperCase()} poly budget.`
        : 'Within target triangle budget.',
  });

  // 2. Draw calls (meshes)
  const meshStatus: AuditStatus =
    opts.meshes > limits.maxMeshes
      ? 'fail'
      : opts.meshes > Math.ceil(limits.maxMeshes * 0.75)
      ? 'warn'
      : 'pass';
  checks.push({
    id: 'meshes',
    label: 'Draw Calls',
    value: `${opts.meshes} / ${limits.maxMeshes}`,
    status: meshStatus,
    detail:
      meshStatus === 'fail'
        ? 'High mesh count; merge static sub-meshes to reduce draw calls.'
        : meshStatus === 'warn'
        ? 'Moderate mesh count; consider joining static parts.'
        : 'Clean draw-call count.',
  });

  // 3. Materials
  const matStatus: AuditStatus =
    opts.materials > limits.maxMaterials
      ? 'fail'
      : opts.materials > Math.ceil(limits.maxMaterials * 0.75)
      ? 'warn'
      : 'pass';
  checks.push({
    id: 'materials',
    label: 'Materials',
    value: `${opts.materials} / ${limits.maxMaterials}`,
    status: matStatus,
    detail:
      matStatus === 'fail'
        ? 'Too many unique materials; pack into a texture atlas.'
        : matStatus === 'warn'
        ? 'Consider consolidating shared materials.'
        : 'Material count is lean.',
  });

  // 4. Real-world scale sanity (catches cm/mm export errors)
  const maxDim = Math.max(opts.width, opts.height, opts.depth);
  const scaleStatus: AuditStatus =
    maxDim > 0 && (maxDim < 0.05 || maxDim > 80) ? 'warn' : 'pass';
  checks.push({
    id: 'scale',
    label: 'Scale',
    value: `${maxDim.toFixed(2)}m max`,
    status: scaleStatus,
    detail:
      maxDim > 80
        ? 'Unusually large (>80m); verify unit scale (cm vs m export).'
        : maxDim > 0 && maxDim < 0.05
        ? 'Unusually tiny (<5cm); verify unit scale.'
        : 'Plausible real-world meter scale.',
  });

  // 5. Texture dimensions & Power-of-Two check
  const textures = opts.textures ?? [];
  if (textures.length > 0) {
    const oversized = textures.filter(
      (t) => Math.max(t.width, t.height) > limits.maxTexPx
    );
    const npot = textures.filter(
      (t) => !isPowerOfTwo(t.width) || !isPowerOfTwo(t.height)
    );
    const texStatus: AuditStatus =
      oversized.length > 0 ? 'fail' : npot.length > 0 ? 'warn' : 'pass';
    checks.push({
      id: 'textures',
      label: 'Textures',
      value: `${textures.length} maps`,
      status: texStatus,
      detail:
        oversized.length > 0
          ? `${oversized.length} map(s) exceed ${limits.maxTexPx}px max (${oversized[0].width}×${oversized[0].height}).`
          : npot.length > 0
          ? `${npot.length} non-power-of-two map(s) (${npot[0].width}×${npot[0].height}); may disable mipmaps.`
          : `All maps power-of-two and <= ${limits.maxTexPx}px.`,
    });
  }

  // 6. Optional GLB QA invariants (from glbQaInspector)
  const qa = opts.qaReport;
  if (qa) {
    if (qa.color0Warnings.length > 0) {
      const hasFail = qa.color0Warnings.some((w) => w.severity === 'fail');
      checks.push({
        id: 'color0',
        label: 'COLOR_0',
        value: `${qa.color0Warnings.length} mesh(es)`,
        status: hasFail ? 'fail' : 'warn',
        detail: qa.color0Warnings[0].reason,
      });
    }
    if (qa.skinning.skinnedMeshCount > 0) {
      const sk = qa.skinning;
      checks.push({
        id: 'skinning',
        label: 'Skinning',
        value:
          sk.status === 'pass'
            ? `clean (<= ${MAX_WEIGHT_SUM_ERROR_THRESHOLD.toExponential(1)})`
            : `${sk.unweightedVerts} unweighted · ${sk.over4Influences} >4`,
        status: sk.status === 'fail' ? 'fail' : sk.status === 'warn' ? 'warn' : 'pass',
        detail:
          sk.status === 'fail'
            ? 'Run vertex_group_limit_total(limit=4) and normalize weights in Blender.'
            : sk.status === 'warn'
            ? `Max weight-sum error ${sk.maxWeightSumError.toExponential(2)} exceeds ${MAX_WEIGHT_SUM_ERROR_THRESHOLD.toExponential(2)}.`
            : 'All skinned vertices normalized within 4 bone influences.',
      });
    }
    if (qa.missingUvs.length > 0) {
      checks.push({
        id: 'uvs',
        label: 'UVMap',
        value: `${qa.missingUvs.length} missing`,
        status: 'warn',
        detail: `Missing UVMap on ${qa.missingUvs.slice(0, 3).map((m) => m.meshName).join(', ')}.`,
      });
    }
    const flaggedPink = qa.magentaTextures.filter((t) => t.flagged);
    if (flaggedPink.length > 0) {
      checks.push({
        id: 'magenta',
        label: 'Textures (Pink)',
        value: `${flaggedPink.length} flagged`,
        status: 'fail',
        detail: `Missing-texture magenta pixels detected on ${flaggedPink.map((t) => t.label).join(', ')}.`,
      });
    }
    if (qa.unclosedClips > 0) {
      checks.push({
        id: 'loop-closure',
        label: 'Loop Closure',
        value: `${qa.unclosedClips} unclosed`,
        status: 'warn',
        detail: 'First and last keyframes differ on one or more position/rotation tracks.',
      });
    }
  }

  const failCount = checks.filter((c) => c.status === 'fail').length;
  const warnCount = checks.filter((c) => c.status === 'warn').length;
  const grade: 'A' | 'B' | 'C' | 'D' =
    failCount >= 2 ? 'D' : failCount === 1 ? 'C' : warnCount >= 1 ? 'B' : 'A';

  return { profile: opts.profile, grade, failCount, warnCount, checks };
}

/**
 * Builds a concise optimization prompt for Hermes from failing/warning audit checks.
 */
export function buildOptimizationPrompt(
  filename: string,
  rawSource: string,
  audit: ModelBudgetAudit,
  qaReport?: GlbQaReport | null
): string {
  const issues = audit.checks.filter((c) => c.status !== 'pass');
  const target = rawSource || filename;
  if (issues.length === 0) {
    return `Inspect \`${target}\` and suggest any further optimization for ${audit.profile.toUpperCase()} targets.`;
  }
  const bullets = issues
    .map((i) => `- ${i.label} (${i.value}): ${i.detail}`)
    .join('\n');
  const extras: string[] = [];
  if (qaReport && qaReport.aoUv2CopiedCount > 0) {
    extras.push(`Note: Auto-copied uv -> uv2 on ${qaReport.aoUv2CopiedCount} mesh(es) for r128 aoMap parity.`);
  }
  if (qaReport && qaReport.colliderMeshNames.length > 0) {
    extras.push(`Note: ${qaReport.colliderMeshNames.length} collider mesh(es) detected (${qaReport.colliderMeshNames.slice(0, 4).join(', ')}).`);
  }
  const extraBlock = extras.length > 0 ? `\n\n${extras.join('\n')}` : '';
  return `Optimize 3D asset \`${target}\` for ${audit.profile.toUpperCase()} target (current grade ${audit.grade}):\n${bullets}${extraBlock}`;
}

export type TurnaroundCameraPreset = 'hero' | 'front' | 'back' | 'left' | 'right' | 'top';

export interface TurnaroundViewSpec {
  preset: TurnaroundCameraPreset;
  label: string;
}

export const TURNAROUND_VIEWS: ReadonlyArray<TurnaroundViewSpec> = [
  { preset: 'hero', label: '3/4 HERO' },
  { preset: 'front', label: 'FRONT' },
  { preset: 'back', label: 'BACK' },
  { preset: 'left', label: 'LEFT' },
  { preset: 'right', label: 'RIGHT' },
  { preset: 'top', label: 'TOP' },
];

export interface ContactSheetCellRect {
  x: number;
  y: number;
  width: number;
  height: number;
  col: number;
  row: number;
}

export interface ContactSheetLayout {
  totalWidth: number;
  totalHeight: number;
  headerHeight: number;
  gap: number;
  cells: ContactSheetCellRect[];
}

/**
 * Computes deterministic pixel rectangles for a labeled multi-angle turnaround contact sheet.
 */
export function computeContactSheetLayout(opts: {
  cellWidth: number;
  cellHeight: number;
  cols?: number;
  rows?: number;
  headerHeight?: number;
  gap?: number;
}): ContactSheetLayout {
  const cellWidth = Math.max(64, Math.floor(opts.cellWidth) || 480);
  const cellHeight = Math.max(64, Math.floor(opts.cellHeight) || 320);
  const cols = Math.max(1, Math.min(6, Math.floor(opts.cols ?? 3) || 3));
  const rows = Math.max(1, Math.min(6, Math.floor(opts.rows ?? 2) || 2));
  const headerHeight = Math.max(0, Math.floor(opts.headerHeight ?? 42));
  const gap = Math.max(0, Math.floor(opts.gap ?? 8));

  const totalWidth = gap + cols * (cellWidth + gap);
  const totalHeight = headerHeight + gap + rows * (cellHeight + gap);
  const cells: ContactSheetCellRect[] = [];

  for (let r = 0; r < rows; r += 1) {
    for (let c = 0; c < cols; c += 1) {
      cells.push({
        x: gap + c * (cellWidth + gap),
        y: headerHeight + gap + r * (cellHeight + gap),
        width: cellWidth,
        height: cellHeight,
        col: c,
        row: r,
      });
    }
  }

  return { totalWidth, totalHeight, headerHeight, gap, cells };
}

export type TextureChannelMode = 'rgb' | 'r' | 'g' | 'b' | 'a';

/**
 * SVG feColorMatrix values for grayscale isolation of individual R/G/B/A texture channels
 * (ideal for inspecting packed ORM/ARM PBR maps and sprite alpha masks without CORS taint).
 */
export const TEXTURE_CHANNEL_MATRIX: Record<Exclude<TextureChannelMode, 'rgb'>, string> = {
  r: '1 0 0 0 0  1 0 0 0 0  1 0 0 0 0  0 0 0 1 0',
  g: '0 1 0 0 0  0 1 0 0 0  0 1 0 0 0  0 0 0 1 0',
  b: '0 0 1 0 0  0 0 1 0 0  0 0 1 0 0  0 0 0 1 0',
  a: '0 0 0 1 0  0 0 0 1 0  0 0 0 1 0  0 0 0 0 1',
};

const TEXTURE_CHANNEL_ORDER: ReadonlyArray<TextureChannelMode> = ['rgb', 'r', 'g', 'b', 'a'];

export function nextTextureChannel(current: TextureChannelMode): TextureChannelMode {
  const idx = TEXTURE_CHANNEL_ORDER.indexOf(current);
  return TEXTURE_CHANNEL_ORDER[(idx + 1) % TEXTURE_CHANNEL_ORDER.length] ?? 'rgb';
}

export function formatTextureChannelLabel(mode: TextureChannelMode): string {
  switch (mode) {
    case 'r':
      return 'R';
    case 'g':
      return 'G';
    case 'b':
      return 'B';
    case 'a':
      return 'A';
    default:
      return 'RGB';
  }
}

export interface MeasureDelta {
  distance: number;
  dx: number;
  dy: number;
  dz: number;
  label: string;
}

/**
 * Computes exact Euclidean distance and axis deltas between two 3D points (in meters).
 */
export function computeMeasure3D(
  a: { x: number; y: number; z: number },
  b: { x: number; y: number; z: number }
): MeasureDelta {
  const dx = Math.abs(b.x - a.x);
  const dy = Math.abs(b.y - a.y);
  const dz = Math.abs(b.z - a.z);
  const distance = Math.sqrt(dx * dx + dy * dy + dz * dz);
  const label =
    distance < 1
      ? `${(distance * 100).toFixed(1)} cm`
      : `${distance.toFixed(2)} m`;
  return { distance, dx, dy, dz, label };
}

export function clampExposure(value: number): number {
  if (!Number.isFinite(value)) return 1.1;
  return Math.max(0.3, Math.min(2.5, Math.round(value * 20) / 20));
}

export interface SampledPixelInfo {
  x: number;
  y: number;
  r: number;
  g: number;
  b: number;
  a: number;
  hex: string;
  alphaPct: number;
}

/**
 * Formats an RGBA byte tuple (0..255) into a #RRGGBB hex string and alpha percentage.
 */
export function formatSampledPixel(
  x: number,
  y: number,
  r: number,
  g: number,
  b: number,
  a: number
): SampledPixelInfo {
  const clampByte = (n: number) => Math.max(0, Math.min(255, Math.round(Number.isFinite(n) ? n : 0)));
  const cr = clampByte(r);
  const cg = clampByte(g);
  const cb = clampByte(b);
  const ca = clampByte(a);
  const toHex = (n: number) => n.toString(16).padStart(2, '0').toUpperCase();
  return {
    x: Math.max(0, Math.floor(x)),
    y: Math.max(0, Math.floor(y)),
    r: cr,
    g: cg,
    b: cb,
    a: ca,
    hex: `#${toHex(cr)}${toHex(cg)}${toHex(cb)}`,
    alphaPct: Math.round((ca / 255) * 100),
  };
}

/**
 * Steps a video timestamp by `deltaFrames` at `fps` (default 30), clamped to `[0, duration]`.
 */
export function stepVideoFrameTime(
  currentSec: number,
  deltaFrames: number,
  durationSec: number,
  fps = 30
): number {
  const safeFps = fps > 0 ? fps : 30;
  const cur = Number.isFinite(currentSec) ? currentSec : 0;
  const next = cur + deltaFrames / safeFps;
  const max = Number.isFinite(durationSec) && durationSec > 0 ? durationSec : Number.POSITIVE_INFINITY;
  return Math.max(0, Math.min(max, Number(next.toFixed(4))));
}

/**
 * Converts a semitone offset (-12..+12) to a playbackRate multiplier (`2^(st/12)`).
 */
export function semitonesToRate(semitones: number): number {
  if (!Number.isFinite(semitones)) return 1;
  const clamped = Math.max(-12, Math.min(12, semitones));
  return Number(Math.pow(2, clamped / 12).toFixed(4));
}

/**
 * Clamps a 0-indexed sprite frame range `[start, end]` within `[0, totalFrames - 1]`.
 */
export function clampSpriteRange(
  start: number,
  end: number,
  totalFrames: number
): { start: number; end: number } {
  const maxIdx = Math.max(0, Math.floor(totalFrames) - 1);
  const s = Math.max(0, Math.min(maxIdx, Math.floor(Number.isFinite(start) ? start : 0)));
  const e = Math.max(s, Math.min(maxIdx, Math.floor(Number.isFinite(end) ? end : maxIdx)));
  return { start: s, end: e };
}

/**
 * Builds a concise composer prompt asking Hermes to fix a failing GLSL fragment shader.
 */
export function buildShaderFixPrompt(errorText: string, glslSource: string): string {
  const err = errorText.trim() || 'WebGL fragment shader failed to compile';
  const snippet = glslSource.trim();
  return [
    `Fix this WebGL GLSL fragment shader compile error and return the corrected \`\`\`glsl block:`,
    ``,
    `Error: ${err}`,
    ``,
    '```glsl',
    snippet,
    '```',
  ].join('\n');
}

export interface UvBoundsSummary {
  vertexCount: number;
  outOfBoundsCount: number;
  minU: number;
  maxU: number;
  minV: number;
  maxV: number;
  hasUdimOrTiling: boolean;
}

/**
 * Analyzes flattened `[u0, v0, u1, v1, ...]` UV coordinates for [0, 1] bounds & UDIM/tiling bleed.
 */
export function analyzeUvBounds(uvs: ArrayLike<number>): UvBoundsSummary {
  const vertexCount = Math.floor(uvs.length / 2);
  if (vertexCount === 0) {
    return {
      vertexCount: 0,
      outOfBoundsCount: 0,
      minU: 0,
      maxU: 0,
      minV: 0,
      maxV: 0,
      hasUdimOrTiling: false,
    };
  }
  let minU = Number.POSITIVE_INFINITY;
  let maxU = Number.NEGATIVE_INFINITY;
  let minV = Number.POSITIVE_INFINITY;
  let maxV = Number.NEGATIVE_INFINITY;
  let outOfBoundsCount = 0;
  for (let i = 0; i < vertexCount; i += 1) {
    const u = uvs[i * 2];
    const v = uvs[i * 2 + 1];
    if (!Number.isFinite(u) || !Number.isFinite(v)) continue;
    if (u < minU) minU = u;
    if (u > maxU) maxU = u;
    if (v < minV) minV = v;
    if (v > maxV) maxV = v;
    if (u < -0.001 || u > 1.001 || v < -0.001 || v > 1.001) {
      outOfBoundsCount += 1;
    }
  }
  if (!Number.isFinite(minU)) {
    minU = 0; maxU = 0; minV = 0; maxV = 0;
  }
  return {
    vertexCount,
    outOfBoundsCount,
    minU: Number(minU.toFixed(3)),
    maxU: Number(maxU.toFixed(3)),
    minV: Number(minV.toFixed(3)),
    maxV: Number(maxV.toFixed(3)),
    hasUdimOrTiling: outOfBoundsCount > 0,
  };
}

/**
 * Encode one or more normalized float32 PCM channels [-1, 1] into a standard
 * 16-bit signed little-endian RIFF/WAVE (.wav) byte buffer, optionally trimmed
 * to [startSec, endSec].
 */
export function encodePcm16Wav(
  channels: ReadonlyArray<Float32Array>,
  sampleRate: number,
  startSec?: number,
  endSec?: number,
): Uint8Array {
  const numChannels = Math.max(1, channels.length);
  const safeRate = Math.max(8000, Math.round(Number.isFinite(sampleRate) ? sampleRate : 44100));
  const totalFrames = channels[0]?.length ?? 0;
  const startFrame = Math.max(
    0,
    Math.min(totalFrames, startSec !== undefined && Number.isFinite(startSec) ? Math.floor(startSec * safeRate) : 0),
  );
  const endFrame = Math.max(
    startFrame,
    Math.min(
      totalFrames,
      endSec !== undefined && Number.isFinite(endSec) ? Math.ceil(endSec * safeRate) : totalFrames,
    ),
  );
  const frameCount = Math.max(0, endFrame - startFrame);
  const bytesPerSample = 2;
  const blockAlign = numChannels * bytesPerSample;
  const dataSize = frameCount * blockAlign;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  const writeAscii = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i += 1) {
      view.setUint8(offset + i, text.charCodeAt(i));
    }
  };

  writeAscii(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeAscii(8, 'WAVE');
  writeAscii(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, numChannels, true);
  view.setUint32(24, safeRate, true);
  view.setUint32(28, safeRate * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, 16, true); // bits per sample
  writeAscii(36, 'data');
  view.setUint32(40, dataSize, true);

  let offset = 44;
  for (let i = 0; i < frameCount; i += 1) {
    const sampleIdx = startFrame + i;
    for (let ch = 0; ch < numChannels; ch += 1) {
      const chData = channels[ch];
      const raw = chData && sampleIdx < chData.length ? chData[sampleIdx] : 0;
      const clamped = Math.max(-1, Math.min(1, Number.isFinite(raw) ? raw : 0));
      const int16 = clamped < 0 ? Math.round(clamped * 0x8000) : Math.round(clamped * 0x7fff);
      view.setInt16(offset, int16, true);
      offset += 2;
    }
  }
  return new Uint8Array(buffer);
}

/** Step a 3D animation timeline by N frames (default 30fps) clamped to [0, duration]. */
export function stepAnimTime(
  currentSec: number,
  durationSec: number,
  deltaFrames: number,
  fps = 30,
): number {
  if (!Number.isFinite(durationSec) || durationSec <= 0) return 0;
  const cur = Number.isFinite(currentSec) ? currentSec : 0;
  const safeFps = Math.max(1, fps);
  const next = cur + deltaFrames / safeFps;
  return Number(Math.max(0, Math.min(durationSec, next)).toFixed(4));
}
