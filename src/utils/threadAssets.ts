import {
  buildPreviewHtmlDocument,
  detectPreviewableArtifact,
  inferArtifactFilename,
} from './artifactPreview';
import {
  extractImageFilename,
  extractMessageImages,
  inferMediaGroup,
  normalizeLocalImagePath,
  withImageCacheBust,
  type ChatImageItem,
} from './threadImages';

export type GameAssetKind = '3d' | 'image' | 'audio' | 'video' | 'preview';

export interface ChatAssetItem {
  /** Normalized deduplication key. */
  key: string;
  /** Asset category used for viewport rendering and filter tabs. */
  kind: GameAssetKind;
  /** Renderable src attribute (URL, /api/hermes/local-asset?path=..., /api/hermes/local-image?path=..., or empty for inline previews). */
  src: string;
  /** Original raw path, URL, or code label from the message. */
  rawSource: string;
  /** Human-readable label or alt text. */
  alt: string;
  /** Basename of the asset file (e.g. "pirate_ship.glb"). */
  filename: string;
  /** Lowercase file extension with leading dot (e.g. ".glb"), or ".html" for previews. */
  extension: string;
  /** True when backed by a local file path served via local-asset / local-image. */
  isLocalFile: boolean;
  /** Optional inline HTML document for playable code preview assets. */
  previewHtml?: string;
  /** Optional preview badge label (e.g. "HTML5 Preview", "Canvas Sandbox"). */
  previewLabel?: string;
}

export interface ThreadAssetItem extends ChatAssetItem {
  /** 1-based ordinal across the active thread (#01, #02, ...). */
  index: number;
  /** ID of the thread entry that introduced this asset. */
  entryId: string;
  /** Author role ('hermes' | 'user' | 'workspace'). */
  role: 'hermes' | 'user' | 'workspace';
  /** Optional display timestamp from the thread entry. */
  timestamp?: string;
  /** Auto-derived folder or host bucket used for gallery filter pills. */
  group: string;
  /** Optional file size in bytes (populated for workspace-browsed files). */
  sizeBytes?: number;
}

export interface ThreadAssetCollection {
  items: ThreadAssetItem[];
  groups: string[];
  countsByKind: Record<GameAssetKind, number>;
}

export const MODEL_3D_EXTENSIONS = new Set(['.glb', '.gltf', '.obj', '.stl', '.fbx', '.ply']);
export const AUDIO_EXTENSIONS = new Set(['.wav', '.mp3', '.ogg', '.flac', '.m4a']);
export const VIDEO_EXTENSIONS = new Set(['.mp4', '.webm', '.mov']);

const NON_IMAGE_EXT_PATTERN = '(?:glb|gltf|obj|stl|fbx|ply|wav|mp3|ogg|flac|m4a|mp4|webm|mov)';
const REMOTE_URL_RE = /^https?:\/\/[^\s<>()]+$/i;
const LOCAL_API_ASSET_RE = /^\/api\/hermes\/local-(?:asset|image)\?/i;

export function classifyAssetExtension(extRaw: string): GameAssetKind | null {
  const ext = extRaw.toLowerCase();
  if (MODEL_3D_EXTENSIONS.has(ext)) return '3d';
  if (AUDIO_EXTENSIONS.has(ext)) return 'audio';
  if (VIDEO_EXTENSIONS.has(ext)) return 'video';
  if (
    ext === '.png' ||
    ext === '.jpg' ||
    ext === '.jpeg' ||
    ext === '.webp' ||
    ext === '.gif' ||
    ext === '.svg' ||
    ext === '.avif' ||
    ext === '.bmp' ||
    ext === '.ico'
  ) {
    return 'image';
  }
  return null;
}

export function extractAssetExtension(raw: string): string {
  const cleaned = raw.trim().replace(/^["'`(<]+|[>"'`),.;:!?]+$/g, '');
  const withoutQuery = cleaned.split(/[?#]/)[0] || '';
  const dotIdx = withoutQuery.lastIndexOf('.');
  if (dotIdx === -1) return '';
  return withoutQuery.slice(dotIdx).toLowerCase();
}

export function formatFileSize(bytes?: number): string {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export const withAssetCacheBust = withImageCacheBust;

/**
 * Resolves a non-image game asset source (3D model, audio SFX, or video capture)
 * into a safe, renderable `ChatAssetItem`, or `null` if unsupported.
 */
export function resolveGameAssetItem(
  rawSource: string,
  alt?: string,
  allowBareFilename = false
): ChatAssetItem | null {
  const trimmed = rawSource.trim().replace(/^<|>$/g, '');
  if (!trimmed) return null;
  if (/^(?:javascript|vbscript|data:text\/html)/i.test(trimmed)) return null;

  // Already-proxied local asset endpoint
  if (LOCAL_API_ASSET_RE.test(trimmed)) {
    let decodedTarget = trimmed;
    try {
      const qIdx = trimmed.indexOf('?');
      if (qIdx !== -1) {
        const params = new URLSearchParams(trimmed.slice(qIdx + 1));
        const p = params.get('path');
        if (p) decodedTarget = p;
      }
    } catch {
      // fallback to raw
    }
    const ext = extractAssetExtension(decodedTarget);
    const kind = classifyAssetExtension(ext);
    if (!kind || kind === 'image') return null;
    const filename = extractImageFilename(decodedTarget);
    return {
      key: `asset:${decodedTarget.replace(/\\/g, '/').toLowerCase()}`,
      kind,
      src: trimmed,
      rawSource: decodedTarget,
      alt: alt?.trim() || filename,
      filename,
      extension: ext,
      isLocalFile: true,
    };
  }

  // Remote http(s) URL
  if (REMOTE_URL_RE.test(trimmed)) {
    const ext = extractAssetExtension(trimmed);
    const kind = classifyAssetExtension(ext);
    if (!kind || kind === 'image') return null;
    const filename = extractImageFilename(trimmed);
    return {
      key: trimmed,
      kind,
      src: trimmed,
      rawSource: trimmed,
      alt: alt?.trim() || filename,
      filename,
      extension: ext,
      isLocalFile: false,
    };
  }

  // Local filesystem path
  const localPath = normalizeLocalImagePath(trimmed);
  if (!localPath || localPath.includes('\0')) return null;
  const ext = extractAssetExtension(localPath);
  const kind = classifyAssetExtension(ext);
  if (!kind || kind === 'image') return null;

  const looksLikePath =
    localPath.startsWith('/') ||
    localPath.startsWith('~/') ||
    localPath.startsWith('./') ||
    localPath.startsWith('../') ||
    /^[a-zA-Z]:[\\/]/.test(localPath) ||
    /[\\/]/.test(localPath) ||
    allowBareFilename;

  if (!looksLikePath) return null;

  const filename = extractImageFilename(localPath);
  return {
    key: `asset:${localPath.replace(/\\/g, '/').toLowerCase()}`,
    kind,
    src: `/api/hermes/local-asset?path=${encodeURIComponent(localPath)}`,
    rawSource: localPath,
    alt: alt?.trim() || filename,
    filename,
    extension: ext,
    isLocalFile: true,
  };
}

/**
 * Formats an attached local file into clean Markdown so Hermes receives the
 * exact local path and the Thread Stage detects it immediately.
 */
export function formatAttachedAssetMarkdown(
  filename: string,
  localPath: string,
  kind: GameAssetKind
): string {
  const safeAlt = filename.replace(/[\[\]]/g, '').trim() || 'asset';
  const needsAngles = /[\s()]/.test(localPath);
  const target = needsAngles ? `<${localPath}>` : localPath;
  if (kind === 'image') {
    return `![${safeAlt}](${target})`;
  }
  return `[${safeAlt}](${target})`;
}

const STANDALONE_MEDIA_LINE_RE = /^MEDIA:\s*(.+)$/i;
const INLINE_MD_LINK_RE = /!?\[([^\]\n]*)\]\((?:<([^>\n]+)>|([^)\n]+))\)/g;
const BARE_REMOTE_ASSET_RE = new RegExp(
  `(https?:\\/\\/[^\\s<>()"'\`]+?\\.${NON_IMAGE_EXT_PATTERN}(?:\\?[^\\s<>()"'\`]*)?)`,
  'gi'
);
const QUOTED_LOCAL_ASSET_PATH_RE = new RegExp(
  `[\`"']((?:file:\\/\\/\\/?[^\`"'\\n<>]+|[a-zA-Z]:\\\\[^\`"'\\n<>]+|(?:~\\/|\\.\\.?\\/|\\/)?(?:[^\`"'\\n<>\\/\\\\]+[\\/\\\\])+[^\`"'\\n<>\\/\\\\]+)\\.${NON_IMAGE_EXT_PATTERN})[\`"']`,
  'gi'
);
const LOCAL_ASSET_PATH_RE = new RegExp(
  `(?:^|[\\s\`"'(:])((?:file:\\/\\/\\/?[^\\s\`"'<>)]+|[a-zA-Z]:\\\\[^\\s\`"'<>)]+|(?:~\\/|\\.\\.?\\/|\\/)?(?:[a-zA-Z0-9._-]+\\/)+[a-zA-Z0-9._-]+)\\.${NON_IMAGE_EXT_PATTERN})(?=$|[\\s\`"',):;!?])`,
  'gi'
);

function stripFencedCodeBlocks(raw: string): string {
  return raw.replace(/```[\s\S]*?(?:```|$)/g, '\n');
}

/**
 * Extracts all unique non-image game assets (3D models, audio SFX, video captures)
 * referenced in a chat message, skipping fenced code blocks.
 */
export function extractMessageGameAssets(
  raw: string,
  excludeKeys?: ReadonlySet<string>
): ChatAssetItem[] {
  if (!raw) return [];
  const cleaned = stripFencedCodeBlocks(raw);
  const items: ChatAssetItem[] = [];
  const seen = new Set<string>(excludeKeys);

  const pushUnique = (item: ChatAssetItem | null) => {
    if (!item || seen.has(item.key)) return;
    seen.add(item.key);
    items.push(item);
  };

  // 1. MEDIA: lines
  for (const line of cleaned.split('\n')) {
    const mediaMatch = STANDALONE_MEDIA_LINE_RE.exec(line.trim());
    if (mediaMatch) {
      pushUnique(resolveGameAssetItem(mediaMatch[1], undefined, true));
    }
  }

  // 2. Markdown links [label](path.glb) or ![label](path.glb)
  INLINE_MD_LINK_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = INLINE_MD_LINK_RE.exec(cleaned)) !== null) {
    pushUnique(resolveGameAssetItem(m[2] || m[3] || '', m[1], true));
  }

  // 3. Bare remote URLs
  BARE_REMOTE_ASSET_RE.lastIndex = 0;
  while ((m = BARE_REMOTE_ASSET_RE.exec(cleaned)) !== null) {
    pushUnique(resolveGameAssetItem(m[1], undefined, false));
  }

  // 4. Quoted or backticked local paths (may include spaces)
  QUOTED_LOCAL_ASSET_PATH_RE.lastIndex = 0;
  while ((m = QUOTED_LOCAL_ASSET_PATH_RE.exec(cleaned)) !== null) {
    const candidate = m[1];
    if (!candidate || /^https?:/i.test(candidate)) continue;
    pushUnique(resolveGameAssetItem(candidate, undefined, false));
  }

  // 5. Unquoted local paths
  LOCAL_ASSET_PATH_RE.lastIndex = 0;
  while ((m = LOCAL_ASSET_PATH_RE.exec(cleaned)) !== null) {
    const candidate = m[1];
    if (!candidate || /^https?:/i.test(candidate)) continue;
    pushUnique(resolveGameAssetItem(candidate, undefined, false));
  }

  return items;
}

const FENCED_CODE_BLOCK_RE = /```([a-zA-Z0-9_-]*)\r?\n([\s\S]*?)```/g;

/**
 * Extracts playable HTML5 / Canvas / SVG code blocks from a chat message so
 * they can be docked and run in the right-side Game Dev Stage.
 */
export function extractMessagePlayablePreviews(
  raw: string,
  entryId: string
): ChatAssetItem[] {
  if (!raw || !raw.includes('```')) return [];
  const items: ChatAssetItem[] = [];
  FENCED_CODE_BLOCK_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  let idx = 0;
  while ((m = FENCED_CODE_BLOCK_RE.exec(raw)) !== null) {
    const language = (m[1] || '').trim();
    const code = m[2] || '';
    const info = detectPreviewableArtifact(language, code);
    if (!info.playable) continue;
    const filename = inferArtifactFilename(language, code);
    const key = `preview:${entryId}:${idx}`;
    idx += 1;
    items.push({
      key,
      kind: 'preview',
      src: '',
      rawSource: `${info.label} · ${filename}`,
      alt: `${info.label} (${filename})`,
      filename,
      extension: extractAssetExtension(filename) || '.html',
      isLocalFile: false,
      previewHtml: buildPreviewHtmlDocument(language, code),
      previewLabel: info.label,
    });
  }
  return items;
}

function imageItemToAsset(img: ChatImageItem): ChatAssetItem {
  return {
    key: img.key,
    kind: 'image',
    src: img.src,
    rawSource: img.rawSource,
    alt: img.alt,
    filename: img.filename,
    extension: extractAssetExtension(img.filename) || '.png',
    isLocalFile: img.isLocalFile,
  };
}

export function inferAssetGroup(item: ChatAssetItem): string {
  if (item.kind === 'preview') return 'playable';
  return inferMediaGroup({
    key: item.key,
    src: item.src,
    rawSource: item.rawSource,
    alt: item.alt,
    filename: item.filename,
    isLocalFile: item.isLocalFile,
  });
}

/**
 * Collects all deduplicated game-dev assets (3D models, images/textures, audio SFX,
 * video captures, and playable HTML5/Canvas/SVG code blocks) across a thread in
 * chronological order for the right-side Game Dev Stage.
 */
export function collectThreadAssets(
  entries: ReadonlyArray<{
    id: string;
    role: string;
    text: string;
    timestamp?: string;
  }>
): ThreadAssetCollection {
  const items: ThreadAssetItem[] = [];
  const seen = new Set<string>();
  const groupSet = new Set<string>();
  const countsByKind: Record<GameAssetKind, number> = {
    '3d': 0,
    image: 0,
    audio: 0,
    video: 0,
    preview: 0,
  };

  const pushAsset = (
    asset: ChatAssetItem,
    entry: { id: string; role: string; timestamp?: string }
  ) => {
    if (seen.has(asset.key)) return;
    seen.add(asset.key);
    const group = inferAssetGroup(asset);
    groupSet.add(group);
    countsByKind[asset.kind] += 1;
    items.push({
      ...asset,
      index: items.length + 1,
      entryId: entry.id,
      role: entry.role === 'user' ? 'user' : 'hermes',
      timestamp: entry.timestamp,
      group,
    });
  };

  for (const entry of entries) {
    if (entry.role !== 'hermes' && entry.role !== 'user') continue;

    // 1. 3D Models, Audio, Video
    for (const asset of extractMessageGameAssets(entry.text, seen)) {
      pushAsset(asset, entry);
    }

    // 2. Images & Textures
    for (const img of extractMessageImages(entry.text, seen)) {
      pushAsset(imageItemToAsset(img), entry);
    }

    // 3. Playable HTML5 / Canvas / SVG code blocks
    for (const preview of extractMessagePlayablePreviews(entry.text, entry.id)) {
      pushAsset(preview, entry);
    }
  }

  return {
    items,
    groups: Array.from(groupSet),
    countsByKind,
  };
}

/**
 * Encodes a UTF-8 string into URL-safe base64 without padding (works in both Browser and Node).
 */
export function encodeBase64UrlUtf8(input: string): string {
  const bytes = new TextEncoder().encode(input);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  const b64 =
    typeof btoa === 'function'
      ? btoa(binary)
      : Buffer.from(bytes).toString('base64');
  return b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

/**
 * Builds a path-scoped local asset URL (`/api/hermes/local-dir/<encodedDir>/<filename>`)
 * so multi-file `.gltf` (external `.bin` + textures) and `.obj` + `.mtl` assets resolve
 * sibling relative URLs cleanly in Three.js loaders.
 */
export function buildLocalDirAssetUrl(localPath: string): string | null {
  const cleaned = normalizeLocalImagePath(localPath);
  if (!cleaned || cleaned.includes('\0')) return null;
  const lastSlash = Math.max(cleaned.lastIndexOf('/'), cleaned.lastIndexOf('\\'));
  if (lastSlash === -1) return null;
  const dir = cleaned.slice(0, lastSlash) || '/';
  const filename = cleaned.slice(lastSlash + 1);
  if (!filename) return null;
  return `/api/hermes/local-dir/${encodeBase64UrlUtf8(dir)}/${encodeURIComponent(filename)}`;
}

/**
 * Validates and normalizes a local dev-server or HTTPS URL for the Live Game Preview tab.
 * Accepts bare ports (`5173`), host:port (`localhost:5173`), or full `http(s)://` URLs.
 * Rejects unsafe schemes (`javascript:`, `file:`, `data:`).
 */
export function normalizeLivePreviewUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/^(?:javascript|vbscript|data|file):/i.test(trimmed)) return null;

  let candidate = trimmed;
  if (/^:?(\d{2,5})$/.test(candidate)) {
    const port = candidate.replace(/^:/, '');
    candidate = `http://localhost:${port}`;
  } else if (!/^https?:\/\//i.test(candidate)) {
    candidate = `http://${candidate}`;
  }

  try {
    const u = new URL(candidate);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    return u.toString();
  } catch {
    return null;
  }
}
