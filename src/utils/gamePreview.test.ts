import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildPlayableHtmlDocument,
  detectPlayableCodeBlock,
  inferDownloadFilename,
} from './gamePreview';

test('detectPlayableCodeBlock identifies interactive HTML5, SVG, and Canvas JS snippets', () => {
  assert.equal(
    detectPlayableCodeBlock('html', '<!doctype html><html><body><canvas id="c"></canvas></body></html>')
      .kind,
    'html'
  );
  assert.equal(
    detectPlayableCodeBlock('svg', '<svg viewBox="0 0 100 100"><circle cx="50" cy="50" r="40"/></svg>')
      .kind,
    'svg'
  );
  assert.equal(
    detectPlayableCodeBlock(
      'js',
      'function loop(){ ctx.clearRect(0,0,canvas.width,canvas.height); requestAnimationFrame(loop); } loop();'
    ).kind,
    'canvas-js'
  );
  assert.equal(
    detectPlayableCodeBlock('ts', 'export const speed: number = 42;').playable,
    false
  );
  assert.equal(
    detectPlayableCodeBlock('html', '<div>short</div>').playable,
    false
  );
});

test('buildPlayableHtmlDocument injects runtime error overlay and escapes closing script tags', () => {
  const htmlDoc = buildPlayableHtmlDocument(
    'html',
    '<!doctype html><html><head><title>Arcade</title></head><body><canvas id="g"></canvas></body></html>'
  );
  assert.ok(htmlDoc.includes('__voxcell_err'));
  assert.ok(htmlDoc.includes('<title>Arcade</title>'));

  const jsDoc = buildPlayableHtmlDocument(
    'javascript',
    'const tag = "</script>"; function tick(){ ctx.fillRect(0,0,10,10); requestAnimationFrame(tick); } tick();'
  );
  assert.ok(jsDoc.includes('<canvas id="game"'));
  assert.ok(jsDoc.includes('<\\/script>'));
  assert.ok(jsDoc.includes('__voxcell_err'));
});

test('inferDownloadFilename respects first-line file comments and language extensions', () => {
  assert.equal(
    inferDownloadFilename('ts', '// src/engine/physics.ts\nexport function step() {}'),
    'physics.ts'
  );
  assert.equal(
    inferDownloadFilename('html', '<!doctype html><html><body><canvas></canvas></body></html>'),
    'game-prototype.html'
  );
  assert.equal(
    inferDownloadFilename('glsl', 'void main() { gl_FragColor = vec4(1.0); }'),
    'shader.glsl'
  );
  assert.equal(
    inferDownloadFilename('gdscript', 'extends CharacterBody2D\nfunc _process(delta): pass'),
    'snippet.gd'
  );
});
