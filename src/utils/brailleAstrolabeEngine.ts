import { BLUE_NOISE_16X16_THRESH } from './brailleCanvasRaster';

export interface BrailleAstrolabeFrame {
  cols: number;
  rows: number;
  lines: string[];
  /** Per-cell normalized brightness 0..255 */
  cells: Uint8Array;
  /** Per-subpixel (2*cols x 4*rows) brightness 0..255 for 8x finer per-dot tonal shading */
  subLum: Uint8Array;
}

export interface BrailleAstrolabeParams {
  cols: number;
  rows: number;
  /** Elapsed animation time in seconds */
  timeSec: number;
  /** Voice / activity energy 0..1 */
  energy: number;
  /** Whether Hermes is actively speaking or listening */
  isActive: boolean;
  /** Whether Hermes is actively thinking */
  isThinking?: boolean;
  /** Normalized 16-band spectrum (optional) */
  frequencyBands?: readonly number[];
  /** Normalized pointer gaze/parallax offset x in [-1, 1] */
  lookX?: number;
  /** Normalized pointer gaze/parallax offset y in [-1, 1] */
  lookY?: number;
  /** Aspect ratio correction (canvas height / canvas width), defaults to 0.72 */
  aspectRatio?: number;
  /** Inner normalized radius cleared for the central portrait (0..0.7), defaults to 0.27 */
  innerClearance?: number;
  /** Reduced motion mode freezes time smoothly to a balanced sculptural composition */
  reducedMotion?: boolean;
}

export interface BrailleAstrolabeScratch {
  subLum: Uint8Array;
  cells: Uint8Array;
  lines: string[];
  rowCodes: number[];
}

export function createAstrolabeScratch(cols: number, rows: number): BrailleAstrolabeScratch {
  const safeCols = Math.max(8, cols | 0);
  const safeRows = Math.max(6, rows | 0);
  return {
    subLum: new Uint8Array((safeCols << 1) * (safeRows << 2)),
    cells: new Uint8Array(safeCols * safeRows),
    lines: Array.from({ length: safeRows }, () => ''),
    rowCodes: Array.from({ length: safeCols }, () => 0),
  };
}

interface CelestialStar {
  angle: number;
  radius: number;
  phase: number;
  speed: number;
  size: number;
  brightness: number;
}

/** Deterministic golden-angle celestial dust ring outside the portrait silhouette */
const CELESTIAL_STARS: readonly CelestialStar[] = (() => {
  const stars: CelestialStar[] = [];
  const golden = 2.399963229728653;
  for (let i = 0; i < 44; i++) {
    const t = (i + 0.5) / 44;
    const angle = i * golden;
    const radius = 0.50 + Math.sqrt(t) * 0.44;
    const phase = (i * 1.6180339) % (Math.PI * 2);
    const speed = 0.45 + (i % 7) * 0.14;
    const size = i % 5 === 0 ? 0.015 : 0.0095;
    const brightness = i % 5 === 0 ? 0.92 : 0.58 + (i % 3) * 0.12;
    stars.push({ angle, radius, phase, speed, size, brightness });
  }
  return stars;
})();

function clamp01(v: number): number {
  return v <= 0 ? 0 : v >= 1 ? 1 : v;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  if (edge0 === edge1) return x < edge0 ? 0 : 1;
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

/**
 * Computes a gallery-grade 16x16 blue-noise Unicode Braille Celestial Astrolabe /
 * Acoustic Harmonic Halo designed to frame the central Braille character portrait.
 *
 * Features:
 * - Calibrated inner clearance zone around the character portrait for razor-sharp contrast
 * - 3 concentric 3D-inclined orbital rings with vernier astronomical tick marks
 * - Live polar acoustic standing-wave envelope driven by voice energy & frequency bands
 * - 3 orbiting Braille satellite nodes with subtle trailing dot comets
 * - Gentle pointer-responsive 3D perspective parallax & far-field celestial starlight
 */
export function renderBrailleAstrolabeFrame(
  params: BrailleAstrolabeParams,
  scratch?: BrailleAstrolabeScratch
): BrailleAstrolabeFrame {
  const cols = Math.max(8, params.cols | 0);
  const rows = Math.max(6, params.rows | 0);
  const subW = cols << 1;
  const subH = rows << 2;

  const subLum =
    scratch && scratch.subLum.length >= subW * subH
      ? scratch.subLum
      : new Uint8Array(subW * subH);
  const cells =
    scratch && scratch.cells.length >= cols * rows
      ? scratch.cells
      : new Uint8Array(cols * rows);
  const lines =
    scratch && scratch.lines.length === rows
      ? scratch.lines
      : Array.from({ length: rows }, () => '');
  const rowCodes =
    scratch && scratch.rowCodes.length === cols
      ? scratch.rowCodes
      : Array.from({ length: cols }, () => 0);

  const reduced = Boolean(params.reducedMotion);
  const t = reduced ? 1.25 : params.timeSec;
  const energy = clamp01(Number.isFinite(params.energy) ? params.energy : 0);
  const isActive = Boolean(params.isActive);
  const isThinking = Boolean(params.isThinking);
  const lookX = Math.max(-1, Math.min(1, params.lookX ?? 0));
  const lookY = Math.max(-1, Math.min(1, params.lookY ?? 0));
  const aspect = Math.max(0.45, Math.min(1.5, params.aspectRatio ?? 0.72));
  const innerClearance = Math.max(0.14, Math.min(0.55, params.innerClearance ?? 0.27));

  const bands = params.frequencyBands;
  const band0 = bands && bands.length > 0 ? clamp01(bands[1] ?? bands[0] ?? 0) : energy;
  const band1 = bands && bands.length > 4 ? clamp01(bands[4] ?? 0) : energy * 0.85;
  const band2 = bands && bands.length > 8 ? clamp01(bands[8] ?? 0) : energy * 0.65;
  const band3 = bands && bands.length > 12 ? clamp01(bands[12] ?? 0) : energy * 0.45;

  // Smooth orbital kinematics
  const activeBoost = isActive ? 0.55 + energy * 0.85 : isThinking ? 0.35 : 0;
  const outerRot = t * 0.11;
  const midRot = -t * (0.17 + (isThinking ? 0.22 : 0));
  const innerRot = t * (0.28 + activeBoost * 0.35);

  // Subtle 3D inclination modulated gently by pointer parallax
  const tiltA = 0.26 + lookY * 0.08;
  const tiltB = -0.34 + lookX * 0.09;
  const cosTiltA = Math.cos(tiltA);
  const sinTiltA = Math.sin(tiltA);
  const cosTiltB = Math.cos(tiltB);
  const sinTiltB = Math.sin(tiltB);

  const ellipYOuter = 0.78 + lookY * 0.05;
  const ellipYMid = 0.88 - lookY * 0.04;
  const ellipYInner = 0.94 + lookX * 0.03;

  // Parallax center shift (very delicate so framing stays rock-solid)
  const centerX = 0.5 + lookX * 0.022;
  const centerY = 0.48 + lookY * 0.018;

  // Precompute 3 orbiting satellite positions in normalized radial space
  const sat1Angle = t * (0.42 + activeBoost * 0.28) + 0.6;
  const sat2Angle = -t * (0.31 + (isThinking ? 0.36 : 0)) + 2.7;
  const sat3Angle = t * 0.19 + 4.55;

  const sat1R = 0.44 + (isActive ? energy * 0.035 : 0);
  const sat2R = 0.61;
  const sat3R = 0.77;

  // Transform satellite coordinates from their respective inclined rings
  const sat1RawX = Math.cos(sat1Angle) * sat1R;
  const sat1RawY = Math.sin(sat1Angle) * sat1R * ellipYInner;
  const sat1X = sat1RawX * cosTiltA - sat1RawY * sinTiltA;
  const sat1Y = sat1RawX * sinTiltA + sat1RawY * cosTiltA;

  const sat2RawX = Math.cos(sat2Angle) * sat2R;
  const sat2RawY = Math.sin(sat2Angle) * sat2R * ellipYMid;
  const sat2X = sat2RawX * cosTiltB - sat2RawY * sinTiltB;
  const sat2Y = sat2RawX * sinTiltB + sat2RawY * cosTiltB;

  const sat3RawX = Math.cos(sat3Angle) * sat3R;
  const sat3RawY = Math.sin(sat3Angle) * sat3R * ellipYOuter;
  const sat3X = sat3RawX;
  const sat3Y = sat3RawY;

  // Precompute celestial star positions with faint depth parallax
  const starCount = CELESTIAL_STARS.length;
  const starXs = new Float32Array(starCount);
  const starYs = new Float32Array(starCount);
  const starInt = new Float32Array(starCount);
  const starInvR2 = new Float32Array(starCount);
  for (let i = 0; i < starCount; i++) {
    const s = CELESTIAL_STARS[i];
    const drift = reduced ? 0 : t * 0.018 * (i % 2 === 0 ? 1 : -1);
    const a = s.angle + drift;
    starXs[i] = Math.cos(a) * s.radius - lookX * 0.015;
    starYs[i] = Math.sin(a) * s.radius * 0.86 - lookY * 0.012;
    const twinkle = reduced ? 0.85 : 0.62 + 0.38 * Math.sin(t * s.speed + s.phase);
    starInt[i] = s.brightness * twinkle;
    starInvR2[i] = 1 / (s.size * s.size);
  }

  // Acoustic petal modulation strength
  const waveAmp = isActive
    ? 0.022 + energy * 0.055
    : isThinking
    ? 0.018
    : 0.008;

  const invSubW = 1 / subW;
  const invSubH = 1 / subH;

  // Pass 1: Evaluate continuous optical density field at 2x4 subpixel resolution
  for (let sy = 0; sy < subH; sy++) {
    const v = (sy + 0.5) * invSubH;
    const dyBase = (v - centerY) * 2 * aspect;
    const rowOff = sy * subW;

    for (let sx = 0; sx < subW; sx++) {
      const u = (sx + 0.5) * invSubW;
      const dxBase = (u - centerX) * 2;

      const r = Math.hypot(dxBase, dyBase);

      // Fast outer vignette fade so the astrolabe dissolves softly into obsidian edges
      const edgeFade =
        smoothstep(0.0, 0.14, u) *
        smoothstep(1.0, 0.86, u) *
        smoothstep(0.0, 0.15, v) *
        smoothstep(1.0, 0.85, v);
      const radialOuterFade = 1 - smoothstep(0.76, 1.04, r);
      const portraitCutout = smoothstep(innerClearance, innerClearance + 0.11, r);
      const envelope = edgeFade * radialOuterFade * portraitCutout;

      if (envelope <= 0.008) {
        subLum[rowOff + sx] = 0;
        continue;
      }

      const theta = Math.atan2(dyBase, dxBase);
      let lum = 0;

      // 1. Inner Acoustic Harmonic Ring (responds organically to speech/listening bands)
      const rx1 = dxBase * cosTiltA + dyBase * sinTiltA;
      const ry1 = (-dxBase * sinTiltA + dyBase * cosTiltA) / ellipYInner;
      const r1 = Math.hypot(rx1, ry1);
      const ang1 = Math.atan2(ry1, rx1);

      const harmonic =
        Math.sin(ang1 * 3 + innerRot * 1.4) * (0.45 + band0 * 0.55) +
        Math.cos(ang1 * 5 - innerRot * 1.9) * (0.35 + band1 * 0.65) +
        Math.sin(ang1 * 8 + innerRot * 2.6) * (0.20 + band2 * 0.80);
      const targetR1 = 0.44 + harmonic * waveAmp * 0.55;
      const dist1 = Math.abs(r1 - targetR1);
      if (dist1 < 0.048) {
        const core = Math.exp(-(dist1 * dist1) / 0.00024);
        const aura = Math.exp(-(dist1 * dist1) / 0.0014) * (0.22 + activeBoost * 0.25);
        // Subtle directional luminous arc shimmer
        const shimmer = 0.72 + 0.28 * Math.cos(ang1 - innerRot * 2.2);
        lum += (core * 0.88 + aura) * shimmer;
      }

      // Secondary ghost acoustic harmonic filament when voice is active
      if (isActive || isThinking) {
        const targetR1Ghost =
          0.44 - harmonic * waveAmp * 0.38 + Math.cos(ang1 * 4 + t * 2.2) * (0.012 + band3 * 0.02);
        const distGhost = Math.abs(r1 - targetR1Ghost);
        if (distGhost < 0.028) {
          lum += Math.exp(-(distGhost * distGhost) / 0.00018) * (0.34 + energy * 0.36);
        }
      }

      // 2. Main Meridian Astrolabe Ring with 24 Precision Astronomical Ticks & Cardinal Verniers
      const rx2 = dxBase * cosTiltB + dyBase * sinTiltB;
      const ry2 = (-dxBase * sinTiltB + dyBase * cosTiltB) / ellipYMid;
      const r2 = Math.hypot(rx2, ry2);
      const ang2 = Math.atan2(ry2, rx2) - midRot;
      const dist2 = Math.abs(r2 - 0.61);

      if (dist2 < 0.052) {
        // Fine hairline track
        const track = Math.exp(-(dist2 * dist2) / 0.00012) * 0.62;
        // 24 subtle degree ticks around the meridian
        const tickWave = Math.abs(Math.cos(ang2 * 12));
        const tickMask = smoothstep(0.955, 0.996, tickWave);
        const tickSpan = Math.exp(-(dist2 * dist2) / 0.00068);
        // 4 cardinal vernier accents
        const cardinalWave = Math.abs(Math.cos(ang2 * 2));
        const cardinalMask = smoothstep(0.985, 0.999, cardinalWave);
        const cardinalSpan = Math.exp(-(dist2 * dist2) / 0.00145);

        lum += track + tickMask * tickSpan * 0.48 + cardinalMask * cardinalSpan * 0.56;
      }

      // 3. Outer Celestial Dashed Track (delicate architectural framing)
      const r3 = Math.hypot(dxBase, dyBase / ellipYOuter);
      const ang3 = Math.atan2(dyBase / ellipYOuter, dxBase) - outerRot;
      const dist3 = Math.abs(r3 - 0.77);
      if (dist3 < 0.026) {
        const dash = smoothstep(-0.15, 0.35, Math.sin(ang3 * 36));
        const arcAccent = 0.45 + 0.55 * smoothstep(0.1, 0.95, Math.cos(ang3 * 2 + 0.6));
        lum += Math.exp(-(dist3 * dist3) / 0.00011) * 0.38 * dash * arcAccent;
      }

      // 4. Subtle Equatorial Meridian Cross-Ticks (4 quiet outer compass hairlines)
      if (r > 0.66 && r < 0.83) {
        const axisDist = Math.min(Math.abs(dxBase), Math.abs(dyBase));
        if (axisDist < 0.012) {
          const axisEnv = Math.exp(-(axisDist * axisDist) / 0.000032);
          const spanEnv = smoothstep(0.66, 0.71, r) * smoothstep(0.83, 0.77, r);
          lum += axisEnv * spanEnv * 0.36;
        }
      }

      // 5. Three Orbiting Satellite Nodes + Luminous Comets
      const dSat1 = (dxBase - sat1X) * (dxBase - sat1X) + (dyBase - sat1Y) * (dyBase - sat1Y);
      if (dSat1 < 0.0024) {
        lum += Math.exp(-dSat1 / 0.00028) * (0.95 + activeBoost * 0.25);
      }
      const dSat2 = (dxBase - sat2X) * (dxBase - sat2X) + (dyBase - sat2Y) * (dyBase - sat2Y);
      if (dSat2 < 0.0020) {
        lum += Math.exp(-dSat2 / 0.00022) * 0.88;
      }
      const dSat3 = (dxBase - sat3X) * (dxBase - sat3X) + (dyBase - sat3Y) * (dyBase - sat3Y);
      if (dSat3 < 0.0016) {
        lum += Math.exp(-dSat3 / 0.00018) * 0.74;
      }

      // 6. Soft Orbiting Comet Arc behind Satellite 1 (on inner ring)
      if (dist1 < 0.022) {
        let deltaA = sat1Angle - ang1;
        // Wrap to [0, 2*PI)
        deltaA = ((deltaA % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
        if (deltaA > 0 && deltaA < 0.72) {
          const tail = (1 - deltaA / 0.72);
          lum += tail * tail * Math.exp(-(dist1 * dist1) / 0.00014) * 0.54;
        }
      }

      // 7. Far-field Celestial Starlight Dust (deterministic micro-pinpoints)
      if (r > 0.45 && r < 0.96) {
        for (let i = 0; i < starCount; i++) {
          const dxs = dxBase - starXs[i];
          if (dxs > 0.032 || dxs < -0.032) continue;
          const dys = dyBase - starYs[i];
          if (dys > 0.032 || dys < -0.032) continue;
          const d2 = dxs * dxs + dys * dys;
          const norm2 = d2 * starInvR2[i];
          if (norm2 < 2.2) {
            lum += Math.exp(-norm2 * 1.4) * starInt[i] * 0.65;
          }
        }
      }

      // Subtle radial breathing sheen during active voice
      if (isActive && r > 0.34 && r < 0.56) {
        const pulse = Math.exp(-((r - 0.44) * (r - 0.44)) / 0.0065);
        lum += pulse * energy * 0.14 * (0.65 + 0.35 * Math.cos(theta * 2 - t * 1.8));
      }

      const finalVal = clamp01(lum * envelope);
      subLum[rowOff + sx] = finalVal <= 0.01 ? 0 : Math.min(255, Math.round(finalVal * 255));
    }
  }

  // Pass 2: 16x16 Void-and-Cluster Blue-Noise Thresholding into Unicode Braille Cells (U+2800..U+28FF)
  const bitLUT0 = 0x01;
  const bitLUT1 = 0x08;
  const bitLUT2 = 0x02;
  const bitLUT3 = 0x10;
  const bitLUT4 = 0x04;
  const bitLUT5 = 0x20;
  const bitLUT6 = 0x40;
  const bitLUT7 = 0x80;

  for (let r = 0; r < rows; r++) {
    const sy0 = r << 2;
    const sy1 = sy0 + 1;
    const sy2 = sy0 + 2;
    const sy3 = sy0 + 3;

    const rOff0 = sy0 * subW;
    const rOff1 = sy1 * subW;
    const rOff2 = sy2 * subW;
    const rOff3 = sy3 * subW;

    const bnRow0 = (sy0 & 15) << 4;
    const bnRow1 = (sy1 & 15) << 4;
    const bnRow2 = (sy2 & 15) << 4;
    const bnRow3 = (sy3 & 15) << 4;

    const cellRowOff = r * cols;

    for (let c = 0; c < cols; c++) {
      const sx0 = c << 1;
      const sx1 = sx0 + 1;
      const bnCol0 = sx0 & 15;
      const bnCol1 = sx1 & 15;

      const l0 = subLum[rOff0 + sx0];
      const l1 = subLum[rOff0 + sx1];
      const l2 = subLum[rOff1 + sx0];
      const l3 = subLum[rOff1 + sx1];
      const l4 = subLum[rOff2 + sx0];
      const l5 = subLum[rOff2 + sx1];
      const l6 = subLum[rOff3 + sx0];
      const l7 = subLum[rOff3 + sx1];

      const maxL = Math.max(l0, l1, l2, l3, l4, l5, l6, l7);
      if (maxL < 14) {
        rowCodes[c] = 0x2800;
        cells[cellRowOff + c] = 0;
        continue;
      }

      let bits = 0;
      const inv255 = 1 / 255;

      if (l0 * inv255 > BLUE_NOISE_16X16_THRESH[bnRow0 + bnCol0]) bits |= bitLUT0;
      if (l1 * inv255 > BLUE_NOISE_16X16_THRESH[bnRow0 + bnCol1]) bits |= bitLUT1;
      if (l2 * inv255 > BLUE_NOISE_16X16_THRESH[bnRow1 + bnCol0]) bits |= bitLUT2;
      if (l3 * inv255 > BLUE_NOISE_16X16_THRESH[bnRow1 + bnCol1]) bits |= bitLUT3;
      if (l4 * inv255 > BLUE_NOISE_16X16_THRESH[bnRow2 + bnCol0]) bits |= bitLUT4;
      if (l5 * inv255 > BLUE_NOISE_16X16_THRESH[bnRow2 + bnCol1]) bits |= bitLUT5;
      if (l6 * inv255 > BLUE_NOISE_16X16_THRESH[bnRow3 + bnCol0]) bits |= bitLUT6;
      if (l7 * inv255 > BLUE_NOISE_16X16_THRESH[bnRow3 + bnCol1]) bits |= bitLUT7;

      rowCodes[c] = 0x2800 | bits;
      cells[cellRowOff + c] = maxL;
    }
    lines[r] = String.fromCharCode(...rowCodes);
  }

  return {
    cols,
    rows,
    lines,
    cells,
    subLum,
  };
}
