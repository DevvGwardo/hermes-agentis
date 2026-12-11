export interface ChatImageItem {
  /** Normalized deduplication key. */
  key: string;
  /** Renderable src attribute (remote URL, data URI, or /api/hermes/local-image?path=...). */
  src: string;
  /** Original raw path or URL from the message. */
  rawSource: string;
  /** Human-readable alt text or caption. */
  alt: string;
  /** Basename of the image file (e.g. "hero_sprite.png"). */
  filename: string;
  /** True when backed by a local file path served via /api/hermes/local-image. */
  isLocalFile: boolean;
}

export type ImageGalleryLayout = 'single' | 'pair' | 'trio' | 'quad' | 'grid';

export const IMAGE_EXTENSIONS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.gif',
  '.svg',
  '.avif',
  '.bmp',
  '.ico',
]);

const IMAGE_EXT_PATTERN = '(?:png|jpe?g|webp|gif|svg|avif|bmp|ico)';
const DATA_IMAGE_RE = /^data:image\/(?:png|jpeg|jpg|webp|gif|svg\+xml|avif|bmp|x-icon);base64,[A-Za-z0-9+/=]+$/i;
const REMOTE_URL_RE = /^https?:\/\/[^\s<>()]+$/i;
const LOCAL_API_IMAGE_RE = /^\/api\/hermes\/local-image\?/i;

export function hasImageExtension(raw: string): boolean {
  const cleaned = raw.trim().replace(/^["'`(<]+|[>"'`),.;:!?]+$/g, '');
  const withoutQuery = cleaned.split(/[?#]/)[0] || '';
  const dotIdx = withoutQuery.lastIndexOf('.');
  if (dotIdx === -1) return false;
  const ext = withoutQuery.slice(dotIdx).toLowerCase();
  return IMAGE_EXTENSIONS.has(ext);
}

export function extractImageFilename(raw: string, fallback = 'image'): string {
  const cleaned = raw.trim().replace(/^["'`(<]+|[>"'`),.;:!?]+$/g, '');
  if (cleaned.startsWith('data:image/')) {
    const mimeMatch = /^data:image\/([a-z0-9+.-]+);/i.exec(cleaned);
    const ext = mimeMatch?.[1]?.replace('+xml', '').replace('jpeg', 'jpg') || 'png';
    return `${fallback}.${ext}`;
  }
  const withoutQuery = cleaned.split(/[?#]/)[0] || '';
  const parts = withoutQuery.split(/[\\/]/).filter(Boolean);
  const last = parts[parts.length - 1];
  if (!last) return fallback;
  try {
    return decodeURIComponent(last);
  } catch {
    return last;
  }
}

/**
 * Strips `file://` URI prefix and surrounding quotes/angle-brackets from a local path
 * while preserving Windows drive letters (`C:/...`), spaces, and Unix leading slashes (`/...`).
 */
export function normalizeLocalImagePath(raw: string): string {
  let value = raw.trim().replace(/^["'`<]+|["'`>]+$/g, '');
  if (/^file:\/\//i.test(value)) {
    value = value.replace(/^file:\/\//i, '');
    if (/^\/[a-zA-Z]:[\\/]/.test(value)) {
      value = value.slice(1);
    }
    try {
      value = decodeURIComponent(value);
    } catch {
      // Keep raw value if malformed percent-encoding
    }
  }
  return value;
}

/**
 * Resolves a raw image source (markdown URL, data URI, or local filesystem path)
 * into a safe, renderable `ChatImageItem`, or `null` if unsafe / not an image.
 */
export function resolveChatImageItem(
  rawSource: string,
  alt?: string,
  allowOpaqueRemoteUrl = false
): ChatImageItem | null {
  const trimmed = rawSource.trim().replace(/^<|>$/g, '');
  if (!trimmed) return null;
  if (/^(?:javascript|vbscript|data:text\/html)/i.test(trimmed)) return null;

  // 1. Safe inline data:image/* URI
  if (DATA_IMAGE_RE.test(trimmed)) {
    const filename = extractImageFilename(trimmed, alt?.trim() || 'image');
    return {
      key: trimmed.slice(0, 128),
      src: trimmed,
      rawSource: trimmed,
      alt: alt?.trim() || filename,
      filename,
      isLocalFile: false,
    };
  }

  // 2. Already-proxied local image endpoint
  if (LOCAL_API_IMAGE_RE.test(trimmed)) {
    const filename = extractImageFilename(trimmed);
    return {
      key: trimmed,
      src: trimmed,
      rawSource: trimmed,
      alt: alt?.trim() || filename,
      filename,
      isLocalFile: true,
    };
  }

  // 3. Remote http(s) URL
  if (REMOTE_URL_RE.test(trimmed)) {
    if (!allowOpaqueRemoteUrl && !hasImageExtension(trimmed)) return null;
    const filename = extractImageFilename(trimmed);
    return {
      key: trimmed,
      src: trimmed,
      rawSource: trimmed,
      alt: alt?.trim() || filename,
      filename,
      isLocalFile: false,
    };
  }

  // 4. Local file path (Unix absolute, home ~/, Windows drive, file://, or relative dir/file.ext)
  const localPath = normalizeLocalImagePath(trimmed);
  if (!localPath || localPath.includes('\0') || !hasImageExtension(localPath)) {
    return null;
  }

  const looksLikePath =
    localPath.startsWith('/') ||
    localPath.startsWith('~/') ||
    localPath.startsWith('./') ||
    localPath.startsWith('../') ||
    /^[a-zA-Z]:[\\/]/.test(localPath) ||
    /[\\/]/.test(localPath) ||
    allowOpaqueRemoteUrl;

  if (!looksLikePath) return null;

  const filename = extractImageFilename(localPath);
  return {
    key: `local:${localPath.replace(/\\/g, '/').toLowerCase()}`,
    src: `/api/hermes/local-image?path=${encodeURIComponent(localPath)}`,
    rawSource: localPath,
    alt: alt?.trim() || filename,
    filename,
    isLocalFile: true,
  };
}

/**
 * Formats an attached local image path into a clean Markdown image line.
 * Wraps paths containing spaces or parentheses in angle brackets so Markdown stays valid.
 */
export function formatAttachedImageMarkdown(filename: string, localPath: string): string {
  const safeAlt = filename.replace(/[\[\]]/g, '').trim() || 'image';
  const needsAngles = /[\s()]/.test(localPath);
  return needsAngles ? `![${safeAlt}](<${localPath}>)` : `![${safeAlt}](${localPath})`;
}

/**
 * Appends a lightweight cache-busting query param when manually reloading an image.
 */
export function withImageCacheBust(src: string, nonce: number): string {
  if (nonce <= 0 || src.startsWith('data:')) return src;
  const sep = src.includes('?') ? '&' : '?';
  return `${src}${sep}_r=${nonce}`;
}

const STANDALONE_MD_IMAGE_RE = /^!\[([^\]\n]*)\]\((?:<([^>\n]+)>|([^)\n]+))\)$/;
const STANDALONE_MEDIA_LINE_RE = /^MEDIA:\s*(.+)$/i;

/**
 * Parses a single line that represents a standalone image (`![alt](src)` or `MEDIA:<path>`).
 * Returns null if the line contains other prose.
 */
export function parseStandaloneImageLine(line: string): ChatImageItem | null {
  const trimmed = line.trim();
  if (!trimmed) return null;

  const mdMatch = STANDALONE_MD_IMAGE_RE.exec(trimmed);
  if (mdMatch) {
    return resolveChatImageItem(mdMatch[2] || mdMatch[3] || '', mdMatch[1], true);
  }

  const mediaMatch = STANDALONE_MEDIA_LINE_RE.exec(trimmed);
  if (mediaMatch) {
    return resolveChatImageItem(mediaMatch[1], undefined, true);
  }

  return null;
}

const INLINE_MD_IMAGE_RE = /!\[([^\]\n]*)\]\((?:<([^>\n]+)>|([^)\n]+))\)/g;
const BARE_REMOTE_IMAGE_RE = new RegExp(
  `(https?:\\/\\/[^\\s<>()"'\`]+?\\.${IMAGE_EXT_PATTERN}(?:\\?[^\\s<>()"'\`]*)?)`,
  'gi'
);
const QUOTED_LOCAL_IMAGE_PATH_RE = new RegExp(
  `[\`"']((?:file:\\/\\/\\/?[^\`"'\\n<>]+|[a-zA-Z]:\\\\[^\`"'\\n<>]+|(?:~\\/|\\.\\.?\\/|\\/)?(?:[^\`"'\\n<>\\/\\\\]+[\\/\\\\])+[^\`"'\\n<>\\/\\\\]+)\\.${IMAGE_EXT_PATTERN})[\`"']`,
  'gi'
);
const LOCAL_IMAGE_PATH_RE = new RegExp(
  `(?:^|[\\s\`"'(:])((?:file:\\/\\/\\/?[^\\s\`"'<>)]+|[a-zA-Z]:\\\\[^\\s\`"'<>)]+|(?:~\\/|\\.\\.?\\/|\\/)?(?:[a-zA-Z0-9._-]+\\/)+[a-zA-Z0-9._-]+)\\.${IMAGE_EXT_PATTERN})(?=$|[\\s\`"',):;!?])`,
  'gi'
);

/**
 * Removes fenced code blocks from raw markdown so file paths inside code snippets
 * are not misread as chat image previews.
 */
function stripFencedCodeBlocks(raw: string): string {
  return raw.replace(/```[\s\S]*?(?:```|$)/g, '\n');
}

/**
 * Extracts all unique image references (Markdown images, MEDIA: lines, bare image URLs,
 * and local image file paths — including quoted paths with spaces) from a chat message,
 * skipping fenced code blocks.
 */
export function extractMessageImages(
  raw: string,
  excludeKeys?: ReadonlySet<string>
): ChatImageItem[] {
  if (!raw) return [];
  const cleaned = stripFencedCodeBlocks(raw);
  const items: ChatImageItem[] = [];
  const seen = new Set<string>(excludeKeys);

  const pushUnique = (item: ChatImageItem | null) => {
    if (!item || seen.has(item.key)) return;
    seen.add(item.key);
    items.push(item);
  };

  // 1. MEDIA: lines
  for (const line of cleaned.split('\n')) {
    const mediaMatch = STANDALONE_MEDIA_LINE_RE.exec(line.trim());
    if (mediaMatch) {
      pushUnique(resolveChatImageItem(mediaMatch[1], undefined, true));
    }
  }

  // 2. Markdown images ![alt](src) or ![alt](<path with spaces>)
  INLINE_MD_IMAGE_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = INLINE_MD_IMAGE_RE.exec(cleaned)) !== null) {
    pushUnique(resolveChatImageItem(m[2] || m[3] || '', m[1], true));
  }

  // 3. Bare remote image URLs
  BARE_REMOTE_IMAGE_RE.lastIndex = 0;
  while ((m = BARE_REMOTE_IMAGE_RE.exec(cleaned)) !== null) {
    pushUnique(resolveChatImageItem(m[1], undefined, false));
  }

  // 4. Quoted or backticked local paths (may contain spaces, e.g. `C:\Users\My Name\shot.png`)
  QUOTED_LOCAL_IMAGE_PATH_RE.lastIndex = 0;
  while ((m = QUOTED_LOCAL_IMAGE_PATH_RE.exec(cleaned)) !== null) {
    const candidate = m[1];
    if (!candidate || /^https?:/i.test(candidate)) continue;
    pushUnique(resolveChatImageItem(candidate, undefined, false));
  }

  // 5. Unquoted local image file paths
  LOCAL_IMAGE_PATH_RE.lastIndex = 0;
  while ((m = LOCAL_IMAGE_PATH_RE.exec(cleaned)) !== null) {
    const candidate = m[1];
    if (!candidate || /^https?:/i.test(candidate)) continue;
    pushUnique(resolveChatImageItem(candidate, undefined, false));
  }

  return items;
}

export function hasMessageImageReferences(raw: string): boolean {
  return extractMessageImages(raw).length > 0;
}

export function getGalleryLayout(count: number): ImageGalleryLayout {
  if (count <= 1) return 'single';
  if (count === 2) return 'pair';
  if (count === 3) return 'trio';
  if (count === 4) return 'quad';
  return 'grid';
}

export interface ThreadMediaItem extends ChatImageItem {
  /** 1-based ordinal across the active thread (#01, #02, ...). */
  index: number;
  /** ID of the thread entry that introduced this image. */
  entryId: string;
  /** Author role ('hermes' | 'user'). */
  role: 'hermes' | 'user';
  /** Optional display timestamp from the thread entry. */
  timestamp?: string;
  /** Auto-derived folder or host bucket used for gallery filter pills. */
  group: string;
}

export interface ThreadMediaCollection {
  items: ThreadMediaItem[];
  groups: string[];
}

export function inferMediaGroup(item: ChatImageItem): string {
  if (item.rawSource.startsWith('data:image/')) return 'inline';
  if (!item.isLocalFile) {
    try {
      const u = new URL(item.rawSource);
      return u.hostname.replace(/^www\./i, '') || 'web';
    } catch {
      return 'web';
    }
  }
  const normalized = item.rawSource.replace(/\\/g, '/');
  const parts = normalized.split('/').filter(Boolean);
  if (parts.length >= 2) {
    const parent = parts[parts.length - 2];
    if (parent && parent !== '.' && parent !== '..' && !/^[a-zA-Z]:$/.test(parent)) {
      return parent;
    }
  }
  return 'local';
}

/**
 * Collects all deduplicated images across a thread's user and Hermes entries in
 * chronological order for the right-side Media Stage panel.
 */
export function collectThreadMedia(
  entries: ReadonlyArray<{
    id: string;
    role: string;
    text: string;
    timestamp?: string;
  }>
): ThreadMediaCollection {
  const items: ThreadMediaItem[] = [];
  const seen = new Set<string>();
  const groupSet = new Set<string>();

  for (const entry of entries) {
    if (entry.role !== 'hermes' && entry.role !== 'user') continue;
    const found = extractMessageImages(entry.text, seen);
    for (const img of found) {
      seen.add(img.key);
      const group = inferMediaGroup(img);
      groupSet.add(group);
      items.push({
        ...img,
        index: items.length + 1,
        entryId: entry.id,
        role: entry.role === 'user' ? 'user' : 'hermes',
        timestamp: entry.timestamp,
        group,
      });
    }
  }

  return {
    items,
    groups: Array.from(groupSet),
  };
}
