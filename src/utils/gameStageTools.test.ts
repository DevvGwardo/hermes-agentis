import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  clampSplitRatio,
  computeSpriteFrameRect,
  computeWaveformPeaks,
  formatAudioTimestamp,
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
