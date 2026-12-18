import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  analyzeUvBounds,
  encodePcm16Wav,
  stepAnimTime,
  auditModelBudget,
  buildOptimizationPrompt,
  buildShaderFixPrompt,
  clampSpriteRange,
  semitonesToRate,
  clampExposure,
  clampSplitRatio,
  computeMeasure3D,
  computeContactSheetLayout,
  computeSpriteFrameRect,
  formatTextureChannelLabel,
  nextTextureChannel,
  TEXTURE_CHANNEL_MATRIX,
  TURNAROUND_VIEWS,
  computeWaveformPeaks,
  formatAudioTimestamp,
  formatSampledPixel,
  stepVideoFrameTime,
  guessSpriteGrid,
  pickDefaultComparePartner,
} from './gameStageTools';
import type { ThreadAssetItem } from './threadAssets';

function makeAsset(key: string, kind: ThreadAssetItem['kind'], index: number): ThreadAssetItem {
  return {
    key,
    kind,
    src: `/api/hermes/local-asset?path=${key}`,
    rawSource: `/tmp/${key}`,
    alt: key,
    filename: key,
    extension: kind === '3d' ? '.glb' : '.png',
    isLocalFile: true,
    index,
    entryId: `e-${index}`,
    role: 'hermes',
    group: 'tmp',
  };
}

test('computeSpriteFrameRect slices uniform grid frames and wraps indices cleanly', () => {
  const f0 = computeSpriteFrameRect({
    sheetWidth: 256,
    sheetHeight: 128,
    cols: 4,
    rows: 2,
    frameIndex: 0,
  });
  assert.deepEqual(f0, {
    x: 0,
    y: 0,
    width: 64,
    height: 64,
    col: 0,
    row: 0,
    clampedIndex: 0,
    totalFrames: 8,
  });

  const f5 = computeSpriteFrameRect({
    sheetWidth: 256,
    sheetHeight: 128,
    cols: 4,
    rows: 2,
    frameIndex: 5,
  });
  assert.equal(f5.x, 64);
  assert.equal(f5.y, 64);
  assert.equal(f5.col, 1);
  assert.equal(f5.row, 1);

  const wrapped = computeSpriteFrameRect({
    sheetWidth: 256,
    sheetHeight: 128,
    cols: 4,
    rows: 2,
    frameIndex: 9,
  });
  assert.equal(wrapped.clampedIndex, 1);
});

test('guessSpriteGrid infers horizontal strips, vertical strips, and square grids', () => {
  assert.deepEqual(guessSpriteGrid(512, 64), { cols: 8, rows: 1 });
  assert.deepEqual(guessSpriteGrid(256, 64), { cols: 4, rows: 1 });
  assert.deepEqual(guessSpriteGrid(64, 256), { cols: 1, rows: 4 });
  assert.deepEqual(guessSpriteGrid(512, 512), { cols: 4, rows: 4 });
});

test('clampSplitRatio keeps divider ratio inside [0.02, 0.98]', () => {
  assert.equal(clampSplitRatio(-0.5), 0.02);
  assert.equal(clampSplitRatio(1.4), 0.98);
  assert.equal(clampSplitRatio(0.5), 0.5);
  assert.equal(clampSplitRatio(Number.NaN), 0.5);
});

test('pickDefaultComparePartner chooses the preceding asset of the same kind', () => {
  const a1 = makeAsset('hero-v1.glb', '3d', 1);
  const img1 = makeAsset('tex-v1.png', 'image', 2);
  const a2 = makeAsset('hero-v2.glb', '3d', 3);
  const list = [a1, img1, a2];

  assert.equal(pickDefaultComparePartner(list, a2)?.key, 'hero-v1.glb');
  assert.equal(pickDefaultComparePartner(list, a1)?.key, 'hero-v2.glb');
  assert.equal(pickDefaultComparePartner(list, img1), null);
});

test('computeWaveformPeaks downsamples PCM into peak/RMS buckets and flags clipping', () => {
  const quiet = computeWaveformPeaks(new Float32Array([0, 0, 0, 0]), 8);
  assert.equal(quiet.peaks.length, 8);
  assert.equal(quiet.peakDbfs, -96);
  assert.equal(quiet.clipping, false);

  const samples = new Float32Array(160);
  for (let i = 0; i < 80; i += 1) samples[i] = 0.5;
  for (let i = 80; i < 160; i += 1) samples[i] = -1.0;

  const summary = computeWaveformPeaks(samples, 16);
  assert.equal(summary.peaks.length, 16);
  assert.equal(summary.rms.length, 16);
  assert.equal(summary.peaks[0], 0.5);
  assert.equal(summary.peaks[15], 1.0);
  assert.equal(summary.clipping, true);
  assert.equal(summary.peakDbfs, 0);
});

test('formatAudioTimestamp formats centiseconds and handles invalid inputs', () => {
  assert.equal(formatAudioTimestamp(0), '00:00.00');
  assert.equal(formatAudioTimestamp(64.25), '01:04.25');
  assert.equal(formatAudioTimestamp(-5), '00:00.00');
  assert.equal(formatAudioTimestamp(Number.NaN), '00:00.00');
});

test('auditModelBudget grades lean assets A and flags poly, draw-call, scale, and NPOT texture issues', () => {
  const clean = auditModelBudget({
    profile: 'pc',
    triangles: 12_000,
    meshes: 3,
    materials: 2,
    width: 1.2,
    height: 1.8,
    depth: 0.7,
    textures: [{ label: 'Albedo', width: 1024, height: 1024 }],
  });
  assert.equal(clean.grade, 'A');
  assert.equal(clean.failCount, 0);
  assert.equal(clean.warnCount, 0);

  const heavy = auditModelBudget({
    profile: 'mobile',
    triangles: 45_000,
    meshes: 14,
    materials: 6,
    width: 120,
    height: 120,
    depth: 120,
    textures: [{ label: 'Albedo', width: 2048, height: 1500 }],
  });
  assert.equal(heavy.grade, 'D');
  assert.ok(heavy.failCount >= 3);
  assert.ok(heavy.warnCount >= 1);

  const prompt = buildOptimizationPrompt('ship.glb', '/assets/ship.glb', heavy);
  assert.ok(prompt.includes('/assets/ship.glb'));
  assert.ok(prompt.includes('MOBILE'));
  assert.ok(prompt.includes('Triangles'));
});

test('computeContactSheetLayout builds a 3x2 6-view turnaround grid with consistent spacing', () => {
  assert.equal(TURNAROUND_VIEWS.length, 6);
  const layout = computeContactSheetLayout({
    cellWidth: 480,
    cellHeight: 320,
    cols: 3,
    rows: 2,
    headerHeight: 42,
    gap: 8,
  });
  assert.equal(layout.cells.length, 6);
  assert.equal(layout.totalWidth, 8 + 3 * (480 + 8));
  assert.equal(layout.totalHeight, 42 + 8 + 2 * (320 + 8));
  assert.deepEqual(layout.cells[0], { x: 8, y: 50, width: 480, height: 320, col: 0, row: 0 });
  assert.deepEqual(layout.cells[5], { x: 984, y: 378, width: 480, height: 320, col: 2, row: 1 });
});

test('texture channel isolation helpers cycle RGB -> R -> G -> B -> A -> RGB and provide valid 20-value matrices', () => {
  assert.equal(nextTextureChannel('rgb'), 'r');
  assert.equal(nextTextureChannel('r'), 'g');
  assert.equal(nextTextureChannel('g'), 'b');
  assert.equal(nextTextureChannel('b'), 'a');
  assert.equal(nextTextureChannel('a'), 'rgb');
  assert.equal(formatTextureChannelLabel('rgb'), 'RGB');
  assert.equal(formatTextureChannelLabel('a'), 'A');
  for (const ch of ['r', 'g', 'b', 'a'] as const) {
    assert.equal(TEXTURE_CHANNEL_MATRIX[ch].trim().split(/\s+/).length, 20);
  }
});

test('computeMeasure3D calculates Euclidean distance in cm/m and clampExposure stays in [0.3, 2.5]', () => {
  const short = computeMeasure3D({ x: 0, y: 0, z: 0 }, { x: 0.3, y: 0.4, z: 0 });
  assert.ok(Math.abs(short.distance - 0.5) < 1e-6);
  assert.equal(short.label, '50.0 cm');

  const long = computeMeasure3D({ x: 0, y: 0, z: 0 }, { x: 1, y: 2, z: 2 });
  assert.ok(Math.abs(long.distance - 3) < 1e-6);
  assert.equal(long.label, '3.00 m');

  assert.equal(clampExposure(-1), 0.3);
  assert.equal(clampExposure(9), 2.5);
  assert.equal(clampExposure(1.25), 1.25);
});

test('formatSampledPixel formats RGBA bytes to #RRGGBB and alphaPct, and stepVideoFrameTime clamps safely', () => {
  const px = formatSampledPixel(12.8, 4.2, 255, 16, 128, 128);
  assert.equal(px.x, 12);
  assert.equal(px.y, 4);
  assert.equal(px.hex, '#FF1080');
  assert.equal(px.alphaPct, 50);

  assert.equal(stepVideoFrameTime(0, -1, 10, 30), 0);
  assert.ok(Math.abs(stepVideoFrameTime(1, 1, 10, 30) - (1 + 1 / 30)) < 1e-3);
  assert.equal(stepVideoFrameTime(9.99, 2, 10, 30), 10);
});

test('semitonesToRate, clampSpriteRange, and buildShaderFixPrompt behave deterministically', () => {
  assert.equal(semitonesToRate(0), 1);
  assert.equal(semitonesToRate(12), 2);
  assert.equal(semitonesToRate(-12), 0.5);

  assert.deepEqual(clampSpriteRange(-2, 99, 8), { start: 0, end: 7 });
  assert.deepEqual(clampSpriteRange(5, 2, 8), { start: 5, end: 5 });
  assert.deepEqual(clampSpriteRange(2, 6, 8), { start: 2, end: 6 });

  const prompt = buildShaderFixPrompt('ERROR: 0:12: undeclared identifier', 'void main() {}');
  assert.ok(prompt.includes('ERROR: 0:12: undeclared identifier'));
  assert.ok(prompt.includes('```glsl'));
});

test('analyzeUvBounds measures UV range and flags out-of-bounds UDIM/tiling coordinates', () => {
  const clean = analyzeUvBounds([0, 0, 0.5, 0.5, 1, 1]);
  assert.equal(clean.vertexCount, 3);
  assert.equal(clean.outOfBoundsCount, 0);
  assert.equal(clean.hasUdimOrTiling, false);

  const udim = analyzeUvBounds([0, 0, 1.5, 0.5, -0.2, 1.2]);
  assert.equal(udim.vertexCount, 3);
  assert.equal(udim.outOfBoundsCount, 2);
  assert.equal(udim.hasUdimOrTiling, true);
  assert.equal(udim.minU, -0.2);
  assert.equal(udim.maxU, 1.5);
});

test('encodePcm16Wav produces valid RIFF/WAVE PCM16 buffers with A-B trim and stepAnimTime clamps cleanly', () => {
  const ch0 = new Float32Array([0, 0.5, 1.5, -1.5, -0.5, 0, 0.25, -0.25]);
  const full = encodePcm16Wav([ch0], 8000);
  assert.equal(full.length, 44 + 8 * 2);
  assert.equal(String.fromCharCode(...full.slice(0, 4)), 'RIFF');
  assert.equal(String.fromCharCode(...full.slice(8, 12)), 'WAVE');
  // Trimmed half: 4 frames (0.00025s..0.00075s at 8000Hz -> frames 2..6)
  const trimmed = encodePcm16Wav([ch0], 8000, 2 / 8000, 6 / 8000);
  assert.equal(trimmed.length, 44 + 4 * 2);

  assert.equal(stepAnimTime(0.5, 2.0, 1, 30), Number((0.5 + 1 / 30).toFixed(4)));
  assert.equal(stepAnimTime(0.01, 2.0, -1, 30), 0);
  assert.equal(stepAnimTime(1.99, 2.0, 1, 30), 2);
});
