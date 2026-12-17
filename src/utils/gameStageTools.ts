import type { ThreadAssetItem } from './threadAssets';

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
