import { useEffect, useRef, type MutableRefObject } from 'react';
import type { ExpressionMood } from '../types/hermes';
import type { LookTarget } from '../utils/asciiPortraitEngine';
import {
  createAstrolabeScratch,
  renderBrailleAstrolabeFrame,
  type BrailleAstrolabeScratch,
} from '../utils/brailleAstrolabeEngine';
import {
  createRasterSurface,
  mixHexColors,
  packSubpixelDotsToTonalBuckets,
  rasterizeTonalDotBucketsToSurface,
  type BrailleDotProfile,
  type BrailleRasterSurface,
  type TonalDotBucketSpec,
} from '../utils/brailleCanvasRaster';

interface BrailleAstrolabeCanvasProps {
  mood: ExpressionMood;
  energy: number;
  isActive: boolean;
  isThinking?: boolean;
  frequencyBands: number[];
  lookTargetRef?: MutableRefObject<LookTarget | null>;
  tintHex?: string | null;
  dotProfile?: BrailleDotProfile;
  bloom?: number;
  speedScale?: number;
  reducedMotionOverride?: boolean;
}

const ASTROLABE_THRESHOLDS: readonly [number, number, number, number] = [54, 102, 152, 206];
const ASTROLABE_DIAMETERS: readonly [number, number, number, number, number] = [
  0.64, 0.78, 0.92, 1.06, 1.2,
];

function resolveAstrolabePalette(params: {
  mood: ExpressionMood;
  isActive: boolean;
  isThinking: boolean;
  tintHex?: string | null;
}): { hexes: [string, string, string, string, string]; alphas: [number, number, number, number, number] } {
  const { mood, isActive, isThinking, tintHex } = params;
  const base: [string, string, string, string, string] = isThinking
    ? ['#785A2F', '#B48448', '#D9B26F', '#F3DFB4', '#FFF8E7']
    : mood === 'alert'
    ? ['#7A4652', '#B06A78', '#D89AA6', '#F2CFD6', '#FFF2F4']
    : isActive
    ? ['#5C7FA0', '#8FBCE0', '#C4E4F9', '#E6F4FE', '#FFFFFF']
    : ['#4F5E72', '#7B8CA3', '#AAB8CA', '#D4DEE9', '#F4F8FC'];

  const hexes: [string, string, string, string, string] = tintHex
    ? [
        mixHexColors(base[0], tintHex, 0.42),
        mixHexColors(base[1], tintHex, 0.48),
        mixHexColors(base[2], tintHex, 0.44),
        mixHexColors(base[3], tintHex, 0.30),
        mixHexColors(base[4], tintHex, 0.14),
      ]
    : base;

  const boost = isActive ? 0.14 : isThinking ? 0.08 : 0;
  return {
    hexes,
    alphas: [
      Math.min(0.95, 0.32 + boost * 0.5),
      Math.min(0.96, 0.48 + boost * 0.6),
      Math.min(0.97, 0.66 + boost * 0.7),
      Math.min(0.98, 0.84 + boost * 0.5),
      0.96,
    ],
  };
}

/**
 * Interactive 16x16 Blue-Noise Braille Celestial Astrolabe / Acoustic Orrery backdrop.
 * Frames Hermes's central Braille portrait with zero visual collision, smooth pointer
 * parallax, and organic audio-reactive harmonic resonance.
 */
export function BrailleAstrolabeCanvas({
  mood,
  energy,
  isActive,
  isThinking = false,
  frequencyBands,
  lookTargetRef,
  tintHex = null,
  dotProfile = 'balanced',
  bloom = 0.72,
  speedScale = 1,
  reducedMotionOverride = false,
}: BrailleAstrolabeCanvasProps) {
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const liveRef = useRef({
    mood,
    energy,
    isActive,
    isThinking,
    frequencyBands,
    tintHex,
    dotProfile,
    bloom,
    speedScale,
    reducedMotionOverride,
  });
  liveRef.current = {
    mood,
    energy,
    isActive,
    isThinking,
    frequencyBands,
    tintHex,
    dotProfile,
    bloom,
    speedScale,
    reducedMotionOverride,
  };

  useEffect(() => {
    const wrap = wrapRef.current;
    const canvas = canvasRef.current;
    if (!wrap || !canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let rafId = 0;
    let width = Math.max(320, wrap.clientWidth || 720);
    let height = Math.max(240, wrap.clientHeight || 480);
    let dpr = Math.min(window.devicePixelRatio || 1, 2);

    const computeGrid = () => {
      // Generous subpixel resolution without stressing CPU
      const cols = Math.max(46, Math.min(92, Math.round(width / 10.5)));
      const rows = Math.max(22, Math.min(46, Math.round(height / 14.5)));
      return { cols, rows };
    };

    let { cols, rows } = computeGrid();
    let scratch: BrailleAstrolabeScratch = createAstrolabeScratch(cols, rows);
    let surface: BrailleRasterSurface | null = null;

    const allocBuckets = (maxDots: number): [
      TonalDotBucketSpec,
      TonalDotBucketSpec,
      TonalDotBucketSpec,
      TonalDotBucketSpec,
      TonalDotBucketSpec,
    ] => [
      { xy: new Float32Array(maxDots * 2), len: 0, hex: '#4F5E72', alpha: 0.34, diameterScale: ASTROLABE_DIAMETERS[0] },
      { xy: new Float32Array(maxDots * 2), len: 0, hex: '#7B8CA3', alpha: 0.50, diameterScale: ASTROLABE_DIAMETERS[1] },
      { xy: new Float32Array(maxDots * 2), len: 0, hex: '#AAB8CA', alpha: 0.68, diameterScale: ASTROLABE_DIAMETERS[2] },
      { xy: new Float32Array(maxDots * 2), len: 0, hex: '#D4DEE9', alpha: 0.86, diameterScale: ASTROLABE_DIAMETERS[3], bloomWeight: 0.45 },
      { xy: new Float32Array(maxDots * 2), len: 0, hex: '#F4F8FC', alpha: 0.96, diameterScale: ASTROLABE_DIAMETERS[4], bloomWeight: 0.85 },
    ];

    let buckets = allocBuckets(cols * rows * 8);

    const syncCanvasSize = () => {
      const rect = wrap.getBoundingClientRect();
      const nextW = Math.max(280, Math.round(rect.width));
      const nextH = Math.max(220, Math.round(rect.height));
      const nextDpr = Math.min(window.devicePixelRatio || 1, 2);
      if (nextW === width && nextH === height && nextDpr === dpr && surface) return;

      width = nextW;
      height = nextH;
      dpr = nextDpr;
      const physW = Math.max(1, Math.round(width * dpr));
      const physH = Math.max(1, Math.round(height * dpr));
      canvas.width = physW;
      canvas.height = physH;
      surface = createRasterSurface(ctx, physW, physH);

      const nextGrid = computeGrid();
      if (nextGrid.cols !== cols || nextGrid.rows !== rows) {
        cols = nextGrid.cols;
        rows = nextGrid.rows;
        scratch = createAstrolabeScratch(cols, rows);
        buckets = allocBuckets(cols * rows * 8);
      }
    };

    syncCanvasSize();

    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(syncCanvasSize) : null;
    ro?.observe(wrap);

    const mqReduce =
      typeof window.matchMedia === 'function'
        ? window.matchMedia('(prefers-reduced-motion: reduce)')
        : null;

    let smoothEnergy = liveRef.current.energy;
    let smoothLookX = 0;
    let smoothLookY = 0;
    let simTime = 0;
    let lastTs = performance.now();
    let lastDrawTs = 0;

    const draw = (now: number) => {
      rafId = requestAnimationFrame(draw);
      const props = liveRef.current;
      const reduced = Boolean(props.reducedMotionOverride || mqReduce?.matches);

      // Frame pacing: ~24fps at idle, ~36fps when active/speaking, ~6fps when reduced-motion
      const minInterval = reduced ? 240 : props.isActive ? 28 : 42;
      if (now - lastDrawTs < minInterval) return;

      const dt = Math.min(0.1, Math.max(0.001, (now - lastTs) / 1000));
      lastTs = now;
      lastDrawTs = now;

      if (!surface) syncCanvasSize();
      if (!surface) return;

      const speed = Math.max(0.25, Math.min(2.5, props.speedScale ?? 1));
      simTime += dt * speed;

      const targetEnergy = props.isActive ? Math.max(0.22, props.energy) : props.energy * 0.35;
      smoothEnergy += (targetEnergy - smoothEnergy) * Math.min(1, dt * 8.5);

      const rawLook = lookTargetRef?.current;
      const targetLookX = rawLook ? rawLook.x : 0;
      const targetLookY = rawLook ? rawLook.y : 0;
      smoothLookX += (targetLookX - smoothLookX) * Math.min(1, dt * 4.5);
      smoothLookY += (targetLookY - smoothLookY) * Math.min(1, dt * 4.5);

      // Keep the astrolabe circular in physical CSS pixels
      const aspectRatio = height / Math.max(1, width);
      const frame = renderBrailleAstrolabeFrame(
        {
          cols,
          rows,
          timeSec: simTime,
          energy: smoothEnergy,
          isActive: props.isActive,
          isThinking: props.isThinking,
          frequencyBands: props.frequencyBands,
          lookX: reduced ? 0 : smoothLookX,
          lookY: reduced ? 0 : smoothLookY,
          aspectRatio,
          innerClearance: width < 460 ? 0.35 : 0.31,
          reducedMotion: reduced,
        },
        scratch
      );

      const palette = resolveAstrolabePalette({
        mood: props.mood,
        isActive: props.isActive,
        isThinking: props.isThinking,
        tintHex: props.tintHex,
      });
      for (let i = 0; i < 5; i++) {
        buckets[i].hex = palette.hexes[i];
        buckets[i].alpha = palette.alphas[i];
      }

      const cellW = width / cols;
      const cellH = height / rows;
      const dotBase = Math.max(1.25, Math.min(cellW * 0.44, cellH * 0.22) * 1.12);

      packSubpixelDotsToTonalBuckets(
        frame,
        buckets,
        ASTROLABE_THRESHOLDS,
        cellW,
        cellH,
        dotBase * 0.5
      );

      rasterizeTonalDotBucketsToSurface(surface, buckets, dpr, dotBase, {
        dotProfile: props.dotProfile,
        bloom: Math.min(0.95, (props.bloom ?? 0.72) * (props.isActive ? 1.05 : 0.72)),
      });

      ctx.putImageData(surface.imageData, 0, 0);
    };

    rafId = requestAnimationFrame(draw);

    return () => {
      cancelAnimationFrame(rafId);
      ro?.disconnect();
    };
  }, [lookTargetRef]);

  return (
    <div
      ref={wrapRef}
      data-testid="braille-astrolabe-centerpiece"
      aria-hidden="true"
      className="pointer-events-none w-full h-full select-none"
    >
      <canvas
        ref={canvasRef}
        className="block w-full h-full"
      />
    </div>
  );
}
