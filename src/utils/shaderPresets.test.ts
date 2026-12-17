import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_VERTEX_SHADER,
  formatGlslCompileError,
  GAME_SHADER_PRESETS,
  isGlslFragmentBlock,
} from './shaderPresets';

test('GAME_SHADER_PRESETS defines 4 valid game-dev fragment shaders with uniform declarations', () => {
  assert.equal(GAME_SHADER_PRESETS.length, 4);
  const ids = new Set<string>();
  for (const preset of GAME_SHADER_PRESETS) {
    assert.ok(!ids.has(preset.id), `duplicate preset id: ${preset.id}`);
    ids.add(preset.id);
    assert.equal(preset.paramLabels.length, 3);
    assert.equal(preset.defaultParams.length, 3);
    assert.ok(preset.fragmentSource.includes('void main()'));
    assert.ok(preset.fragmentSource.includes('gl_FragColor'));
    assert.ok(preset.fragmentSource.includes('uniform float u_time'));
  }
  assert.ok(DEFAULT_VERTEX_SHADER.includes('gl_Position'));
});

test('formatGlslCompileError compacts multi-line WebGL shader info logs cleanly', () => {
  assert.equal(
    formatGlslCompileError('ERROR: 0:12: undeclared identifier\nERROR: 0:15: syntax error\n'),
    'ERROR: 0:12: undeclared identifier · ERROR: 0:15: syntax error'
  );
  assert.equal(formatGlslCompileError('   \n  '), 'Shader compilation failed');
});

test('isGlslFragmentBlock detects runnable GLSL fragment blocks and skips JS/non-fragment code', () => {
  assert.equal(
    isGlslFragmentBlock('glsl', 'precision highp float; void main() { gl_FragColor = vec4(1.0); }'),
    true
  );
  assert.equal(
    isGlslFragmentBlock('frag', 'void main() { gl_FragColor = vec4(0.0, 1.0, 0.0, 1.0); }'),
    true
  );
  assert.equal(
    isGlslFragmentBlock('glsl', 'void main() { gl_Position = vec4(0.0); }'),
    false
  );
  assert.equal(
    isGlslFragmentBlock('typescript', 'console.log("hello");'),
    false
  );
});
