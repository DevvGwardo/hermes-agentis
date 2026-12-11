import test from 'node:test';
import assert from 'node:assert/strict';
import {
  extractMessageImages,
  formatAttachedImageMarkdown,
  getGalleryLayout,
  parseStandaloneImageLine,
  resolveChatImageItem,
  collectThreadMedia,
  withImageCacheBust,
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

test('parseStandaloneImageLine detects markdown images, angle-bracket spaced paths, and MEDIA lines', () => {
  const md = parseStandaloneImageLine('![Title screen](assets/ui/title.png)');
  assert.ok(md);
  assert.equal(md.alt, 'Title screen');
  assert.equal(md.isLocalFile, true);

  const spacedMd = parseStandaloneImageLine('![UI Mock](<C:\\Users\\My Name\\Desktop\\ui mock.png>)');
  assert.ok(spacedMd);
  assert.equal(spacedMd.filename, 'ui mock.png');
  assert.equal(spacedMd.rawSource, 'C:\\Users\\My Name\\Desktop\\ui mock.png');

  const media = parseStandaloneImageLine('MEDIA:~/Pictures/My Renders/boss sheet.webp');
  assert.ok(media);
  assert.equal(media.filename, 'boss sheet.webp');
  assert.equal(media.isLocalFile, true);

  assert.equal(parseStandaloneImageLine('Here is assets/ui/title.png in prose'), null);
});

test('extractMessageImages groups unique images including quoted paths with spaces while skipping code fences', () => {
  const msg = [
    'Generated 4 assets for the level:',
    '- `assets/tiles/grass.png`',
    '- `C:\\Users\\My Name\\Desktop\\level map.png`',
    '- `/tmp/renders/hero.webp`',
    'MEDIA:/tmp/renders/hero.webp',
    'Also see https://cdn.example.com/fx/explosion.gif',
    '```ts',
    'const ignored = "assets/debug/not-attached.png";',
    '```',
  ].join('\n');

  const images = extractMessageImages(msg);
  assert.equal(images.length, 4);
  assert.deepEqual(
    images.map((i) => i.filename),
    ['hero.webp', 'explosion.gif', 'grass.png', 'level map.png']
  );
  assert.equal(getGalleryLayout(images.length), 'quad');
});

test('formatAttachedImageMarkdown and withImageCacheBust format cleanly', () => {
  assert.equal(
    formatAttachedImageMarkdown('shot.png', '/tmp/shot.png'),
    '![shot.png](/tmp/shot.png)'
  );
  assert.equal(
    formatAttachedImageMarkdown('ui mock.png', 'C:\\Users\\My Name\\ui mock.png'),
    '![ui mock.png](<C:\\Users\\My Name\\ui mock.png>)'
  );
  assert.equal(
    withImageCacheBust('/api/hermes/local-image?path=a.png', 2),
    '/api/hermes/local-image?path=a.png&_r=2'
  );
  assert.equal(withImageCacheBust('data:image/png;base64,abc', 2), 'data:image/png;base64,abc');
});

test('getGalleryLayout maps image counts to clean grouped layouts', () => {
  assert.equal(getGalleryLayout(1), 'single');
  assert.equal(getGalleryLayout(2), 'pair');
  assert.equal(getGalleryLayout(3), 'trio');
  assert.equal(getGalleryLayout(4), 'quad');
  assert.equal(getGalleryLayout(5), 'grid');
});

test('collectThreadMedia aggregates unique thread images in order with folder/host filter groups', () => {
  const collection = collectThreadMedia([
    { id: 'e1', role: 'user', text: 'Reference: `refs/palma.png`', timestamp: '10:01' },
    { id: 'e2', role: 'activity', text: 'Ignored activity `refs/ignored.png`' },
    {
      id: 'e3',
      role: 'hermes',
      text: 'Rendered:\n![Nico](renders/nico.png)\n![City](renders/city.webp)\n![Dup](renders/nico.png)',
      timestamp: '10:02',
    },
  ]);

  assert.equal(collection.items.length, 3);
  assert.deepEqual(
    collection.items.map((i) => ({ index: i.index, filename: i.filename, group: i.group, role: i.role })),
    [
      { index: 1, filename: 'palma.png', group: 'refs', role: 'user' },
      { index: 2, filename: 'nico.png', group: 'renders', role: 'hermes' },
      { index: 3, filename: 'city.webp', group: 'renders', role: 'hermes' },
    ]
  );
  assert.deepEqual(collection.groups, ['refs', 'renders']);
});
