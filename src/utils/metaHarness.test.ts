import test from 'node:test';
import assert from 'node:assert/strict';
import type { TerminalEntry } from '../types/hermes';
import {
  buildCompactHandoffBrief,
  evaluateContextPressure,
  extractReferencedFiles,
} from './metaHarness';

function entry(role: TerminalEntry['role'], text: string, id = 'e1'): TerminalEntry {
  return {
    id,
    channelId: 'general',
    role,
    source: 'ui',
    text,
    timestamp: '10:00',
  };
}

test('extractReferencedFiles pulls unique file paths from recent transcript entries', () => {
  const files = extractReferencedFiles([
    entry('user', 'Check src/engine/loop.ts and src/render/hud.ts', '1'),
    entry('hermes', 'Updated src/engine/loop.ts and added assets/shaders/bloom.glsl', '2'),
  ]);
  assert.deepEqual(files, ['src/engine/loop.ts', 'src/render/hud.ts', 'assets/shaders/bloom.glsl']);
});

test('buildCompactHandoffBrief strips verbose code fences and stays within token budget', () => {
  const hugeCode = '```ts\n' + 'const x = 1;\n'.repeat(400) + '```';
  const result = buildCompactHandoffBrief({
    channelName: 'engine',
    topic: 'Core loop & collision',
    entries: [
      entry('user', 'Implement fixed timestep in src/sim/physics.ts', 'u1'),
      entry('hermes', `Done — wired fixed timestep in src/sim/physics.ts.\n${hugeCode}`, 'h1'),
      entry('user', 'Now fix wall tunneling at high speed', 'u2'),
    ],
    focus: 'Add swept AABB collision tests',
    maxChars: 1200,
  });

  assert.ok(result.prompt.length <= 1200);
  assert.ok(result.estimatedTokens <= 300);
  assert.ok(result.prompt.includes('src/sim/physics.ts'));
  assert.ok(result.prompt.includes('Add swept AABB collision tests'));
  assert.ok(!result.prompt.includes('const x = 1;'));
  assert.equal(result.includedTurns, 3);
});

test('evaluateContextPressure stays silent below 75% or on brand-new threads', () => {
  const nominal = evaluateContextPressure({
    usedPct: 62.4,
    remainingTokens: 48_000,
    compactionThresholdRatio: 0.8,
    status: 'elevated',
    turnCount: 6,
    estimatedTurnsRemaining: 10,
  });
  assert.equal(nominal.level, 'none');
  assert.equal(nominal.shouldSuggestHandoff, false);

  const singleTurn = evaluateContextPressure({
    usedPct: 82,
    remainingTokens: 20_000,
    compactionThresholdRatio: 0.8,
    status: 'warning',
    turnCount: 1,
    estimatedTurnsRemaining: 3,
  });
  assert.equal(singleTurn.level, 'none');
  assert.equal(singleTurn.shouldSuggestHandoff, false);
});

test('evaluateContextPressure triggers warn at 75%+ and honors lower Hermes compaction floor', () => {
  const warn = evaluateContextPressure({
    usedPct: 76.2,
    remainingTokens: 31_200,
    compactionThresholdRatio: 0.8,
    status: 'warning',
    turnCount: 5,
    estimatedTurnsRemaining: 4,
  });
  assert.equal(warn.level, 'warn');
  assert.equal(warn.shouldSuggestHandoff, true);
  assert.equal(warn.triggerPct, 75);
  assert.ok(warn.headline.includes('76%'));
  assert.ok(warn.detail.includes('~4 turns left'));

  const stricterFloor = evaluateContextPressure({
    usedPct: 71.0,
    remainingTokens: 38_000,
    compactionThresholdRatio: 0.7,
    status: 'warning',
    turnCount: 4,
    estimatedTurnsRemaining: 5,
  });
  assert.equal(stricterFloor.level, 'warn');
  assert.equal(stricterFloor.triggerPct, 70);
});

test('evaluateContextPressure escalates to critical at high usage or critical status', () => {
  const critical = evaluateContextPressure({
    usedPct: 91.4,
    remainingTokens: 11_000,
    compactionThresholdRatio: 0.8,
    status: 'critical',
    turnCount: 12,
    estimatedTurnsRemaining: 0,
  });
  assert.equal(critical.level, 'critical');
  assert.equal(critical.shouldSuggestHandoff, true);
  assert.ok(critical.headline.includes('91%'));
  assert.ok(critical.detail.includes('at compaction floor'));
});
