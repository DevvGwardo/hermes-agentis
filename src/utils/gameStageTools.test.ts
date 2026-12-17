import test from 'node:test';
import assert from 'node:assert/strict';
import {
  clampSplitRatio,
  computeSpriteFrameRect,
  guessSpriteGrid,
  pickDefaultComparePartner,
} from './gameStageTools';
import type { ThreadAssetItem } from './threadAssets';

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
  assert.equal(f5.col, 1);
  assert.equal(f5.row, 1);
  assert.equal(f5.x, 64);
  assert.equal(f5.y, 64);

  const wrapped = computeSpriteFrameRect({
    sheetWidth: 256,
    sheetHeight: 64,
    cols: 4,
    rows: 1,
    frameIndex: -1,
  });
  assert.equal(wrapped.clampedIndex, 3);
  assert.equal(wrapped.x, 192);
});

test('guessSpriteGrid infers horizontal strips, vertical strips, and square grids', () => {
  assert.deepEqual(guessSpriteGrid(512, 64), { cols: 8, rows: 1 });
  assert.deepEqual(guessSpriteGrid(256, 64), { cols: 4, rows: 1 });
  assert.deepEqual(guessSpriteGrid(64, 256), { cols: 1, rows: 4 });
  assert.deepEqual(guessSpriteGrid(512, 512), { cols: 4, rows: 4 });
});

test('clampSplitRatio keeps divider ratio inside [0.02, 0.98]', () => {
  assert.equal(clampSplitRatio(-5), 0.02);
  assert.equal(clampSplitRatio(2.5), 0.98);
  assert.equal(clampSplitRatio(0.45), 0.45);
  assert.equal(clampSplitRatio(Number.NaN), 0.5);
});

test('pickDefaultComparePartner chooses the preceding asset of the same kind', () => {
  const mk = (key: string, kind: 'image' | '3d', index: number): ThreadAssetItem => ({
    key,
    kind,
    src: `/api/${key}`,
    rawSource: key,
    alt: key,
    filename: key,
    extension: kind === '3d' ? '.glb' : '.png',
    isLocalFile: true,
    index,
    entryId: `e${index}`,
    role: 'hermes',
    group: 'local',
  });

  const items = [mk('v1.glb', '3d', 1), mk('tex1.png', 'image', 2), mk('v2.glb', '3d', 3)];
  assert.equal(pickDefaultComparePartner(items, items[2])?.key, 'v1.glb');
  assert.equal(pickDefaultComparePartner(items, items[0])?.key, 'v2.glb');
  assert.equal(pickDefaultComparePartner(items, items[1]), null);
});
