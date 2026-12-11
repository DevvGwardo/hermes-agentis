import test from 'node:test';
import assert from 'node:assert/strict';
import {
  extractMessageImages,
  getGalleryLayout,
  parseStandaloneImageLine,
  resolveChatImageItem,
} from './threadImages';

test('resolveChatImageItem resolves remote URLs, data URIs, and local file paths safely', () => {
  const remote = resolveChatImageItem('https://example.com/sprites/hero.png?v=2', 'Hero');
  assert.ok(remote);
  assert.equal(remote.isLocalFile, false);
  assert.equal(remote.filename, 'hero.png');
  assert.equal(remote.alt, 'Hero');

  const localUnix = resolveChatImageItem('/Users/dev/out/frame_01.webp');
  assert.ok(localUnix);
  assert.equal(localUnix.isLocalFile, true);
  assert.equal(localUnix.filename, 'frame_01.webp');
  assert.equal(
    localUnix.src,
    '/api/hermes/local-image?path=%2FUsers%2Fdev%2Fout%2Fframe_01.webp'
  );

  const localWin = resolveChatImageItem('C:\\Users\\Dev\\Pictures\\render.png');
  assert.ok(localWin);
  assert.equal(localWin.isLocalFile, true);
  assert.equal(localWin.filename, 'render.png');

  const fileUri = resolveChatImageItem('file:///C:/Users/Dev/shot.jpg');
  assert.ok(fileUri);
  assert.equal(fileUri.rawSource, 'C:/Users/Dev/shot.jpg');

  assert.equal(resolveChatImageItem('javascript:alert(1)', 'xss', true), null);
  assert.equal(resolveChatImageItem('/etc/passwd', 'secret', true), null);
});

test('parseStandaloneImageLine detects markdown images and Hermes MEDIA: lines', () => {
  const md = parseStandaloneImageLine('![Title screen](assets/ui/title.png)');
  assert.ok(md);
  assert.equal(md.alt, 'Title screen');
  assert.equal(md.isLocalFile, true);

  const media = parseStandaloneImageLine('MEDIA:~/Pictures/boss_sheet.webp');
  assert.ok(media);
  assert.equal(media.filename, 'boss_sheet.webp');
  assert.equal(media.isLocalFile, true);

  assert.equal(parseStandaloneImageLine('Here is assets/ui/title.png in prose'), null);
});

test('extractMessageImages groups unique images across markdown, MEDIA:, URLs, and inline paths while skipping code fences', () => {
  const msg = [
    'Generated 3 assets for the level:',
    '- `assets/tiles/grass.png`',
    '- `/tmp/renders/hero.webp`',
    'MEDIA:/tmp/renders/hero.webp',
    'Also see https://cdn.example.com/fx/explosion.gif',
    '```ts',
    'const ignored = "assets/debug/not-attached.png";',
    '```',
  ].join('\n');

  const images = extractMessageImages(msg);
  assert.equal(images.length, 3);
  assert.deepEqual(
    images.map((i) => i.filename),
    ['hero.webp', 'explosion.gif', 'grass.png']
  );
  assert.equal(getGalleryLayout(images.length), 'trio');
});

test('getGalleryLayout maps image counts to clean grouped layouts', () => {
  assert.equal(getGalleryLayout(1), 'single');
  assert.equal(getGalleryLayout(2), 'pair');
  assert.equal(getGalleryLayout(3), 'trio');
  assert.equal(getGalleryLayout(4), 'quad');
  assert.equal(getGalleryLayout(5), 'grid');
});
