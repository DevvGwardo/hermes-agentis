import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createAstrolabeScratch,
  renderBrailleAstrolabeFrame,
} from './brailleAstrolabeEngine';

function countLitDots(lines: string[]): number {
  let count = 0;
  for (const line of lines) {
    for (let i = 0; i < line.length; i++) {
      let bits = line.charCodeAt(i) - 0x2800;
      while (bits > 0) {
        count += bits & 1;
        bits >>= 1;
      }
    }
  }
  return count;
}

test('renderBrailleAstrolabeFrame produces valid Unicode Braille grid with clear center cutout for portrait', () => {
  const cols = 64;
  const rows = 28;
  const scratch = createAstrolabeScratch(cols, rows);
  const frame = renderBrailleAstrolabeFrame(
    {
      cols,
      rows,
      timeSec: 1.5,
      energy: 0.12,
      isActive: false,
      innerClearance: 0.28,
    },
    scratch
  );

  assert.equal(frame.lines.length, rows);
  assert.equal(frame.lines[0].length, cols);
  assert.equal(frame.cells.length, cols * rows);
  assert.equal(frame.subLum.length, cols * 2 * rows * 4);

  // Every character must be valid Unicode Braille
  for (const line of frame.lines) {
    for (let i = 0; i < line.length; i++) {
      const code = line.charCodeAt(i);
      assert.ok(code >= 0x2800 && code <= 0x28ff, `Invalid Braille code ${code}`);
    }
  }

  // Center portrait cutout must remain completely quiet (0 brightness right behind the face)
  const centerCol = Math.floor(cols / 2);
  const centerRow = Math.floor(rows * 0.48);
  assert.equal(frame.lines[centerRow].charCodeAt(centerCol), 0x2800);
  assert.equal(frame.cells[centerRow * cols + centerCol], 0);

  // Outer astrolabe geometry must be visibly populated (crisp rings + ticks + stars)
  const dots = countLitDots(frame.lines);
  assert.ok(dots > 350 && dots < cols * rows * 5, `Expected balanced astrolabe density, got ${dots}`);
});

test('renderBrailleAstrolabeFrame responds smoothly to active voice energy and parallax', () => {
  const idle = renderBrailleAstrolabeFrame({
    cols: 56,
    rows: 24,
    timeSec: 2.0,
    energy: 0.08,
    isActive: false,
    lookX: 0,
    lookY: 0,
  });

  const active = renderBrailleAstrolabeFrame({
    cols: 56,
    rows: 24,
    timeSec: 2.0,
    energy: 0.88,
    isActive: true,
    frequencyBands: [0.9, 0.85, 0.78, 0.72, 0.68, 0.6, 0.55, 0.5, 0.48, 0.42, 0.35, 0.3, 0.25],
    lookX: 0,
    lookY: 0,
  });

  const tilted = renderBrailleAstrolabeFrame({
    cols: 56,
    rows: 24,
    timeSec: 2.0,
    energy: 0.08,
    isActive: false,
    lookX: 0.85,
    lookY: -0.6,
  });

  assert.ok(
    countLitDots(active.lines) > countLitDots(idle.lines),
    'Active speech energy should bloom the acoustic harmonic ring'
  );
  assert.notEqual(
    idle.lines.join('\n'),
    tilted.lines.join('\n'),
    'Pointer parallax tilt should smoothly shift orbital projection'
  );
});

test('renderBrailleAstrolabeFrame is deterministic and stable in reducedMotion mode', () => {
  const frameA = renderBrailleAstrolabeFrame({
    cols: 48,
    rows: 22,
    timeSec: 0.5,
    energy: 0.1,
    isActive: false,
    reducedMotion: true,
  });

  const frameB = renderBrailleAstrolabeFrame({
    cols: 48,
    rows: 22,
    timeSec: 42.9,
    energy: 0.1,
    isActive: false,
    reducedMotion: true,
  });

  assert.equal(frameA.lines.join('\n'), frameB.lines.join('\n'));
  assert.ok(countLitDots(frameA.lines) > 200);
});
