import { useEffect, useRef, useState } from 'react';
import {
  ArrowLeftRight,
  Check,
  MessageSquarePlus,
  Pause,
  Play,
  SkipBack,
  SkipForward,
  Sparkles,
} from 'lucide-react';
import { clampSpriteRange, computeSpriteFrameRect, guessSpriteGrid } from '../utils/gameStageTools';

interface SpriteSheetAnimatorProps {
  src: string;
  filename: string;
  pixelated?: boolean;
  checkerboardStyle?: React.CSSProperties;
  onSendSnapshotToChat?: (dataUri: string, filename: string) => Promise<void> | void;
}

export function SpriteSheetAnimator({
  src,
  filename,
  pixelated = true,
  checkerboardStyle,
  onSendSnapshotToChat,
}: SpriteSheetAnimatorProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);

  const [sheetDims, setSheetDims] = useState<{ w: number; h: number } | null>(null);
  const [cols, setCols] = useState(4);
  const [rows, setRows] = useState(1);
  const [fps, setFps] = useState(10);
  const [playing, setPlaying] = useState(true);
  const [pingPong, setPingPong] = useState(false);
  const [onionSkin, setOnionSkin] = useState(false);
  const [flipH, setFlipH] = useState(false);
  const [startFrame, setStartFrame] = useState(0);
  const [endFrame, setEndFrame] = useState(3);
  const [frameIndex, setFrameIndex] = useState(0);
  const [sentFrame, setSentFrame] = useState(false);
  const dirRef = useRef<1 | -1>(1);

  const totalFrames = Math.max(1, cols * rows);
  const range = clampSpriteRange(startFrame, endFrame, totalFrames);
  const rangeLen = Math.max(1, range.end - range.start + 1);

  // Load image and auto-guess sprite grid once loaded
  useEffect(() => {
    let cancelled = false;
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      if (cancelled) return;
      imgRef.current = img;
      const w = img.naturalWidth;
      const h = img.naturalHeight;
      setSheetDims({ w, h });
      const guess = guessSpriteGrid(w, h);
      setCols(guess.cols);
      setRows(guess.rows);
      setStartFrame(0);
      setEndFrame(Math.max(0, guess.cols * guess.rows - 1));
      setFrameIndex(0);
      dirRef.current = 1;
    };
    img.src = src;
    return () => {
      cancelled = true;
    };
  }, [src]);

  // Playback timer
  useEffect(() => {
    if (!playing || rangeLen <= 1) return;
    const intervalMs = Math.max(16, Math.round(1000 / Math.max(1, fps)));
    const id = window.setInterval(() => {
      setFrameIndex((cur) => {
        if (cur < range.start || cur > range.end) return range.start;
        if (!pingPong) {
          return cur >= range.end ? range.start : cur + 1;
        }
        const next = cur + dirRef.current;
        if (next >= range.end) {
          dirRef.current = -1;
          return range.end;
        }
        if (next <= range.start) {
          dirRef.current = 1;
          return range.start;
        }
        return next;
      });
    }, intervalMs);
    return () => window.clearInterval(id);
  }, [playing, fps, range.start, range.end, rangeLen, pingPong]);

  // Draw active frame to canvas
  useEffect(() => {
    const canvas = canvasRef.current;
    const img = imgRef.current;
    if (!canvas || !img || !sheetDims) return;
    const rect = computeSpriteFrameRect({
      sheetWidth: sheetDims.w,
      sheetHeight: sheetDims.h,
      cols,
      rows,
      frameIndex,
    });
    if (rect.width <= 0 || rect.height <= 0) return;

    const targetW = Math.max(1, Math.round(rect.width));
    const targetH = Math.max(1, Math.round(rect.height));
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }

    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, targetW, targetH);
    ctx.imageSmoothingEnabled = !pixelated;

    const drawFrame = (fRect: typeof rect, alpha: number) => {
      ctx.save();
      ctx.globalAlpha = alpha;
      if (flipH) {
        ctx.translate(targetW, 0);
        ctx.scale(-1, 1);
      }
      ctx.drawImage(img, fRect.x, fRect.y, fRect.width, fRect.height, 0, 0, targetW, targetH);
      ctx.restore();
    };

    if (onionSkin && rangeLen > 1) {
      const prevIdx = frameIndex <= range.start ? range.end : frameIndex - 1;
      const prevRect = computeSpriteFrameRect({
        sheetWidth: sheetDims.w,
        sheetHeight: sheetDims.h,
        cols,
        rows,
        frameIndex: prevIdx,
      });
      drawFrame(prevRect, 0.28);
    }
    drawFrame(rect, 1);
  }, [sheetDims, cols, rows, frameIndex, pixelated, onionSkin, flipH, range.start, range.end, rangeLen]);

  const currentRect = sheetDims
    ? computeSpriteFrameRect({
        sheetWidth: sheetDims.w,
        sheetHeight: sheetDims.h,
        cols,
        rows,
        frameIndex,
      })
    : null;

  return (
    <div data-testid="sprite-sheet-animator" className="flex flex-col bg-[#07090E]">
      {/* Animated Frame Viewport */}
      <div
        style={checkerboardStyle}
        className="relative min-h-[220px] max-h-[300px] p-4 flex items-center justify-center overflow-hidden bg-[#07090E]"
      >
        <canvas
          ref={canvasRef}
          aria-label={`Animated sprite preview of ${filename}`}
          style={pixelated ? { imageRendering: 'pixelated' } : undefined}
          className="max-w-full max-h-[260px] min-h-[120px] object-contain"
        />
        {currentRect && (
          <div className="absolute top-2 left-2 flex items-center gap-1.5 pointer-events-none">
            <span className="px-1.5 py-0.5 rounded bg-black/75 border border-white/12 font-mono text-[10px] text-emerald-200 tabular-nums">
              Frame {currentRect.clampedIndex + 1}/{currentRect.totalFrames}
            </span>
            <span className="px-1.5 py-0.5 rounded bg-black/75 border border-white/12 font-mono text-[10px] text-zinc-300 tabular-nums">
              {Math.round(currentRect.width)}×{Math.round(currentRect.height)}px
            </span>
          </div>
        )}
      </div>

      {/* Scrubber Bar */}
      {totalFrames > 1 && (
        <div className="px-3 py-1.5 border-t border-white/[0.06] bg-black/30 flex items-center gap-2">
          <input
            type="range"
            min={0}
            max={totalFrames - 1}
            value={Math.min(frameIndex, totalFrames - 1)}
            onChange={(e) => {
              setPlaying(false);
              setFrameIndex(Number(e.target.value));
            }}
            aria-label="Scrub sprite animation frame"
            className="flex-1 accent-[var(--ui-accent)] cursor-pointer h-1.5"
          />
        </div>
      )}

      {/* Playback + Grid Controls */}
      <div className="px-2.5 py-2 border-t border-white/[0.07] bg-[#0B0E16] space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-1.5">
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => {
                setPlaying(false);
                setFrameIndex((f) => (f - 1 + totalFrames) % totalFrames);
              }}
              aria-label="Previous sprite frame"
              className="w-6 h-6 rounded-md border border-white/10 bg-white/[0.04] hover:bg-white/[0.1] text-zinc-200 inline-flex items-center justify-center cursor-pointer"
            >
              <SkipBack className="w-3 h-3" />
            </button>
            <button
              type="button"
              onClick={() => setPlaying((p) => !p)}
              aria-label={playing ? 'Pause sprite animation' : 'Play sprite animation'}
              className="w-7 h-6 rounded-md border border-[rgba(var(--ui-accent-rgb),0.5)] bg-[rgba(var(--ui-accent-rgb),0.2)] text-white inline-flex items-center justify-center cursor-pointer"
            >
              {playing ? <Pause className="w-3 h-3" /> : <Play className="w-3 h-3" />}
            </button>
            <button
              type="button"
              onClick={() => {
                setPlaying(false);
                setFrameIndex((f) => (f + 1) % totalFrames);
              }}
              aria-label="Next sprite frame"
              className="w-6 h-6 rounded-md border border-white/10 bg-white/[0.04] hover:bg-white/[0.1] text-zinc-200 inline-flex items-center justify-center cursor-pointer"
            >
              <SkipForward className="w-3 h-3" />
            </button>
            <button
              type="button"
              onClick={() => setPingPong((p) => !p)}
              aria-pressed={pingPong}
              title="Toggle ping-pong playback"
              className={`h-6 px-1.5 rounded-md border font-mono text-[10px] inline-flex items-center gap-1 cursor-pointer transition-colors ${
                pingPong
                  ? 'border-[rgba(var(--ui-accent-rgb),0.55)] bg-[rgba(var(--ui-accent-rgb),0.2)] text-white'
                  : 'border-white/10 bg-white/[0.03] text-zinc-400 hover:text-white'
              }`}
            >
              <ArrowLeftRight className="w-2.5 h-2.5" />
            </button>
            <button
              type="button"
              data-testid="sprite-onion-toggle"
              onClick={() => setOnionSkin((o) => !o)}
              aria-pressed={onionSkin}
              title="Toggle previous-frame onion skin overlay"
              className={`h-6 px-1.5 rounded-md border font-mono text-[10px] cursor-pointer transition-colors ${
                onionSkin
                  ? 'border-cyan-400/55 bg-cyan-500/20 text-cyan-100'
                  : 'border-white/10 bg-white/[0.03] text-zinc-400 hover:text-white'
              }`}
            >
              Onion
            </button>
            <button
              type="button"
              data-testid="sprite-flip-toggle"
              onClick={() => setFlipH((f) => !f)}
              aria-pressed={flipH}
              title="Flip sprite horizontally"
              className={`h-6 px-1.5 rounded-md border font-mono text-[10px] cursor-pointer transition-colors ${
                flipH
                  ? 'border-amber-400/55 bg-amber-500/20 text-amber-100'
                  : 'border-white/10 bg-white/[0.03] text-zinc-400 hover:text-white'
              }`}
            >
              Flip H
            </button>
            {onSendSnapshotToChat && (
              <button
                type="button"
                data-testid="sprite-send-frame"
                onClick={async () => {
                  const c = canvasRef.current;
                  if (!c) return;
                  const stem = filename.replace(/\.[^.]+$/, '') || 'sprite';
                  await onSendSnapshotToChat(c.toDataURL('image/png'), `${stem}-f${frameIndex + 1}.png`);
                  setSentFrame(true);
                  window.setTimeout(() => setSentFrame(false), 1500);
                }}
                title="Attach current sprite frame to chat for Hermes"
                className="h-6 px-1.5 rounded-md border border-emerald-400/35 bg-emerald-500/14 hover:bg-emerald-500/24 font-mono text-[10px] text-emerald-200 hover:text-white inline-flex items-center gap-1 cursor-pointer transition-colors"
              >
                {sentFrame ? <Check className="w-2.5 h-2.5" /> : <MessageSquarePlus className="w-2.5 h-2.5" />}
                <span>{sentFrame ? 'Sent' : 'Frame'}</span>
              </button>
            )}
          </div>

          <div className="flex items-center gap-1">
            <span className="font-mono text-[9.5px] text-zinc-500">FPS</span>
            {[6, 10, 16, 24].map((v) => (
              <button
                key={v}
                type="button"
                onClick={() => setFps(v)}
                className={`h-6 px-1.5 rounded border font-mono text-[10px] cursor-pointer transition-colors ${
                  fps === v
                    ? 'border-[rgba(var(--ui-accent-rgb),0.55)] bg-[rgba(var(--ui-accent-rgb),0.2)] text-white'
                    : 'border-white/10 bg-white/[0.03] text-zinc-400 hover:text-white'
                }`}
              >
                {v}
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-1.5">
          <div className="flex items-center gap-1.5">
            <label className="inline-flex items-center gap-1 font-mono text-[10px] text-zinc-400" title="Loop start frame (1-indexed)">
              <span>Range</span>
              <input
                type="number"
                data-testid="sprite-range-start"
                min={1}
                max={totalFrames}
                value={range.start + 1}
                onChange={(e) => {
                  const sIdx = Math.max(0, (Number(e.target.value) || 1) - 1);
                  setStartFrame(sIdx);
                  if (frameIndex < sIdx) setFrameIndex(sIdx);
                }}
                className="w-10 h-6 rounded border border-white/12 bg-black/40 px-1 text-center font-mono text-[10px] text-zinc-200"
              />
              <span>–</span>
              <input
                type="number"
                data-testid="sprite-range-end"
                min={1}
                max={totalFrames}
                value={range.end + 1}
                onChange={(e) => {
                  const eIdx = Math.max(0, (Number(e.target.value) || totalFrames) - 1);
                  setEndFrame(eIdx);
                  if (frameIndex > eIdx) setFrameIndex(range.start);
                }}
                className="w-10 h-6 rounded border border-white/12 bg-black/40 px-1 text-center font-mono text-[10px] text-zinc-200"
              />
            </label>
            <label className="inline-flex items-center gap-1 font-mono text-[10px] text-zinc-400">
              <span>Cols</span>
              <input
                type="number"
                min={1}
                max={64}
                value={cols}
                onChange={(e) => {
                  const n = Math.max(1, Math.min(64, Number(e.target.value) || 1));
                  setCols(n);
                  setFrameIndex(0);
                }}
                className="w-11 h-6 rounded border border-white/12 bg-[#0D111A] px-1.5 font-mono text-[10.5px] text-white tabular-nums"
              />
            </label>
            <label className="inline-flex items-center gap-1 font-mono text-[10px] text-zinc-400">
              <span>Rows</span>
              <input
                type="number"
                min={1}
                max={64}
                value={rows}
                onChange={(e) => {
                  const n = Math.max(1, Math.min(64, Number(e.target.value) || 1));
                  setRows(n);
                  setFrameIndex(0);
                }}
                className="w-11 h-6 rounded border border-white/12 bg-[#0D111A] px-1.5 font-mono text-[10.5px] text-white tabular-nums"
              />
            </label>
          </div>

          <div className="flex items-center gap-1">
            {[
              { label: '4×1', c: 4, r: 1 },
              { label: '8×1', c: 8, r: 1 },
              { label: '4×4', c: 4, r: 4 },
            ].map((p) => (
              <button
                key={p.label}
                type="button"
                onClick={() => {
                  setCols(p.c);
                  setRows(p.r);
                  setFrameIndex(0);
                }}
                className="h-6 px-1.5 rounded border border-white/10 bg-white/[0.03] hover:bg-white/[0.08] font-mono text-[10px] text-zinc-300 hover:text-white cursor-pointer"
              >
                {p.label}
              </button>
            ))}
            {sheetDims && (
              <button
                type="button"
                onClick={() => {
                  const g = guessSpriteGrid(sheetDims.w, sheetDims.h);
                  setCols(g.cols);
                  setRows(g.rows);
                  setFrameIndex(0);
                }}
                title="Auto-detect grid from dimensions"
                className="h-6 px-1.5 rounded border border-white/10 bg-white/[0.03] hover:bg-white/[0.08] font-mono text-[10px] text-[var(--ui-accent-soft)] inline-flex items-center gap-0.5 cursor-pointer"
              >
                <Sparkles className="w-2.5 h-2.5" />
                <span>Auto</span>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
