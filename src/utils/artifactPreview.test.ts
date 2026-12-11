import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildPreviewHtmlDocument,
  detectPreviewableArtifact,
  inferArtifactFilename,
} from './artifactPreview';

test('detectPreviewableArtifact identifies HTML5, SVG, and standalone Canvas JS blocks', () => {
  assert.equal(
    detectPreviewableArtifact('html', '<!doctype html><html><body><canvas id="c"></canvas></body></html>')
      .kind,
    'html'
  );
  assert.equal(
    detectPreviewableArtifact('svg', '<svg viewBox="0 0 100 100"><circle cx="50" cy="50" r="40"/></svg>')
      .kind,
    'svg'
  );
  assert.equal(
    detectPreviewableArtifact(
      'js',
      'function loop(){ ctx.clearRect(0,0,canvas.width,canvas.height); requestAnimationFrame(loop); } loop();'
    ).kind,
    'canvas-js'
  );
  assert.equal(
    detectPreviewableArtifact('ts', 'export const speed: number = 42;').playable,
    false
  );
});

test('buildPreviewHtmlDocument injects error overlay and escapes closing script tags', () => {
  const htmlDoc = buildPreviewHtmlDocument(
    'html',
    '<!doctype html><html><head><title>Demo</title></head><body><canvas id="g"></canvas></body></html>'
  );
  assert.ok(htmlDoc.includes('__voxcell_err'));
  assert.ok(htmlDoc.includes('<title>Demo</title>'));

  const jsDoc = buildPreviewHtmlDocument(
    'javascript',
    'const tag = "</script>"; function tick(){ ctx.fillRect(0,0,10,10); requestAnimationFrame(tick); } tick();'
  );
  assert.ok(jsDoc.includes('<canvas id="stage"'));
  assert.ok(jsDoc.includes('<\\/script>'));
});

test('inferArtifactFilename respects first-line file comments and language tags', () => {
  assert.equal(
    inferArtifactFilename('ts', '// src/engine/loop.ts\nexport function step() {}'),
    'loop.ts'
  );
  assert.equal(
    inferArtifactFilename('html', '<!doctype html><html><body><canvas></canvas></body></html>'),
    'preview.html'
  );
  assert.equal(
    inferArtifactFilename('glsl', 'void main() { gl_FragColor = vec4(1.0); }'),
    'shader.glsl'
  );
});
