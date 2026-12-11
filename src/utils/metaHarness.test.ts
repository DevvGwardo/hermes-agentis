import test from 'node:test';
import assert from 'node:assert/strict';
import type { TerminalEntry } from '../types/hermes';
import { buildCompactHandoffBrief, extractReferencedFiles } from './metaHarness';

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
