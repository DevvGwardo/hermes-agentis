import test from 'node:test';
import assert from 'node:assert/strict';
import {
  GAME_STUDIO_TEMPLATES,
  buildGameKickoffPrompt,
  buildGamePlaytestPrompt,
  buildGameStudioLanes,
} from './gameStudio';

test('GAME_STUDIO_TEMPLATES defines 4 distinct game-dev companion templates', () => {
  assert.equal(GAME_STUDIO_TEMPLATES.length, 4);
  const ids = new Set(GAME_STUDIO_TEMPLATES.map((t) => t.id));
  assert.equal(ids.size, 4);
  assert.ok(ids.has('game-architect'));
  assert.ok(ids.has('gameplay-physics'));
  assert.ok(ids.has('art-shaders-audio'));
  assert.ok(ids.has('qa-playtester'));
});

test('buildGameStudioLanes scaffolds 4 scoped parallel studio lanes for a game title', () => {
  const lanes = buildGameStudioLanes('Neon Drift', 'gamedev');
  assert.equal(lanes.length, 4);
  assert.equal(lanes[0].roleId, 'architect');
  assert.equal(lanes[0].name, 'Neon Drift Architect');
  assert.equal(lanes[0].profile, 'gamedev');
  assert.ok(lanes[1].topic.includes('Neon Drift'));
  assert.ok(lanes[2].persona.includes('Web Audio'));
  assert.equal(lanes[3].roleId, 'qa-playtest');
});

test('buildGameKickoffPrompt and buildGamePlaytestPrompt produce structured prompts', () => {
  const brief = buildGameKickoffPrompt('top-down mech roguelike');
  assert.ok(brief.includes('top-down mech roguelike'));
  assert.ok(brief.includes('HTML5 Canvas'));
  assert.ok(brief.includes('Web Audio API'));

  const playtest = buildGamePlaytestPrompt('jump feels floaty and dash clips walls');
  assert.ok(playtest.includes('jump feels floaty and dash clips walls'));
  assert.ok(playtest.includes('coyote time'));
});
