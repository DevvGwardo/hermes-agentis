import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyAssetExtension,
  collectThreadAssets,
  extractMessageGameAssets,
  extractMessagePlayablePreviews,
  formatAttachedAssetMarkdown,
  formatFileSize,
  buildLocalDirAssetUrl,
  normalizeLivePreviewUrl,
  resolveGameAssetItem,
} from './threadAssets';

test('classifyAssetExtension categorizes 3D, image, audio, and video assets cleanly', () => {
  assert.equal(classifyAssetExtension('.glb'), '3d');
  assert.equal(classifyAssetExtension('.GLTF'), '3d');
  assert.equal(classifyAssetExtension('.obj'), '3d');
  assert.equal(classifyAssetExtension('.stl'), '3d');
  assert.equal(classifyAssetExtension('.fbx'), '3d');
  assert.equal(classifyAssetExtension('.ply'), '3d');
  assert.equal(classifyAssetExtension('.wav'), 'audio');
  assert.equal(classifyAssetExtension('.mp3'), 'audio');
  assert.equal(classifyAssetExtension('.ogg'), 'audio');
  assert.equal(classifyAssetExtension('.mp4'), 'video');
  assert.equal(classifyAssetExtension('.png'), 'image');
  assert.equal(classifyAssetExtension('.ts'), null);
});

test('resolveGameAssetItem proxies local GLB/OBJ/WAV/MP4 paths and blocks unsafe schemes', () => {
  const glb = resolveGameAssetItem('/tmp/exports/pirate_ship.glb');
  assert.ok(glb);
  assert.equal(glb.kind, '3d');
  assert.equal(glb.filename, 'pirate_ship.glb');
  assert.equal(glb.extension, '.glb');
  assert.equal(glb.isLocalFile, true);
  assert.equal(glb.src, '/api/hermes/local-asset?path=%2Ftmp%2Fexports%2Fpirate_ship.glb');

  const winSpaced = resolveGameAssetItem('"C:\\Users\\Dev\\My Models\\cannon hull.glb"');
  assert.ok(winSpaced);
  assert.equal(winSpaced.kind, '3d');
  assert.equal(winSpaced.filename, 'cannon hull.glb');
  assert.equal(winSpaced.rawSource, 'C:\\Users\\Dev\\My Models\\cannon hull.glb');

  const sfx = resolveGameAssetItem('~/sfx/cannon_boom.wav');
  assert.ok(sfx);
  assert.equal(sfx.kind, 'audio');
  assert.equal(sfx.filename, 'cannon_boom.wav');

  const remote = resolveGameAssetItem('https://cdn.example.com/models/crate.glb?v=2');
  assert.ok(remote);
  assert.equal(remote.kind, '3d');
  assert.equal(remote.isLocalFile, false);
  assert.equal(remote.filename, 'crate.glb');

  assert.equal(resolveGameAssetItem('javascript:alert(1).glb'), null);
  assert.equal(resolveGameAssetItem('/tmp/texture.png'), null);
});

test('extractMessageGameAssets detects MEDIA lines, markdown links, quoted Windows paths, and skips fenced code', () => {
  const msg = [
    'Exported the ship model:',
    'MEDIA: /home/dev/exports/brigantine_v4.glb',
    'Also inspect [Wheel](<C:\\Game Assets\\Props\\ship wheel.obj>) and `assets/sfx/ocean_loop.ogg`.',
    'Playtest clip: ./captures/sail_test.mp4',
    '```ts',
    'const ignored = "/fake/inside/codeblock.glb";',
    '```',
  ].join('\n');

  const assets = extractMessageGameAssets(msg);
  assert.equal(assets.length, 4);
  assert.deepEqual(
    assets.map((a) => [a.kind, a.filename]),
    [
      ['3d', 'brigantine_v4.glb'],
      ['3d', 'ship wheel.obj'],
      ['audio', 'ocean_loop.ogg'],
      ['video', 'sail_test.mp4'],
    ]
  );
});

test('extractMessagePlayablePreviews detects HTML5 and Canvas JS fenced code blocks', () => {
  const msg = [
    'Here is a playable ocean prototype:',
    '```html',
    '<!doctype html><html><body><canvas id="c"></canvas><script>console.log(1);</script></body></html>',
    '```',
  ].join('\n');

  const previews = extractMessagePlayablePreviews(msg, 'entry-1');
  assert.equal(previews.length, 1);
  assert.equal(previews[0].kind, 'preview');
  assert.equal(previews[0].previewLabel, 'HTML5 Preview');
  assert.ok(previews[0].previewHtml?.includes('<canvas'));
});

test('collectThreadAssets aggregates 3D, images, audio, video, and playable previews with counts and groups', () => {
  const result = collectThreadAssets([
    {
      id: 'e1',
      role: 'user',
      text: 'Check out [hull.glb](/proj/models/hull.glb) and ![albedo](/proj/textures/hull_albedo.png)',
      timestamp: '10:00',
    },
    {
      id: 'e2',
      role: 'hermes',
      text: 'Rendered preview `/proj/renders/shot_01.png` and sound `/proj/audio/creak.wav` plus duplicate `/proj/models/hull.glb`.',
      timestamp: '10:01',
    },
    {
      id: 'e3',
      role: 'system',
      text: 'Should ignore /proj/models/ignored.glb',
    },
  ]);

  assert.equal(result.items.length, 4);
  assert.deepEqual(result.countsByKind, {
    '3d': 1,
    image: 2,
    audio: 1,
    video: 0,
    preview: 0,
  });
  assert.deepEqual(
    result.items.map((i) => [i.index, i.kind, i.filename, i.group]),
    [
      [1, '3d', 'hull.glb', 'models'],
      [2, 'image', 'hull_albedo.png', 'textures'],
      [3, 'audio', 'creak.wav', 'audio'],
      [4, 'image', 'shot_01.png', 'renders'],
    ]
  );
});

test('formatAttachedAssetMarkdown and formatFileSize format cleanly', () => {
  assert.equal(
    formatAttachedAssetMarkdown('hero.png', '/tmp/hero.png', 'image'),
    '![hero.png](/tmp/hero.png)'
  );
  assert.equal(
    formatAttachedAssetMarkdown('pirate ship.glb', 'C:\\My Assets\\pirate ship.glb', '3d'),
    '[pirate ship.glb](<C:\\My Assets\\pirate ship.glb>)'
  );
  assert.equal(formatFileSize(512), '512 B');
  assert.equal(formatFileSize(2048), '2.0 KB');
  assert.equal(formatFileSize(3 * 1024 * 1024), '3.00 MB');
});

test('buildLocalDirAssetUrl builds path-scoped URLs for multi-file GLTF and OBJ assets', () => {
  const unixUrl = buildLocalDirAssetUrl('/home/dev/models/ship.gltf');
  assert.ok(unixUrl);
  assert.ok(unixUrl.startsWith('/api/hermes/local-dir/'));
  assert.ok(unixUrl.endsWith('/ship.gltf'));

  const winUrl = buildLocalDirAssetUrl('C:\\Game Assets\\Ships\\brig.obj');
  assert.ok(winUrl);
  assert.ok(winUrl.startsWith('/api/hermes/local-dir/'));
  assert.ok(winUrl.endsWith('/brig.obj'));

  assert.equal(buildLocalDirAssetUrl('barefile.gltf'), null);
});

test('normalizeLivePreviewUrl normalizes localhost ports and blocks unsafe schemes', () => {
  assert.equal(normalizeLivePreviewUrl('5173'), 'http://localhost:5173/');
  assert.equal(normalizeLivePreviewUrl(':3000'), 'http://localhost:3000/');
  assert.equal(normalizeLivePreviewUrl('localhost:8080/game'), 'http://localhost:8080/game');
  assert.equal(normalizeLivePreviewUrl('https://play.example.com'), 'https://play.example.com/');
  assert.equal(normalizeLivePreviewUrl('javascript:alert(1)'), null);
  assert.equal(normalizeLivePreviewUrl('file:///etc/passwd'), null);
  assert.equal(normalizeLivePreviewUrl(''), null);
});
