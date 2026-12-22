import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildPortraitBankFromSpriteSheet,
  buildPortraitSourceFromRgba,
  createPortraitAnimator,
  evaluateNaturalBlinkCurve,
  renderHalftonePortrait,
  resolveReferencePoseBlend,
  samplePortraitLuminance,
  type PortraitParams,
  type PortraitSourceField,
} from './asciiPortraitEngine';

const BASE: PortraitParams = {
  cols: 54,
  rows: 28,
  time: 1.0,
  mood: 'happy',
  viseme: 'closed',
  eyeState: 'open',
  energy: 0.2,
  isSpeaking: false,
  isListening: true,
  style: 'braille',
};

test('renderHalftonePortrait outputs exact dimensions and non-empty monochrome braille halftone grid', () => {
  const frame = renderHalftonePortrait(BASE);
  assert.equal(frame.lines.length, BASE.rows);
  for (const line of frame.lines) {
    assert.equal(line.length, BASE.cols);
  }
  const lit = frame.lines.join('').replace(/\s/g, '');
  assert.ok(lit.length > 250, 'Expected shaded halftone portrait glyphs');
  assert.ok(
    frame.lines.some((l) => /[\u2800-\u28FF]/.test(l)),
    'Expected Unicode braille glyphs'
  );
});

test('renderHalftonePortrait responds to mouth visemes and eye blinks for live audio lip-sync', () => {
  const closed = renderHalftonePortrait({ ...BASE, viseme: 'closed', isSpeaking: false, energy: 0 });
  const wide = renderHalftonePortrait({ ...BASE, viseme: 'wide', isSpeaking: true, energy: 0.9 });
  assert.notEqual(
    closed.lines.join('\n'),
    wide.lines.join('\n'),
    'Expected visible character difference when mouth opens wide for speech'
  );

  const openEye = samplePortraitLuminance(-0.18, -0.06, { ...BASE, eyeState: 'open' });
  const blinkEye = samplePortraitLuminance(-0.18, -0.06, { ...BASE, eyeState: 'blink' });
  assert.notEqual(openEye, blinkEye, 'Expected eye region luminance to respond to blink state');
});

test('buildPortraitSourceFromRgba isolates exterior space from enclosed interior skin and animates mouth/eyes/head-turns', () => {
  const size = 40;
  const rgba = new Uint8ClampedArray(size * size * 4);
  // Draw an enclosed black-ink ring around interior face region [8..32] x [8..32]
  for (let y = 8; y <= 32; y++) {
    for (let x = 8; x <= 32; x++) {
      const onBorder = x === 8 || x === 32 || y === 8 || y === 32;
      if (onBorder) {
        const idx = (y * size + x) * 4;
        rgba[idx + 3] = 255; // opaque black ink [0,0,0,255]
      }
    }
  }

  const field = buildPortraitSourceFromRgba(rgba, size, size);
  assert.equal(field.baseLum[1 * size + 1], 0, 'Exterior transparent corner must stay dark (0)');
  assert.ok(
    field.baseLum[20 * size + 12] > 0.5,
    'Enclosed transparent face interior should receive luminous studio shading'
  );
  assert.ok(
    field.baseLum[8 * size + 20] > 0.2,
    'Outer black-ink silhouette border should carry subtle rim separation'
  );

  const closedBraille = renderHalftonePortrait({
    ...BASE,
    style: 'braille',
    sourceField: field,
    viseme: 'closed',
    eyeState: 'open',
  });
  const talkingBlinkBraille = renderHalftonePortrait({
    ...BASE,
    style: 'braille',
    sourceField: field,
    viseme: 'wide',
    eyeState: 'blink',
    isSpeaking: true,
    energy: 0.9,
  });

  assert.notEqual(
    closedBraille.lines.join('\n'),
    talkingBlinkBraille.lines.join('\n'),
    'Reference-backed sourceField should animate when mouth viseme and eyeState change'
  );

  // Verify 2.5D headYaw and headPitch turning changes rendered Braille grid distinctly
  const baseMotion = createPortraitAnimator().step(
    {
      time: 0.4,
      mood: 'neutral',
      viseme: 'closed',
      eyeState: 'open',
      energy: 0.1,
      isSpeaking: false,
      isListening: false,
    },
    0.016
  );

  const turnedLeft = renderHalftonePortrait({
    ...BASE,
    sourceField: field,
    motion: { ...baseMotion, headYaw: -0.3, headPitch: -0.14 },
  });
  const turnedRight = renderHalftonePortrait({
    ...BASE,
    sourceField: field,
    motion: { ...baseMotion, headYaw: 0.3, headPitch: 0.14 },
  });
  assert.notEqual(
    turnedLeft.lines.join('\n'),
    turnedRight.lines.join('\n'),
    '2.5D headYaw/headPitch turns must visibly shift rendered portrait perspective'
  );
});

test('buildPortraitSourceFromRgba lifts face mid-tones and rims dark hair silhouettes for legible halftone', () => {
  const size = 64;
  const rgba = new Uint8ClampedArray(size * size * 4);
  // Opaque black-ink hair mass (cols 6..22) joined to a white face (cols 22..58), rows 10..54.
  for (let y = 10; y < 54; y++) {
    for (let x = 6; x < 22; x++) {
      const i = (y * size + x) * 4;
      rgba[i + 3] = 255; // opaque black ink [0,0,0,255]
    }
    for (let x = 22; x < 58; x++) {
      const i = (y * size + x) * 4;
      rgba[i] = 255;
      rgba[i + 1] = 255;
      rgba[i + 2] = 255;
      rgba[i + 3] = 255; // opaque white face
    }
  }
  // Opaque black ink lash/eye bar inside the eye band (cols 26..30, rows 26..28).
  for (let y = 26; y <= 28; y++) {
    for (let x = 26; x <= 30; x++) {
      const i = (y * size + x) * 4;
      rgba[i] = 0;
      rgba[i + 1] = 0;
      rgba[i + 2] = 0;
      rgba[i + 3] = 255;
    }
  }

  const field = buildPortraitSourceFromRgba(rgba, size, size);
  const at = (x: number, y: number) => field.baseLum[y * size + x];

  // Face mid-tone on the shadowed far cheek stays bright after the lift (was ~0.26 before).
  assert.ok(at(54, 30) > 0.42, `far cheek mid-tone should stay bright, got ${at(54, 30)}`);
  // Hair silhouette carries a rim-light band along the outer edge, while the hair interior stays dark ink.
  assert.ok(at(7, 30) > 0.4, `hair rim band should be lit, got ${at(7, 30)}`);
  assert.ok(at(14, 30) < 0.12, `hair interior should stay dark ink, got ${at(14, 30)}`);
  // Ink features (eye/lash bar) carve crisp negative space inside the bright face.
  assert.ok(at(28, 27) < 0.16, `ink bar should stay dark inside the face, got ${at(28, 27)}`);
  assert.ok(at(28, 21) > 0.42, `face above the ink bar stays bright, got ${at(28, 21)}`);
});

test('createPortraitAnimator smoothly interpolates visemes, blinks, head turns, lookTarget, and hair follow-through', () => {
  const anim = createPortraitAnimator();
  const m1 = anim.step(
    {
      time: 0.0,
      mood: 'neutral',
      viseme: 'closed',
      eyeState: 'open',
      energy: 0.05,
      isSpeaking: false,
      isListening: false,
    },
    0.016
  );
  const m2 = anim.step(
    {
      time: 0.016,
      mood: 'speaking',
      viseme: 'wide',
      eyeState: 'blink',
      energy: 0.95,
      isSpeaking: true,
      isListening: false,
    },
    0.016
  );

  // Smooth spring-damper should not teleport instantly to 1.0 in a single 16ms frame
  assert.ok(m2.blink > m1.blink && m2.blink < 0.9, `Expected smooth blink ramp, got ${m2.blink}`);
  assert.ok(m2.mouthOpen > m1.mouthOpen && m2.mouthOpen < 0.8, `Expected smooth mouth open ramp, got ${m2.mouthOpen}`);

  // Pointer lookTarget steering should pull headYaw, headPitch, and gaze toward cursor
  const lookAnimLeft = createPortraitAnimator();
  const lookAnimRight = createPortraitAnimator();
  let leftState = m1;
  let rightState = m1;
  for (let i = 0; i < 20; i++) {
    leftState = lookAnimLeft.step(
      {
        time: i * 0.016,
        mood: 'neutral',
        viseme: 'closed',
        eyeState: 'open',
        energy: 0.1,
        isSpeaking: false,
        isListening: false,
      },
      0.016,
      false,
      { x: -0.9, y: -0.8 }
    );
    rightState = lookAnimRight.step(
      {
        time: i * 0.016,
        mood: 'neutral',
        viseme: 'closed',
        eyeState: 'open',
        energy: 0.1,
        isSpeaking: false,
        isListening: false,
      },
      0.016,
      false,
      { x: 0.9, y: 0.8 }
    );
  }
  assert.ok(leftState.headYaw < 0 && rightState.headYaw > 0, 'lookTarget x should steer headYaw left/right');
  assert.ok(leftState.headPitch < 0 && rightState.headPitch > 0, 'lookTarget y should steer headPitch up/down');
  assert.ok(leftState.gazeX < rightState.gazeX, 'lookTarget x should steer eye gaze');

  const reduced = createPortraitAnimator().step(
    {
      time: 0.5,
      mood: 'speaking',
      viseme: 'wide',
      eyeState: 'open',
      energy: 0.8,
      isSpeaking: true,
      isListening: false,
    },
    0.016,
    true
  );
  assert.equal(reduced.hairLagX, 0, 'Reduced motion should zero out secondary hair lag');
});

test('4-stage Talking Sequence and 3-stage Blinking Sequence produce distinct reference-backed Braille frames', () => {
  const size = 60;
  const rgba = new Uint8ClampedArray(size * size * 4);
  for (let y = 10; y <= 50; y++) {
    for (let x = 10; x <= 50; x++) {
      const onBorder = x === 10 || x === 50 || y === 10 || y === 50;
      if (onBorder) {
        const idx = (y * size + x) * 4;
        rgba[idx + 3] = 255;
      }
    }
  }
  const field = buildPortraitSourceFromRgba(rgba, size, size);

  const talkClosed = renderHalftonePortrait({ ...BASE, sourceField: field, viseme: 'closed', isSpeaking: false, energy: 0 }).lines.join('\n');
  const talkSmall = renderHalftonePortrait({ ...BASE, sourceField: field, viseme: 'small', isSpeaking: true, energy: 0.4 }).lines.join('\n');
  const talkRound = renderHalftonePortrait({ ...BASE, sourceField: field, viseme: 'round', isSpeaking: true, energy: 0.7 }).lines.join('\n');
  const talkWide = renderHalftonePortrait({ ...BASE, sourceField: field, viseme: 'wide', isSpeaking: true, energy: 0.9 }).lines.join('\n');

  assert.notEqual(talkClosed, talkSmall, 'Closed vs slightly open (A/H) must render differently');
  assert.notEqual(talkSmall, talkRound, 'Slightly open (A/H) vs round (O/Oh) must render differently');
  assert.notEqual(talkRound, talkWide, 'Round (O/Oh) vs wide (E/I) must render differently');

  const blinkOpen = renderHalftonePortrait({ ...BASE, sourceField: field, eyeState: 'open' }).lines.join('\n');
  const blinkHalf = renderHalftonePortrait({ ...BASE, sourceField: field, eyeState: 'half' }).lines.join('\n');
  const blinkClosed = renderHalftonePortrait({ ...BASE, sourceField: field, eyeState: 'blink' }).lines.join('\n');

  assert.notEqual(blinkOpen, blinkHalf, 'Natural open vs half-closed eyes must render differently');
  assert.notEqual(blinkHalf, blinkClosed, 'Half-closed vs closed eyes must render differently');
});

test('10-panel talking reference visemes render distinctly and animator damps jaw/teeth/tongue/lip states', () => {
  const size = 96;
  const rgba = new Uint8ClampedArray(size * size * 4);
  for (let y = 16; y <= 80; y++) {
    for (let x = 16; x <= 80; x++) {
      if (x === 16 || x === 80 || y === 16 || y === 80) {
        const idx = (y * size + x) * 4;
        rgba[idx + 3] = 255;
      }
    }
  }
  const field = buildPortraitSourceFromRgba(rgba, size, size);

  const specs: Array<{ viseme: PortraitParams['viseme']; energy: number }> = [
    { viseme: 'closed', energy: 0.08 },
    { viseme: 'small', energy: 0.36 },
    { viseme: 'wide', energy: 0.92 },
    { viseme: 'round', energy: 0.72 },
    { viseme: 'round', energy: 0.25 },
    { viseme: 'ee', energy: 0.68 },
    { viseme: 'lth', energy: 0.56 },
    { viseme: 'fv', energy: 0.44 },
    { viseme: 'rest', energy: 0.12 },
    { viseme: 'mbp', energy: 0.22 },
  ];
  const outputs = new Set(
    specs.map((s) =>
      renderHalftonePortrait({
        cols: 92,
        rows: 42,
        time: 0.4,
        mood: 'speaking',
        viseme: s.viseme,
        eyeState: 'open',
        energy: s.energy,
        isSpeaking: s.viseme !== 'closed' && s.viseme !== 'rest',
        isListening: false,
        style: 'braille',
        sourceField: field,
      }).lines.join('\n')
    )
  );
  assert.equal(outputs.size, 10, 'All 10 talking reference panels (including Oh vs Oo) must render uniquely');

  const anim = createPortraitAnimator();
  const sClosed = anim.step(
    { time: 0, mood: 'neutral', viseme: 'closed', eyeState: 'open', energy: 0.05, isSpeaking: false, isListening: false },
    0.016
  );
  const sWide = anim.step(
    { time: 0.1, mood: 'speaking', viseme: 'wide', eyeState: 'open', energy: 0.9, isSpeaking: true, isListening: false },
    0.05
  );
  assert.ok(sWide.jawDrop > sClosed.jawDrop, 'Wide Open (A/Ha) should articulate jawDrop');
  assert.ok(sWide.teethTop > sClosed.teethTop, 'Wide Open (A/Ha) should reveal upper teeth');
  assert.ok(sWide.tongueShow > sClosed.tongueShow, 'Wide Open (A/Ha) should engage floor tongue');

  const sFv = anim.step(
    { time: 0.2, mood: 'speaking', viseme: 'fv', eyeState: 'open', energy: 0.45, isSpeaking: true, isListening: false },
    0.05
  );
  assert.ok(sFv.lipBite > 0.2, 'F/V should engage labiodental lipBite channel');

  const sMbp = anim.step(
    { time: 0.3, mood: 'speaking', viseme: 'mbp', eyeState: 'open', energy: 0.25, isSpeaking: true, isListening: false },
    0.05
  );
  assert.ok(sMbp.lipPress > 0.2, 'M/B/P should engage bilabial lipPress channel');
});

test('createPortraitAnimator prevents 1-frame mouth teleportation and produces fixation saccade dwells', () => {
  const anim = createPortraitAnimator();
  const dt = 1 / 30;
  const mouthOpens: number[] = [];
  const gazeXSeries: number[] = [];

  for (let i = 0; i < 90; i++) {
    const t = i * dt;
    const isSpeaking = i >= 10 && i < 60;
    const st = anim.step(
      {
        time: t,
        mood: isSpeaking ? 'speaking' : 'neutral',
        viseme: isSpeaking ? (i % 4 === 0 ? 'wide' : i % 4 === 1 ? 'ee' : 'round') : 'closed',
        eyeState: 'open',
        energy: isSpeaking ? 0.88 : 0.08,
        isSpeaking,
        isListening: false,
      },
      dt
    );
    mouthOpens.push(st.mouthOpen);
    if (!isSpeaking) gazeXSeries.push(st.gazeX);
  }

  let maxMouthJump = 0;
  for (let i = 1; i < mouthOpens.length; i++) {
    maxMouthJump = Math.max(maxMouthJump, Math.abs(mouthOpens[i] - mouthOpens[i - 1]));
  }
  assert.ok(maxMouthJump < 0.26, `Expected 2nd-order damped mouthOpen without teleport spikes, got ${maxMouthJump}`);
  assert.ok(gazeXSeries.some((g) => Math.abs(g) > 0.05), 'Expected subtle eye saccade motion during idle');
});

test('buildPortraitBankFromSpriteSheet extracts 12 aligned panels, strips corner labels, and renders distinct talking states', () => {
  const w = 160;
  const h = 120;
  const rgba = new Uint8ClampedArray(w * h * 4);
  // Fill pure white sheet background
  for (let i = 0; i < w * h; i++) {
    rgba[i * 4] = 255;
    rgba[i * 4 + 1] = 255;
    rgba[i * 4 + 2] = 255;
    rgba[i * 4 + 3] = 255;
  }
  // Draw 4x3 gray dividers
  const vDivs = [40, 80, 120];
  const hDivs = [40, 80];
  for (const vx of vDivs) {
    for (let y = 0; y < h; y++) {
      const idx = (y * w + vx) * 4;
      rgba[idx] = 170; rgba[idx + 1] = 170; rgba[idx + 2] = 170;
    }
  }
  for (const hy of hDivs) {
    for (let x = 0; x < w; x++) {
      const idx = (hy * w + x) * 4;
      rgba[idx] = 170; rgba[idx + 1] = 170; rgba[idx + 2] = 170;
    }
  }
  // Populate each of 12 panels with a silhouette circle + panel-specific mouth/eye mark + corner label dot
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 4; c++) {
      const panelIdx = r * 4 + c;
      const x0 = c * 40 + 2;
      const y0 = r * 40 + 2;
      // Corner label ink dot at (x0+3, y0+3) + anti-aliased gray halo ring (lum ~215) inside label box
      for (let dy = 1; dy <= 5; dy++) {
        for (let dx = 1; dx <= 5; dx++) {
          const idx = ((y0 + dy) * w + (x0 + dx)) * 4;
          const isCore = dy >= 2 && dy <= 4 && dx >= 2 && dx <= 4;
          const v = isCore ? 10 : 215;
          rgba[idx] = v; rgba[idx + 1] = v; rgba[idx + 2] = v;
        }
      }
      // Head outline ring centered in panel
      for (let dy = 6; dy <= 32; dy++) {
        for (let dx = 10; dx <= 30; dx++) {
          const dist = Math.hypot(dx - 20, dy - 18);
          const isOutline = Math.abs(dist - 10) < 1.3;
          const isMouthMark = dy >= 22 && dy <= 22 + Math.floor(panelIdx / 3) && Math.abs(dx - 20) <= (panelIdx % 4) + 1;
          if (isOutline || isMouthMark) {
            const idx = ((y0 + dy) * w + (x0 + dx)) * 4;
            rgba[idx] = 0; rgba[idx + 1] = 0; rgba[idx + 2] = 0;
          }
        }
      }
    }
  }

  const bank = buildPortraitBankFromSpriteSheet(rgba, w, h, 80);
  assert.equal(bank.length, 12, 'Expected 12 extracted poses from 4x3 sprite sheet');
  // Exterior corner + anti-aliased label ring of panel 0 should remain transparent/dark (0)
  for (let py = 0; py < 12; py++) {
    for (let px = 0; px < 14; px++) {
      assert.equal(bank[0].baseLum[py * 80 + px], 0, `Expected label/halo pixel (${px},${py}) to be cleared`);
    }
  }

  const anim = createPortraitAnimator();
  const closedMotion = anim.step(
    { time: 0, mood: 'neutral', viseme: 'closed', eyeState: 'open', energy: 0.05, isSpeaking: false, isListening: false },
    0.05
  );
  const wideMotion = anim.step(
    { time: 0.2, mood: 'speaking', viseme: 'wide', eyeState: 'open', energy: 0.92, isSpeaking: true, isListening: false },
    0.06
  );
  const roundMotion = anim.step(
    { time: 0.3, mood: 'speaking', viseme: 'round', eyeState: 'open', energy: 0.72, isSpeaking: true, isListening: false },
    0.06
  );
  const blinkMotion = anim.step(
    { time: 0.4, mood: 'neutral', viseme: 'closed', eyeState: 'blink', energy: 0.05, isSpeaking: false, isListening: false },
    0.06
  );

  const poseClosed = resolveReferencePoseBlend(closedMotion, 'closed', 'neutral', false);
  const poseWide = resolveReferencePoseBlend(wideMotion, 'wide', 'speaking', true);
  const poseRound = resolveReferencePoseBlend(roundMotion, 'round', 'speaking', true);
  const poseBlink = resolveReferencePoseBlend(blinkMotion, 'closed', 'neutral', false);

  assert.equal(poseClosed.mouthIndexA, 0, 'Idle closed should anchor on panel 01 (index 0)');
  assert.ok(poseWide.mouthIndexB === 3 || poseWide.mouthIndexA === 2, 'Wide speech should target open reference panels 03/04');
  assert.equal(poseRound.mouthIndexB, 7, 'Rounded O/Oo should target reference panel 08 (index 7)');
  assert.ok(poseBlink.eyeBlend > 0.2 && (poseBlink.eyeIndex === 5 || poseBlink.eyeIndex === 6 || poseBlink.eyeIndex === 10), 'Blink should blend dedicated blink panels (06/07/11)');

  const frameClosed = renderHalftonePortrait({
    ...BASE,
    spriteBank: bank,
    motion: closedMotion,
    viseme: 'closed',
    isSpeaking: false,
  }).lines.join('\n');

  const frameWide = renderHalftonePortrait({
    ...BASE,
    spriteBank: bank,
    motion: wideMotion,
    viseme: 'wide',
    isSpeaking: true,
    energy: 0.9,
  }).lines.join('\n');

  assert.notEqual(frameClosed, frameWide, 'Expected sprite-bank closed vs speaking frames to differ');
});

test('createPortraitAnimator triggerImpulse adds tactile nod/brow bounce and idle cadence produces natural blinks', () => {
  const anim = createPortraitAnimator();
  const base = anim.step(
    { time: 0.1, mood: 'neutral', viseme: 'closed', eyeState: 'open', energy: 0.08, isSpeaking: false, isListening: false },
    0.016
  );
  anim.triggerImpulse('tap');
  const tapped = anim.step(
    { time: 0.12, mood: 'neutral', viseme: 'closed', eyeState: 'open', energy: 0.08, isSpeaking: false, isListening: false },
    0.02
  );
  assert.ok(tapped.headPitch > base.headPitch + 0.005, 'Tap impulse should excite spring headPitch nod');
  assert.ok(Math.abs(tapped.browLift) > Math.abs(base.browLift), 'Tap impulse should excite browLift');

  const blinkAnim = createPortraitAnimator();
  let sawBlink = false;
  for (let i = 0; i < 200; i++) {
    const s = blinkAnim.step(
      { time: i * 0.03, mood: 'happy', viseme: 'closed', eyeState: 'open', energy: 0.08, isSpeaking: false, isListening: false },
      0.03
    );
    if (s.blink > 0.65) {
      sawBlink = true;
      break;
    }
  }
  assert.ok(sawBlink, 'Expected quasi-periodic idle cadence to produce natural blink over ~6s');
});

test('evaluateNaturalBlinkCurve produces full closed dwell, asymmetric close/open timing, and double-blinks', () => {
  const dt = 0.005;
  const samples: number[] = [];
  for (let i = 0; i <= 3200; i++) {
    samples.push(evaluateNaturalBlinkCurve(i * dt, 0, 4));
  }

  // Must dwell near 1.0 across multiple 5ms samples (closed eyes actually hold)
  const dwellCount = samples.filter((v) => v >= 0.99).length;
  assert.ok(dwellCount >= 12, `Expected >= 12 dwell samples at 5ms step, got ${dwellCount}`);

  // Extract first primary blink segment to verify closing is faster than opening
  const firstStart = samples.findIndex((v) => v > 0.01);
  assert.ok(firstStart >= 0, 'Expected a blink within 16s');
  let peakIdx = firstStart;
  while (peakIdx < samples.length && samples[peakIdx] < 0.99) peakIdx++;
  let dwellEnd = peakIdx;
  while (dwellEnd < samples.length && samples[dwellEnd] >= 0.99) dwellEnd++;
  let closeEnd = dwellEnd;
  while (closeEnd < samples.length && samples[closeEnd] > 0.01) closeEnd++;

  const closeSteps = peakIdx - firstStart;
  const openSteps = closeEnd - dwellEnd;
  assert.ok(
    openSteps > closeSteps * 1.3,
    `Expected asymmetric blink (opening ${openSteps} steps > closing ${closeSteps} steps)`
  );

  // Count distinct blink peaks over 16s (should include at least one double-blink pair)
  let peaks = 0;
  let inBlink = false;
  for (const v of samples) {
    if (!inBlink && v > 0.5) {
      peaks++;
      inBlink = true;
    } else if (inBlink && v < 0.1) {
      inBlink = false;
    }
  }
  assert.ok(peaks >= 4, `Expected multiple natural blinks including double-blink over 16s, got ${peaks}`);
});

test('resolveReferencePoseBlend avoids happy-mood half-lid ghosting and smoothly blends 3-stage blink without 0.64 snap', () => {
  const base = createPortraitAnimator().step(
    { time: 0, mood: 'happy', viseme: 'closed', eyeState: 'open', energy: 0.05, isSpeaking: false, isListening: false },
    0.016
  );

  const restHappy = resolveReferencePoseBlend({ ...base, blink: 0, squint: 0.34 }, 'closed', 'happy', false);
  assert.equal(restHappy.eyeHalfWeight, 0, 'Happy mood at rest must not ghost half-lid panel');
  assert.equal(restHappy.eyeClosedWeight, 0, 'Happy mood at rest must not ghost closed panel');

  const focusedRest = resolveReferencePoseBlend({ ...base, blink: 0, squint: 0.56 }, 'closed', 'focused', false);
  assert.ok(focusedRest.eyeHalfWeight > 0.25, 'Focused mood should retain subtle half-lid squint');

  // Continuity check across blink = 0.2 .. 1.0 (especially around 0.60..0.70)
  const b60 = resolveReferencePoseBlend({ ...base, blink: 0.60, squint: 0 }, 'closed', 'neutral', false);
  const b65 = resolveReferencePoseBlend({ ...base, blink: 0.65, squint: 0 }, 'closed', 'neutral', false);
  const b100 = resolveReferencePoseBlend({ ...base, blink: 1.0, squint: 0 }, 'closed', 'neutral', false);

  const total60 = b60.eyeHalfWeight + b60.eyeClosedWeight;
  const total65 = b65.eyeHalfWeight + b65.eyeClosedWeight;
  assert.ok(
    Math.abs(total65 - total60) < 0.15 && b65.eyeClosedWeight >= b60.eyeClosedWeight,
    `Expected continuous half->closed handoff across 0.60->0.65 (half=${b60.eyeHalfWeight}->${b65.eyeHalfWeight}, closed=${b60.eyeClosedWeight}->${b65.eyeClosedWeight})`
  );
  assert.ok(b100.eyeClosedWeight > 0.95 && b100.eyeHalfWeight < 0.05, 'Full blink should settle cleanly on closed eye panel');
});

test('sprite-bank focused half-lid & full blink preserve both eyes cleanly and bound rapid click impulses', () => {
  const size = 120;
  const makePanel = (drawEyeBand: (x: number, y: number) => { lum: number; ink: number }): PortraitSourceField => {
    const baseLum = new Float32Array(size * size);
    const inkMask = new Float32Array(size * size);
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const ax = x / (size - 1);
        const ay = y / (size - 1);
        const i = y * size + x;
        if (ax >= 0.14 && ax <= 0.60 && ay >= 0.30 && ay <= 0.80) {
          const { lum, ink } = drawEyeBand(ax, ay);
          baseLum[i] = lum;
          inkMask[i] = ink;
        }
      }
    }
    return { width: size, height: size, baseLum, inkMask };
  };

  const openPanel = makePanel((ax, ay) => {
    const inEyeL = Math.abs(ax - 0.245) < 0.035 && Math.abs(ay - 0.48) < 0.025;
    const inEyeR = Math.abs(ax - 0.415) < 0.045 && Math.abs(ay - 0.48) < 0.025;
    return inEyeL || inEyeR ? { lum: 0.03, ink: 0.95 } : { lum: 0.72, ink: 0.02 };
  });
  const halfPanel = makePanel((ax, ay) => {
    // Artist half-lid: upper eyelid skin (0.44..0.48), crisp dark half-closed iris/lid (0.485..0.52)
    const inHalfL = Math.abs(ax - 0.245) < 0.035 && ay >= 0.485 && ay <= 0.52;
    const inHalfR = Math.abs(ax - 0.415) < 0.045 && ay >= 0.485 && ay <= 0.52;
    return inHalfL || inHalfR ? { lum: 0.03, ink: 0.95 } : { lum: 0.72, ink: 0.02 };
  });
  const closedPanel = makePanel((ax, ay) => {
    // Artist closed eye: smooth eyelid skin above 0.525, dark bowed eyelash at 0.525..0.550
    const inLashL = Math.abs(ax - 0.245) < 0.035 && ay >= 0.525 && ay <= 0.550;
    const inLashR = Math.abs(ax - 0.415) < 0.048 && ay >= 0.525 && ay <= 0.550;
    return inLashL || inLashR ? { lum: 0.02, ink: 0.96 } : { lum: 0.72, ink: 0.02 };
  });

  const bank: PortraitSourceField[] = Array.from({ length: 12 }, (_, idx) => {
    if (idx === 4 || idx === 6) return halfPanel;
    if (idx === 5 || idx === 10) return closedPanel;
    return openPanel;
  });

  const anim = createPortraitAnimator();
  const baseMotion = anim.step(
    { time: 0.1, mood: 'neutral', viseme: 'closed', eyeState: 'open', energy: 0.08, isSpeaking: false, isListening: false },
    0.016
  );

  const focusedFrame = renderHalftonePortrait({
    cols: 80,
    rows: 40,
    time: 0.1,
    mood: 'focused',
    viseme: 'closed',
    eyeState: 'half',
    energy: 0.08,
    isSpeaking: false,
    isListening: false,
    spriteBank: bank,
    motion: { ...baseMotion, blink: 0.46, squint: 0.56, headYaw: 0, headPitch: 0, headTilt: 0 },
  });

  const closedFrame = renderHalftonePortrait({
    cols: 80,
    rows: 40,
    time: 0.1,
    mood: 'neutral',
    viseme: 'closed',
    eyeState: 'blink',
    energy: 0.08,
    isSpeaking: false,
    isListening: false,
    spriteBank: bank,
    motion: { ...baseMotion, blink: 1.0, squint: 0, headYaw: 0, headPitch: 0, headTilt: 0 },
  });

  const minBrightnessInBox = (frame: ReturnType<typeof renderHalftonePortrait>, c0: number, c1: number, r0: number, r1: number) => {
    let minVal = 255;
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        minVal = Math.min(minVal, frame.cells[r * frame.cols + c]);
      }
    }
    return minVal;
  };

  // Both eye sockets in focused half-lid frame must retain dark eye ink (not wiped to uniform ~184 skin brightness)
  const focusedLeftMin = minBrightnessInBox(focusedFrame, 16, 25, 17, 23);
  const focusedRightMin = minBrightnessInBox(focusedFrame, 28, 39, 17, 23);
  assert.ok(focusedLeftMin < 90, `Expected crisp dark left half-lid in focused mode, got min=${focusedLeftMin}`);
  assert.ok(focusedRightMin < 90, `Expected crisp dark right half-lid in focused mode, got min=${focusedRightMin}`);

  // Closed eyelash arc at ay=0.525..0.550 must not be clipped by eyMask
  const closedLeftMin = minBrightnessInBox(closedFrame, 16, 25, 19, 25);
  const closedRightMin = minBrightnessInBox(closedFrame, 28, 39, 19, 25);
  assert.ok(closedLeftMin < 90, `Expected crisp dark left closed eyelash, got min=${closedLeftMin}`);
  assert.ok(closedRightMin < 90, `Expected crisp dark right closed eyelash, got min=${closedRightMin}`);

  // Focused mood must still blink closed naturally rather than staying frozen
  const focusedAnim = createPortraitAnimator();
  let sawFocusedBlink = false;
  for (let i = 0; i < 200; i++) {
    const s = focusedAnim.step(
      { time: i * 0.03, mood: 'focused', viseme: 'closed', eyeState: 'half', energy: 0.08, isSpeaking: false, isListening: false },
      0.03
    );
    if (s.blink > 0.90) {
      sawFocusedBlink = true;
      break;
    }
  }
  assert.ok(sawFocusedBlink, 'Expected focused mood to still perform full natural blinks');

  // Rapid repeated clicks must clamp impulse velocity without runaway pitch whipping
  const clickAnim = createPortraitAnimator();
  for (let i = 0; i < 6; i++) {
    clickAnim.triggerImpulse('tap');
    clickAnim.triggerImpulse('mood');
  }
  const afterClicks = clickAnim.step(
    { time: 0.1, mood: 'focused', viseme: 'closed', eyeState: 'half', energy: 0.08, isSpeaking: false, isListening: false },
    0.05
  );
  assert.ok(afterClicks.headPitch < 0.20, `Expected bounded headPitch after rapid clicks, got ${afterClicks.headPitch}`);
});

test('reference-backed portrait feathers lower/right edges and renders speaking acoustic halo outside silhouette', () => {
  const size = 96;
  const rgba = new Uint8ClampedArray(size * size * 4);
  // Solid white box spanning into lower-right boundary [16..94] x [16..94]
  for (let y = 16; y <= 94; y++) {
    for (let x = 16; x <= 94; x++) {
      const idx = (y * size + x) * 4;
      const isBorder = x === 16 || x === 94 || y === 16 || y === 94;
      rgba[idx] = isBorder ? 0 : 210;
      rgba[idx + 1] = isBorder ? 0 : 210;
      rgba[idx + 2] = isBorder ? 0 : 210;
      rgba[idx + 3] = 255;
    }
  }
  const field = buildPortraitSourceFromRgba(rgba, size, size);

  const idleFrame = renderHalftonePortrait({
    cols: 80,
    rows: 40,
    time: 0.4,
    mood: 'neutral',
    viseme: 'closed',
    eyeState: 'open',
    energy: 0.05,
    isSpeaking: false,
    isListening: false,
    sourceField: field,
  });

  // Very bottom row of bust should taper cleanly toward dark instead of full hard cutoff
  let bottomSum = 0;
  for (let c = 0; c < idleFrame.cols; c++) {
    bottomSum += idleFrame.cells[(idleFrame.rows - 1) * idleFrame.cols + c];
  }
  const bottomAvg = bottomSum / idleFrame.cols;
  assert.ok(bottomAvg < 40, `Expected feathered bottom row luminance < 40, got ${bottomAvg}`);

  const speakFrame = renderHalftonePortrait({
    cols: 80,
    rows: 40,
    time: 0.4,
    mood: 'speaking',
    viseme: 'wide',
    eyeState: 'open',
    energy: 0.9,
    isSpeaking: true,
    isListening: false,
    sourceField: field,
  });
  assert.notEqual(
    idleFrame.lines.join('\n'),
    speakFrame.lines.join('\n'),
    'Speaking portrait with halo and mouth articulation must differ from idle'
  );
});

test('idle portrait kinematics traverse smooth multi-harmonic head sway, breathing, and hair follow-through', () => {
  const anim = createPortraitAnimator();
  let minYaw = Infinity;
  let maxYaw = -Infinity;
  let minNod = Infinity;
  let maxNod = -Infinity;
  let minHair = Infinity;
  let maxHair = -Infinity;

  for (let i = 0; i < 180; i++) {
    const s = anim.step(
      {
        time: i * 0.03,
        mood: 'happy',
        viseme: 'closed',
        eyeState: 'open',
        energy: 0.06,
        isSpeaking: false,
        isListening: false,
      },
      0.03
    );
    assert.ok(Number.isFinite(s.headYaw) && Number.isFinite(s.hairLagX) && Number.isFinite(s.headNodY));
    minYaw = Math.min(minYaw, s.headYaw);
    maxYaw = Math.max(maxYaw, s.headYaw);
    minNod = Math.min(minNod, s.headNodY);
    maxNod = Math.max(maxNod, s.headNodY);
    minHair = Math.min(minHair, s.hairLagX);
    maxHair = Math.max(maxHair, s.hairLagX);
  }

  assert.ok(maxYaw - minYaw > 0.22, `Expected lively idle yaw span > 0.22, got ${maxYaw - minYaw}`);
  assert.ok(maxNod - minNod > 0.018, `Expected organic breathing nod span > 0.018, got ${maxNod - minNod}`);
  assert.ok(maxHair - minHair > 0.035, `Expected fluid hair follow-through span > 0.035, got ${maxHair - minHair}`);
});

test('neutral portrait kinematics maintain visible breathing, head turn parallax, and hair follow-through', () => {
  const anim = createPortraitAnimator();
  let minYaw = Infinity;
  let maxYaw = -Infinity;
  let minHair = Infinity;
  let maxHair = -Infinity;

  for (let i = 0; i < 180; i++) {
    const s = anim.step(
      {
        time: i * 0.03,
        mood: 'neutral',
        viseme: 'closed',
        eyeState: 'open',
        energy: 0.06,
        isSpeaking: false,
        isListening: false,
      },
      0.03
    );
    minYaw = Math.min(minYaw, s.headYaw);
    maxYaw = Math.max(maxYaw, s.headYaw);
    minHair = Math.min(minHair, s.hairLagX);
    maxHair = Math.max(maxHair, s.hairLagX);
  }

  assert.ok(maxYaw - minYaw > 0.30, `Expected lively neutral headYaw span > 0.30, got ${maxYaw - minYaw}`);
  assert.ok(maxHair - minHair > 0.055, `Expected lively neutral hairLagX span > 0.055, got ${maxHair - minHair}`);
});

test('renderHalftonePortrait preserves rigid straight geometry without wavy hair shear and maintains high temporal dot stability', () => {
  const size = 96;
  const baseLum = new Float32Array(size * size);
  const inkMask = new Float32Array(size * size);
  // Draw a crisp vertical midtone column (x in 38..58, y in 14..86) to detect any sinusoidal horizontal wave shear
  for (let y = 14; y <= 86; y++) {
    for (let x = 38; x <= 58; x++) {
      const idx = y * size + x;
      baseLum[idx] = 0.62;
      inkMask[idx] = 0.05;
    }
  }
  const field: PortraitSourceField = { width: size, height: size, baseLum, inkMask };

  const baseMotion = createPortraitAnimator().step(
    { time: 0.5, mood: 'neutral', viseme: 'closed', eyeState: 'open', energy: 0.05, isSpeaking: false, isListening: false },
    0.016
  );
  // Zero tilt/sway/yaw/pitch, but strong hairLagX and different times: must render byte-for-byte identical (zero hairWaveX/hairLag shear!)
  const zeroRigid = {
    ...baseMotion,
    headYaw: 0,
    headPitch: 0,
    headTilt: 0,
    headSwayX: 0,
    headNodY: 0,
    shoulderY: 0,
    blink: 0,
    browLift: 0,
    mouthOpen: 0,
    jawDrop: 0,
    listenPulse: 0,
  };
  const fWaveA = renderHalftonePortrait({
    cols: 62,
    rows: 28,
    time: 0.4,
    mood: 'neutral',
    viseme: 'closed',
    eyeState: 'open',
    energy: 0.05,
    isSpeaking: false,
    isListening: false,
    sourceField: field,
    motion: { ...zeroRigid, hairLagX: -0.06, hairLagY: 0.03 },
  });
  const fWaveB = renderHalftonePortrait({
    cols: 62,
    rows: 28,
    time: 1.9,
    mood: 'neutral',
    viseme: 'closed',
    eyeState: 'open',
    energy: 0.05,
    isSpeaking: false,
    isListening: false,
    sourceField: field,
    motion: { ...zeroRigid, hairLagX: 0.06, hairLagY: -0.03 },
  });
  assert.equal(
    fWaveA.lines.join('\n'),
    fWaveB.lines.join('\n'),
    'Hair lag and time wave must not bend or shear rigid vertical character geometry'
  );

  // Temporal dot stability: a tiny motion step should not cause serpentine error-diffusion boiling across the field
  const fStep1 = renderHalftonePortrait({
    cols: 62,
    rows: 28,
    time: 1.0,
    mood: 'neutral',
    viseme: 'closed',
    eyeState: 'open',
    energy: 0.05,
    isSpeaking: false,
    isListening: false,
    sourceField: field,
    motion: { ...zeroRigid, headNodY: 0.002 },
  });
  const fStep2 = renderHalftonePortrait({
    cols: 62,
    rows: 28,
    time: 1.03,
    mood: 'neutral',
    viseme: 'closed',
    eyeState: 'open',
    energy: 0.05,
    isSpeaking: false,
    isListening: false,
    sourceField: field,
    motion: { ...zeroRigid, headNodY: 0.004 },
  });
  let totalNonEmpty = 0;
  let changedCells = 0;
  for (let r = 0; r < fStep1.rows; r++) {
    for (let c = 0; c < fStep1.cols; c++) {
      const a = fStep1.lines[r][c];
      const b = fStep2.lines[r][c];
      if (a !== ' ' || b !== ' ') totalNonEmpty++;
      if (a !== b) changedCells++;
    }
  }
  const churnRatio = totalNonEmpty > 0 ? changedCells / totalNonEmpty : 1;
  assert.ok(
    churnRatio < 0.12,
    `Expected low ordered-Bayer dot churn (<12%) on subtle motion step, got ${(churnRatio * 100).toFixed(1)}%`
  );
});

test('velocity-capped lip-sync bounds 30fps mouth step jump <= 0.14 and lowers chin silhouette on Wide Open', () => {
  const anim = createPortraitAnimator();
  const dt = 1 / 30;
  let maxStep = 0;
  let prevOpen = 0;
  for (let i = 0; i < 60; i++) {
    const isWide = i >= 12 && i % 6 < 3;
    const st = anim.step(
      {
        time: i * dt,
        mood: 'speaking',
        viseme: isWide ? 'wide' : 'closed',
        eyeState: 'open',
        energy: isWide ? 0.94 : 0.08,
        isSpeaking: i >= 12,
        isListening: false,
      },
      dt
    );
    if (i > 0) maxStep = Math.max(maxStep, Math.abs(st.mouthOpen - prevOpen));
    prevOpen = st.mouthOpen;
  }
  assert.ok(maxStep <= 0.14, `Expected velocity-capped 30fps mouthOpen step <= 0.14, got ${maxStep}`);

  // Synthetic face silhouette with distinct chin edge around ay=0.78
  const size = 96;
  const baseLum = new Float32Array(size * size);
  const inkMask = new Float32Array(size * size);
  for (let y = 18; y <= 75; y++) {
    for (let x = 22; x <= 62; x++) {
      const idx = y * size + x;
      baseLum[idx] = y === 75 ? 0.08 : 0.72;
      inkMask[idx] = y === 75 ? 0.92 : 0.04;
    }
  }
  const field: PortraitSourceField = { width: size, height: size, baseLum, inkMask };
  const baseMotion = createPortraitAnimator().step(
    { time: 0.2, mood: 'neutral', viseme: 'closed', eyeState: 'open', energy: 0.05, isSpeaking: false, isListening: false },
    0.016
  );
  const rigid = { ...baseMotion, headYaw: 0, headPitch: 0, headTilt: 0, headSwayX: 0, headNodY: 0, shoulderY: 0, blink: 0 };
  const closedF = renderHalftonePortrait({
    cols: 72,
    rows: 36,
    time: 0.2,
    mood: 'neutral',
    viseme: 'closed',
    eyeState: 'open',
    energy: 0.05,
    isSpeaking: false,
    isListening: false,
    sourceField: field,
    motion: { ...rigid, mouthOpen: 0, jawDrop: 0 },
  });
  const wideF = renderHalftonePortrait({
    cols: 72,
    rows: 36,
    time: 0.2,
    mood: 'speaking',
    viseme: 'wide',
    eyeState: 'open',
    energy: 0.92,
    isSpeaking: true,
    isListening: false,
    sourceField: field,
    motion: { ...rigid, mouthOpen: 0.92, jawDrop: 0.92, mouthWidth: 0.98, teethTop: 0.72, tongueShow: 0.65 },
  });

  const lowestLitRow = (frame: ReturnType<typeof renderHalftonePortrait>) => {
    let maxRow = 0;
    for (let r = 0; r < frame.rows; r++) {
      for (let c = Math.floor(frame.cols * 0.25); c <= Math.floor(frame.cols * 0.62); c++) {
        if (frame.cells[r * frame.cols + c] > 18) maxRow = Math.max(maxRow, r);
      }
    }
    return maxRow;
  };
  assert.ok(
    lowestLitRow(wideF) >= lowestLitRow(closedF),
    `Expected Wide Open jaw drop to extend chin >= closed (${lowestLitRow(wideF)} vs ${lowestLitRow(closedF)})`
  );
});


