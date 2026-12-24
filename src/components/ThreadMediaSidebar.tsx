import { Suspense, lazy, memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Box,
  Check,
  ChevronLeft,
  ChevronRight,
  Clapperboard,
  Copy,
  CornerUpLeft,
  Download,
  ExternalLink,
  Film,
  FolderOpen,
  Globe,
  Monitor,
  Radio,
  Smartphone,
  Grid2X2,
  Image as ImageIcon,
  Layers,
  Loader2,
  Maximize2,
  Music,
  Camera,
  MessageSquarePlus,
  Pipette,
  Play,
  Plus,
  SkipBack,
  SkipForward,
  Repeat,
  RotateCcw,
  Search,
  Sparkles,
  SplitSquareHorizontal,
  Upload,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import {
  classifyAssetExtension,
  extractAssetExtension,
  formatFileSize,
  normalizeLivePreviewUrl,
  withAssetCacheBust,
  type GameAssetKind,
  type ThreadAssetItem,
} from '../utils/threadAssets';
import {
  formatSampledPixel,
  formatTextureChannelLabel,
  nextTextureChannel,
  stepVideoFrameTime,
  type SampledPixelInfo,
  pickDefaultComparePartner,
  TEXTURE_CHANNEL_MATRIX,
  type TextureChannelMode,
} from '../utils/gameStageTools';
import { resourceMonitorStore } from '../utils/resourceMonitor';
import { UiTabResourcePill } from './ResourceMonitorBadge';
import { StageErrorBoundary } from './StageErrorBoundary';

const AssetCompareView = lazy(() =>
  import('./AssetCompareView').then((m) => ({ default: m.AssetCompareView }))
);
const AudioWaveformPlayer = lazy(() =>
  import('./AudioWaveformPlayer').then((m) => ({ default: m.AudioWaveformPlayer }))
);
const GameModelViewer = lazy(() =>
  import('./GameModelViewer').then((m) => ({ default: m.GameModelViewer }))
);
const ShaderPlayground = lazy(() =>
  import('./ShaderPlayground').then((m) => ({ default: m.ShaderPlayground }))
);
const SpriteSheetAnimator = lazy(() =>
  import('./SpriteSheetAnimator').then((m) => ({ default: m.SpriteSheetAnimator }))
);

function StageChunkFallback({ label }: { label: string }) {
  return (
    <div className="h-[260px] w-full flex flex-col items-center justify-center gap-2 bg-[#07090E] text-zinc-400 font-mono text-[11px]">
      <Loader2 className="w-4 h-4 motion-safe-only animate-spin text-[var(--ui-accent-soft)]" />
      <span>Loading {label}…</span>
    </div>
  );
}

interface WorkspaceDirFile {
  name: string;
  path: string;
  relativePath: string;
  ext: string;
  kind: '3d' | 'image' | 'audio' | 'video';
  sizeBytes: number;
  mtimeMs: number;
  previewUrl: string;
}

interface ThreadMediaSidebarProps {
  items: ThreadAssetItem[];
  groups: string[];
  selectedKey: string | null;
  overlayMode?: boolean;
  onSelectKey: (key: string) => void;
  onClose: () => void;
  onJumpToEntry?: (entryId: string) => void;
  onAttachAssetToChat?: (asset: {
    filename: string;
    path: string;
    kind: GameAssetKind;
    previewUrl: string;
  }) => void;
  onDropAssetFiles?: (files: FileList | File[]) => void;
  externalShader?: { code: string; nonce: number } | null;
  onSendSnapshotToChat?: (dataUri: string, filename: string) => Promise<void> | void;
  onPrefillPrompt?: (prompt: string) => void;
}

function formatOrdinal(n: number): string {
  return `#${String(n).padStart(2, '0')}`;
}

function AssetKindIcon({ kind, className = 'w-3.5 h-3.5' }: { kind: GameAssetKind; className?: string }) {
  switch (kind) {
    case '3d':
      return <Box className={className} />;
    case 'audio':
      return <Music className={className} />;
    case 'video':
      return <Film className={className} />;
    case 'preview':
      return <Play className={className} />;
    default:
      return <ImageIcon className={className} />;
  }
}

function kindLabel(kind: GameAssetKind): string {
  switch (kind) {
    case '3d':
      return '3D';
    case 'image':
      return 'Images';
    case 'audio':
      return 'Audio';
    case 'video':
      return 'Video';
    case 'preview':
      return 'Playable';
  }
}

function kindBadgeColor(kind: GameAssetKind): string {
  switch (kind) {
    case '3d':
      return 'border-cyan-400/35 bg-cyan-500/15 text-cyan-200';
    case 'audio':
      return 'border-amber-400/35 bg-amber-500/15 text-amber-200';
    case 'video':
      return 'border-violet-400/35 bg-violet-500/15 text-violet-200';
    case 'preview':
      return 'border-emerald-400/35 bg-emerald-500/15 text-emerald-200';
    default:
      return 'border-white/15 bg-white/[0.06] text-zinc-200';
  }
}

const CHECKERBOARD_STYLE: React.CSSProperties = {
  backgroundImage:
    'linear-gradient(45deg, rgba(255,255,255,0.08) 25%, transparent 25%), linear-gradient(-45deg, rgba(255,255,255,0.08) 25%, transparent 25%), linear-gradient(45deg, transparent 75%, rgba(255,255,255,0.08) 75%), linear-gradient(-45deg, transparent 75%, rgba(255,255,255,0.08) 75%)',
  backgroundSize: '16px 16px',
  backgroundPosition: '0 0, 0 8px, 8px -8px, -8px 0px',
  backgroundColor: '#0c1017',
};

export const ThreadMediaSidebar = memo(function ThreadMediaSidebar({
  items,
  groups,
  selectedKey,
  overlayMode = false,
  onSelectKey,
  onClose,
  onJumpToEntry,
  onAttachAssetToChat,
  onDropAssetFiles,
  externalShader,
  onSendSnapshotToChat,
  onPrefillPrompt,
}: ThreadMediaSidebarProps) {
  const [panelTab, setPanelTab] = useState<'stage' | 'live' | 'shader' | 'files'>('stage');
  const [autoWatch, setAutoWatch] = useState(true);
  const [justAutoReloaded, setJustAutoReloaded] = useState(false);
  const [reloadToast, setReloadToast] = useState<string | null>(null);
  const lastWatchedSizeRef = useRef<number | null>(null);
  const browseAbortRef = useRef<AbortController | null>(null);
  const [liveUrlInput, setLiveUrlInput] = useState('http://localhost:5173');
  const [liveUrl, setLiveUrl] = useState('http://localhost:5173/');
  const [liveNonce, setLiveNonce] = useState(0);
  const [liveViewport, setLiveViewport] = useState<'fill' | '16:9' | 'mobile'>('fill');
  const [liveFullscreen, setLiveFullscreen] = useState(false);
  const [activeKind, setActiveKind] = useState<GameAssetKind | 'all'>('all');
  const [activeGroup, setActiveGroup] = useState<string>('all');
  const [reloadNonce, setReloadNonce] = useState(0);
  const [failedKeys, setFailedKeys] = useState<Record<string, boolean>>({});

  // Image / Texture inspection state
  const [zoomed, setZoomed] = useState(false);
  const [pixelated, setPixelated] = useState(false);
  const [checkerboard, setCheckerboard] = useState(false);
  const [tilePreview, setTilePreview] = useState(false);
  const [offsetPreview, setOffsetPreview] = useState(false);
  const offsetCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const [textureChannel, setTextureChannel] = useState<TextureChannelMode>('rgb');
  const [eyedropperOn, setEyedropperOn] = useState(false);
  const [sampledPixel, setSampledPixel] = useState<SampledPixelInfo | null>(null);
  const [copiedHex, setCopiedHex] = useState(false);
  const [sentVideoFrame, setSentVideoFrame] = useState(false);
  const samplerCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const [imgDims, setImgDims] = useState<{ w: number; h: number } | null>(null);
  const [compareMode, setCompareMode] = useState(false);
  const [compareBeforeKey, setCompareBeforeKey] = useState<string | null>(null);
  const [spriteMode, setSpriteMode] = useState(false);

  // Audio / Video inspection state
  const [mediaLoop, setMediaLoop] = useState(true);
  const [mediaRate, setMediaRate] = useState(1);
  const videoRef = useRef<HTMLVideoElement | null>(null);

  // Fullscreen & Clipboard feedback
  const [fullscreen, setFullscreen] = useState(false);
  const [copiedPath, setCopiedPath] = useState(false);
  const [copiedImg, setCopiedImg] = useState(false);

  // Locally previewed workspace/dropped asset (so user can inspect local GLBs without sending a message first)
  const [localPreviewItem, setLocalPreviewItem] = useState<ThreadAssetItem | null>(null);
  const [isDragOver, setIsDragOver] = useState(false);
  const localFileInputRef = useRef<HTMLInputElement | null>(null);

  // Desktop resizable width
  const [panelWidth, setPanelWidth] = useState(460);
  const resizingRef = useRef(false);

  // Workspace Folder Browser state
  const [browseDir, setBrowseDir] = useState('./');
  const [resolvedDir, setResolvedDir] = useState('');
  const [browseFiles, setBrowseFiles] = useState<WorkspaceDirFile[]>([]);
  const [browseLoading, setBrowseLoading] = useState(false);
  const [browseError, setBrowseError] = useState<string | null>(null);
  const [browseSearch, setBrowseSearch] = useState('');
  const [browseKind, setBrowseKind] = useState<'all' | '3d' | 'image' | 'audio' | 'video'>('all');

  // Switch straight to GLSL tab when user clicks "GLSL Lab" on a chat shader block
  useEffect(() => {
    if (externalShader?.code) {
      setPanelTab('shader');
    }
  }, [externalShader?.nonce]);

  // Reset group filter if selected group disappears on channel switch
  useEffect(() => {
    if (activeGroup !== 'all' && !groups.includes(activeGroup)) {
      setActiveGroup('all');
    }
  }, [activeGroup, groups]);

  // Clear local override when user explicitly clicks a thread item
  const handleSelectThreadKey = useCallback(
    (key: string) => {
      setLocalPreviewItem(null);
      setPanelTab('stage');
      onSelectKey(key);
    },
    [onSelectKey]
  );

  // Sync audio/video playback rate
  useEffect(() => {
    if (videoRef.current) videoRef.current.playbackRate = mediaRate;
  }, [mediaRate, selectedKey, localPreviewItem]);


  // Resize handle drag listener
  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      if (!resizingRef.current) return;
      const next = Math.max(360, Math.min(780, window.innerWidth - e.clientX));
      setPanelWidth(next);
    };
    const onUp = () => {
      if (resizingRef.current) {
        resizingRef.current = false;
        document.body.style.cursor = '';
      }
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, []);

  const fetchBrowseDir = useCallback(async (dirPath: string) => {
    browseAbortRef.current?.abort();
    const controller = new AbortController();
    browseAbortRef.current = controller;
    setBrowseLoading(true);
    setBrowseError(null);
    try {
      const resp = await fetch(`/api/hermes/asset-dir?dir=${encodeURIComponent(dirPath)}`, {
        signal: controller.signal,
      });
      const data = (await resp.json().catch(() => null)) as
        | { ok?: boolean; dir?: string; files?: WorkspaceDirFile[]; error?: string }
        | null;
      if (controller.signal.aborted) return;
      if (!resp.ok || !data?.ok) {
        setBrowseError(data?.error || 'Could not scan directory');
        setBrowseFiles([]);
      } else {
        setResolvedDir(data.dir || dirPath);
        setBrowseFiles(data.files || []);
      }
    } catch (err) {
      if (controller.signal.aborted || (err instanceof Error && err.name === 'AbortError')) return;
      setBrowseError('Failed to connect to local server');
      setBrowseFiles([]);
    } finally {
      if (!controller.signal.aborted) {
        setBrowseLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    return () => {
      browseAbortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    resourceMonitorStore.setActiveTab(panelTab);
  }, [panelTab]);

  useEffect(() => {
    if (panelTab === 'files' && !resolvedDir && !browseLoading && !browseError) {
      void fetchBrowseDir(browseDir);
    }
  }, [panelTab, resolvedDir, browseLoading, browseError, browseDir, fetchBrowseDir]);

  const activeIdx = useMemo(() => {
    if (items.length === 0) return -1;
    if (selectedKey) {
      const idx = items.findIndex((it) => it.key === selectedKey);
      if (idx !== -1) return idx;
    }
    return items.length - 1;
  }, [items, selectedKey]);

  const activeItem: ThreadAssetItem | null =
    localPreviewItem ?? (activeIdx >= 0 ? items[activeIdx] : null);

  useEffect(() => {
    setImgDims(null);
  }, [activeItem?.key]);

  // Real-time SSE file watcher for local game assets (auto-reloads on disk save with delta toast)
  useEffect(() => {
    if (
      !autoWatch ||
      panelTab !== 'stage' ||
      !activeItem?.isLocalFile ||
      !activeItem.rawSource ||
      typeof EventSource === 'undefined'
    ) {
      resourceMonitorStore.reportUiTab('stage', { openSseCount: 0 });
      return;
    }
    lastWatchedSizeRef.current = typeof activeItem.sizeBytes === 'number' ? activeItem.sizeBytes : null;
    const es = new EventSource(
      `/api/hermes/watch-asset?path=${encodeURIComponent(activeItem.rawSource)}`
    );
    resourceMonitorStore.reportUiTab('stage', { openSseCount: 1 });
    let flashTimer: number | null = null;
    let debounceTimer: number | null = null;
    const watchedFilename = activeItem.filename;

    const onChanged = (ev: MessageEvent) => {
      let nextSize: number | null = null;
      try {
        const parsed = JSON.parse(String(ev.data || '{}')) as { size?: number };
        if (typeof parsed.size === 'number' && Number.isFinite(parsed.size)) {
          nextSize = parsed.size;
        }
      } catch {
        // ignore malformed payload
      }
      if (debounceTimer) window.clearTimeout(debounceTimer);
      debounceTimer = window.setTimeout(() => {
        let deltaSuffix = '';
        if (nextSize !== null && lastWatchedSizeRef.current !== null && lastWatchedSizeRef.current > 0) {
          const pctDelta = Math.round(((nextSize - lastWatchedSizeRef.current) / lastWatchedSizeRef.current) * 100);
          if (pctDelta !== 0) {
            deltaSuffix = ` · ${pctDelta > 0 ? '+' : ''}${pctDelta}% size`;
          }
        }
        if (nextSize !== null) {
          lastWatchedSizeRef.current = nextSize;
        }
        setFailedKeys({});
        setReloadNonce((n) => n + 1);
        setJustAutoReloaded(true);
        setReloadToast(`Reloaded ${watchedFilename}${deltaSuffix}`);
        if (flashTimer) window.clearTimeout(flashTimer);
        flashTimer = window.setTimeout(() => {
          setJustAutoReloaded(false);
          setReloadToast(null);
        }, 2800);
      }, 160);
    };
    es.addEventListener('changed', onChanged as EventListener);
    return () => {
      es.removeEventListener('changed', onChanged as EventListener);
      es.close();
      resourceMonitorStore.reportUiTab('stage', { openSseCount: 0 });
      if (debounceTimer) window.clearTimeout(debounceTimer);
      if (flashTimer) window.clearTimeout(flashTimer);
    };
  }, [autoWatch, panelTab, activeItem?.isLocalFile, activeItem?.rawSource, activeItem?.filename, activeItem?.sizeBytes]);

  const activeSrc =
    activeItem && activeItem.src
      ? withAssetCacheBust(activeItem.src, reloadNonce)
      : '';

  // Render 50% X/Y toroidal offset texture wrap check (Photoshop/GIMP Filter -> Offset)
  useEffect(() => {
    if (!offsetPreview || !activeItem || activeItem.kind !== 'image') return;
    let cancelled = false;
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      if (cancelled) return;
      const canvas = offsetCanvasRef.current;
      if (!canvas) return;
      const w = img.naturalWidth || 256;
      const h = img.naturalHeight || 256;
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      const hx = Math.floor(w / 2);
      const hy = Math.floor(h / 2);
      ctx.clearRect(0, 0, w, h);
      // 4 toroidal quadrants putting original edges dead-center
      ctx.drawImage(img, 0, 0, w - hx, h - hy, hx, hy, w - hx, h - hy);
      ctx.drawImage(img, w - hx, 0, hx, h - hy, 0, hy, hx, h - hy);
      ctx.drawImage(img, 0, h - hy, w - hx, hy, hx, 0, w - hx, hy);
      ctx.drawImage(img, w - hx, h - hy, hx, hy, 0, 0, hx, hy);
      // Subtle dashed seam crosshair at center
      ctx.save();
      ctx.strokeStyle = 'rgba(56, 189, 248, 0.45)';
      ctx.lineWidth = Math.max(1, Math.round(Math.min(w, h) / 256));
      ctx.setLineDash([6, 6]);
      ctx.beginPath();
      ctx.moveTo(hx, 0);
      ctx.lineTo(hx, h);
      ctx.moveTo(0, hy);
      ctx.lineTo(w, hy);
      ctx.stroke();
      ctx.restore();
    };
    img.src = activeSrc;
    return () => {
      cancelled = true;
    };
  }, [offsetPreview, activeItem, activeSrc]);


  const sameKindCandidates = useMemo(() => {
    if (!activeItem || (activeItem.kind !== 'image' && activeItem.kind !== '3d')) return [];
    const base = items.filter((it) => it.kind === activeItem.kind);
    if (localPreviewItem && !base.some((it) => it.key === localPreviewItem.key)) {
      return [...base, localPreviewItem];
    }
    return base;
  }, [items, activeItem, localPreviewItem]);

  const compareBeforeItem = useMemo(() => {
    if (!activeItem || sameKindCandidates.length < 2) return null;
    if (compareBeforeKey && compareBeforeKey !== activeItem.key) {
      const explicit = sameKindCandidates.find((c) => c.key === compareBeforeKey);
      if (explicit) return explicit;
    }
    return pickDefaultComparePartner(sameKindCandidates, activeItem);
  }, [activeItem, sameKindCandidates, compareBeforeKey]);

  useEffect(() => {
    if (!activeItem || activeItem.kind !== 'image') {
      setSpriteMode(false);
      setTextureChannel('rgb');
      setSampledPixel(null);
      samplerCanvasRef.current = null;
    }
    if (!compareBeforeItem) {
      setCompareMode(false);
    }
  }, [activeItem?.key, activeItem?.kind, compareBeforeItem]);

  const availableKinds = useMemo(() => {
    const present = new Set<GameAssetKind>();
    for (const it of items) present.add(it.kind);
    return (['3d', 'image', 'audio', 'video', 'preview'] as GameAssetKind[]).filter((k) =>
      present.has(k)
    );
  }, [items]);

  const filteredItems = useMemo(() => {
    return items.filter((it) => {
      if (activeKind !== 'all' && it.kind !== activeKind) return false;
      if (activeGroup !== 'all' && it.group !== activeGroup) return false;
      return true;
    });
  }, [items, activeKind, activeGroup]);

  const filteredBrowseFiles = useMemo(() => {
    const q = browseSearch.trim().toLowerCase();
    return browseFiles.filter((f) => {
      if (browseKind !== 'all' && f.kind !== browseKind) return false;
      if (q && !f.relativePath.toLowerCase().includes(q) && !f.name.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [browseFiles, browseKind, browseSearch]);

  useEffect(() => {
    if (!fullscreen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setFullscreen(false);
      } else if (e.key === 'ArrowRight' && items.length > 1 && activeIdx >= 0 && !localPreviewItem) {
        onSelectKey(items[(activeIdx + 1) % items.length].key);
      } else if (e.key === 'ArrowLeft' && items.length > 1 && activeIdx >= 0 && !localPreviewItem) {
        onSelectKey(items[(activeIdx - 1 + items.length) % items.length].key);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [fullscreen, items, activeIdx, onSelectKey, localPreviewItem]);

  const markFailed = (key: string) => {
    setFailedKeys((prev) => (prev[key] ? prev : { ...prev, [key]: true }));
  };

  const handleReload = () => {
    setFailedKeys({});
    setReloadNonce((n) => n + 1);
  };

  const handleCopyPath = () => {
    if (!activeItem) return;
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(activeItem.rawSource).catch(() => {});
    }
    setCopiedPath(true);
    window.setTimeout(() => setCopiedPath(false), 1500);
  };

  const handleCopyImage = async () => {
    if (!activeItem || activeItem.kind !== 'image' || typeof navigator === 'undefined') return;
    const ClipboardItemCtor = (
      window as unknown as { ClipboardItem?: new (items: Record<string, Blob>) => ClipboardItem }
    ).ClipboardItem;
    if (!navigator.clipboard?.write || !ClipboardItemCtor) {
      handleCopyPath();
      return;
    }
    try {
      const resp = await fetch(activeSrc);
      const blob = await resp.blob();
      const mime = blob.type || 'image/png';
      await navigator.clipboard.write([new ClipboardItemCtor({ [mime]: blob })]);
      setCopiedImg(true);
      window.setTimeout(() => setCopiedImg(false), 1500);
    } catch {
      handleCopyPath();
    }
  };

  const handleLocalFileInspect = (files: FileList | File[]) => {
    const arr = Array.from(files);
    if (arr.length === 0) return;

    // Preview the first supported game asset immediately via ObjectURL
    for (const file of arr) {
      const ext = extractAssetExtension(file.name);
      const kind =
        classifyAssetExtension(ext) ||
        (file.type.startsWith('image/')
          ? 'image'
          : file.type.startsWith('audio/')
          ? 'audio'
          : file.type.startsWith('video/')
          ? 'video'
          : null);
      if (!kind) continue;
      const blobUrl = URL.createObjectURL(file);
      setLocalPreviewItem({
        key: `dropped:${file.name}:${file.size}:${file.lastModified}`,
        kind,
        src: blobUrl,
        rawSource: file.name,
        alt: file.name,
        filename: file.name,
        extension: ext || '.glb',
        isLocalFile: false,
        index: 0,
        entryId: '',
        role: 'workspace',
        group: 'dropped',
        sizeBytes: file.size,
      });
      setPanelTab('stage');
      break;
    }

    // Also forward to composer upload handler so user can immediately reference it in chat
    onDropAssetFiles?.(arr);
  };

  const openWorkspaceFileInStage = (file: WorkspaceDirFile) => {
    setLocalPreviewItem({
      key: `ws:${file.path.replace(/\\/g, '/').toLowerCase()}`,
      kind: file.kind,
      src: file.previewUrl,
      rawSource: file.path,
      alt: file.name,
      filename: file.name,
      extension: file.ext,
      isLocalFile: true,
      index: 0,
      entryId: '',
      role: 'workspace',
      group: 'workspace',
      sizeBytes: file.sizeBytes,
    });
    setPanelTab('stage');
  };

  const sampleImageAtEvent = useCallback(
    (e: React.MouseEvent<HTMLImageElement>) => {
      if (!eyedropperOn) return null;
      const img = e.currentTarget;
      const nw = img.naturalWidth;
      const nh = img.naturalHeight;
      if (nw <= 0 || nh <= 0) return null;
      const rect = img.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return null;
      const relX = Math.max(0, Math.min(0.9999, (e.clientX - rect.left) / rect.width));
      const relY = Math.max(0, Math.min(0.9999, (e.clientY - rect.top) / rect.height));
      const px = Math.floor(relX * nw);
      const py = Math.floor(relY * nh);

      let canvas = samplerCanvasRef.current;
      if (!canvas || canvas.width !== nw || canvas.height !== nh) {
        canvas = document.createElement('canvas');
        canvas.width = nw;
        canvas.height = nh;
        const cctx = canvas.getContext('2d', { willReadFrequently: true });
        if (!cctx) return null;
        try {
          cctx.drawImage(img, 0, 0, nw, nh);
          samplerCanvasRef.current = canvas;
        } catch {
          return null;
        }
      }
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) return null;
      try {
        const data = ctx.getImageData(px, py, 1, 1).data;
        const info = formatSampledPixel(px, py, data[0], data[1], data[2], data[3]);
        setSampledPixel(info);
        return info;
      } catch {
        return null;
      }
    },
    [eyedropperOn]
  );

  const handleStepVideoFrame = (deltaFrames: number) => {
    const vid = videoRef.current;
    if (!vid) return;
    vid.pause();
    vid.currentTime = stepVideoFrameTime(vid.currentTime, deltaFrames, vid.duration, 30);
  };

  const handleGrabVideoFrame = async (downloadOnly = false) => {
    const vid = videoRef.current;
    if (!vid || vid.videoWidth <= 0 || vid.videoHeight <= 0 || !activeItem) return;
    const canvas = document.createElement('canvas');
    canvas.width = vid.videoWidth;
    canvas.height = vid.videoHeight;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    try {
      ctx.drawImage(vid, 0, 0, canvas.width, canvas.height);
      const dataUrl = canvas.toDataURL('image/png');
      const stem = activeItem.filename.replace(/\.[^.]+$/, '') || 'video';
      const tsTag = Math.round(vid.currentTime * 100);
      const frameName = `${stem}-frame-${tsTag}.png`;
      if (downloadOnly || !onSendSnapshotToChat) {
        const a = document.createElement('a');
        a.href = dataUrl;
        a.download = frameName;
        document.body.appendChild(a);
        a.click();
        a.remove();
        return;
      }
      await onSendSnapshotToChat(dataUrl, frameName);
      setSentVideoFrame(true);
      window.setTimeout(() => setSentVideoFrame(false), 1600);
    } catch {
      // ignore cross-origin taint errors
    }
  };

  const stepPrev = () => {
    if (items.length <= 1 || activeIdx < 0) return;
    setLocalPreviewItem(null);
    onSelectKey(items[(activeIdx - 1 + items.length) % items.length].key);
  };

  const stepNext = () => {
    if (items.length <= 1 || activeIdx < 0) return;
    setLocalPreviewItem(null);
    onSelectKey(items[(activeIdx + 1) % items.length].key);
  };

  const containerClass = overlayMode
    ? 'fixed inset-y-0 right-0 z-40 w-[min(94vw,520px)] border-l border-white/14 bg-[#0A0D13]/96 backdrop-blur-xl shadow-[-16px_0_48px_rgba(0,0,0,0.72)] flex flex-col overflow-hidden'
    : 'relative shrink-0 h-full border-l border-white/[0.08] bg-[#0A0D13]/92 backdrop-blur-xl flex flex-col overflow-hidden';

  return (
    <>
      <aside
        data-testid="thread-media-sidebar"
        aria-label="Game dev asset stage"
        style={overlayMode ? undefined : { width: `${panelWidth}px` }}
        onDragOver={(e) => {
          e.preventDefault();
          if (!isDragOver) setIsDragOver(true);
        }}
        onDragLeave={(e) => {
          if (e.currentTarget === e.target) setIsDragOver(false);
        }}
        onDrop={(e) => {
          e.preventDefault();
          setIsDragOver(false);
          if (e.dataTransfer?.files?.length) {
            handleLocalFileInspect(e.dataTransfer.files);
          }
        }}
        className={containerClass}
      >
        {/* Desktop Left-Edge Resize Handle */}
        {!overlayMode && (
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label="Resize game dev stage"
            onMouseDown={() => {
              resizingRef.current = true;
              document.body.style.cursor = 'col-resize';
            }}
            className="absolute inset-y-0 left-0 w-1.5 z-30 cursor-col-resize hover:bg-[rgba(var(--ui-accent-rgb),0.45)] transition-colors"
          />
        )}

        {/* Drag-and-Drop Overlay */}
        {isDragOver && (
          <div className="absolute inset-0 z-40 bg-[#070B14]/90 backdrop-blur-md border-2 border-dashed border-[var(--ui-accent)] flex flex-col items-center justify-center gap-2 pointer-events-none p-6 text-center">
            <Box className="w-8 h-8 text-[var(--ui-accent-soft)]" />
            <div className="text-sm font-semibold text-white">Drop 3D Model or Game Asset</div>
            <div className="font-mono text-[11px] text-zinc-400">
              .glb · .gltf · .obj · .stl · textures · .wav · .mp3 · .mp4
            </div>
          </div>
        )}

        {/* Hidden File Picker for quick local inspection */}
        <input
          ref={localFileInputRef}
          type="file"
          multiple
          accept=".glb,.gltf,.obj,.stl,.fbx,.ply,.wav,.mp3,.ogg,.flac,.m4a,.mp4,.webm,.mov,image/*"
          className="hidden"
          onChange={(e) => {
            if (e.target.files?.length) {
              handleLocalFileInspect(e.target.files);
              e.target.value = '';
            }
          }}
        />

        {/* Row 1: Header Bar (Mode Switcher + Active Filename + Actions + Close) */}
        <div className="flex items-center justify-between gap-2 px-3.5 py-2.5 border-b border-white/[0.08] shrink-0">
          <div className="flex items-center gap-1.5 min-w-0">
            <div className="inline-flex items-center rounded-lg border border-white/10 bg-white/[0.03] p-0.5 shrink-0">
              <button
                type="button"
                data-testid="stage-tab-inspector"
                onClick={() => setPanelTab('stage')}
                className={`px-2 py-1 rounded-md font-mono text-[10.5px] inline-flex items-center gap-1 transition-colors cursor-pointer ${
                  panelTab === 'stage'
                    ? 'bg-[rgba(var(--ui-accent-rgb),0.22)] text-white'
                    : 'text-zinc-400 hover:text-white'
                }`}
              >
                <Box className="w-3 h-3 text-[var(--ui-accent-soft)]" />
                <span>Stage</span>
                {items.length > 0 && (
                  <span className="text-[9.5px] text-zinc-300 tabular-nums">{items.length}</span>
                )}
              </button>
              <button
                type="button"
                data-testid="stage-tab-live"
                onClick={() => setPanelTab('live')}
                className={`px-2 py-1 rounded-md font-mono text-[10.5px] inline-flex items-center gap-1 transition-colors cursor-pointer ${
                  panelTab === 'live'
                    ? 'bg-[rgba(var(--ui-accent-rgb),0.22)] text-white'
                    : 'text-zinc-400 hover:text-white'
                }`}
              >
                <Globe className="w-3 h-3" />
                <span>Live</span>
              </button>
              <button
                type="button"
                data-testid="stage-tab-shader"
                onClick={() => setPanelTab('shader')}
                className={`px-2 py-1 rounded-md font-mono text-[10.5px] inline-flex items-center gap-1 transition-colors cursor-pointer ${
                  panelTab === 'shader'
                    ? 'bg-[rgba(var(--ui-accent-rgb),0.22)] text-white'
                    : 'text-zinc-400 hover:text-white'
                }`}
              >
                <Sparkles className="w-3 h-3" />
                <span>GLSL</span>
              </button>
              <button
                type="button"
                data-testid="stage-tab-files"
                onClick={() => setPanelTab('files')}
                className={`px-2 py-1 rounded-md font-mono text-[10.5px] inline-flex items-center gap-1 transition-colors cursor-pointer ${
                  panelTab === 'files'
                    ? 'bg-[rgba(var(--ui-accent-rgb),0.22)] text-white'
                    : 'text-zinc-400 hover:text-white'
                }`}
              >
                <FolderOpen className="w-3 h-3" />
                <span>Files</span>
              </button>
            </div>

            {panelTab === 'stage' && activeItem && (
              <span className="font-mono text-[11px] font-medium text-zinc-200 truncate">
                {activeItem.filename}
              </span>
            )}
          </div>

          <div className="flex items-center gap-1 shrink-0">
            <UiTabResourcePill tabId={panelTab} />
            <button
              type="button"
              onClick={() => localFileInputRef.current?.click()}
              title="Inspect local .glb / asset file"
              className="h-7 px-2 rounded-lg border border-white/10 bg-white/[0.03] hover:bg-white/[0.09] text-[11px] text-zinc-300 hover:text-white inline-flex items-center gap-1 transition-colors cursor-pointer"
            >
              <Upload className="w-3 h-3" />
              <span className="hidden xl:inline">Load</span>
            </button>
            {activeItem && activeSrc && (
              <>
                <a
                  href={activeSrc}
                  target="_blank"
                  rel="noopener noreferrer"
                  title="Open asset in new tab"
                  className="h-7 w-7 rounded-lg border border-white/10 bg-white/[0.03] hover:bg-white/[0.09] text-zinc-300 hover:text-white inline-flex items-center justify-center transition-colors"
                >
                  <ExternalLink className="w-3 h-3" />
                </a>
                <a
                  href={activeSrc}
                  download={activeItem.filename}
                  title="Download asset"
                  className="h-7 w-7 rounded-lg border border-white/10 bg-white/[0.03] hover:bg-white/[0.09] text-zinc-300 hover:text-white inline-flex items-center justify-center transition-colors"
                >
                  <Download className="w-3 h-3" />
                </a>
              </>
            )}
            <button
              type="button"
              data-testid="thread-media-sidebar-close"
              aria-label="Close game dev stage"
              onClick={onClose}
              className="w-7 h-7 rounded-lg text-zinc-400 hover:text-white hover:bg-white/[0.08] inline-flex items-center justify-center transition-colors cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {reloadToast && (
          <div
            role="status"
            data-testid="stage-reload-toast"
            className="mx-3 mt-2 px-2.5 py-1 rounded-lg border border-emerald-400/35 bg-emerald-500/12 font-mono text-[10px] text-emerald-200 flex items-center justify-between gap-2 shrink-0"
          >
            <span className="truncate">{reloadToast}</span>
            <button
              type="button"
              onClick={() => setReloadToast(null)}
              aria-label="Dismiss reload notice"
              className="text-emerald-300/70 hover:text-white cursor-pointer"
            >
              <X className="w-3 h-3" />
            </button>
          </div>
        )}

        {/* ===================== LIVE DEV SERVER PREVIEW TAB ===================== */}
        {panelTab === 'live' && (
          <div data-testid="game-live-server-tab" className="flex-1 min-h-0 flex flex-col overflow-hidden">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const norm = normalizeLivePreviewUrl(liveUrlInput);
                if (norm) {
                  setLiveUrl(norm);
                  setLiveUrlInput(norm);
                  setLiveNonce((n) => n + 1);
                }
              }}
              className="p-3 border-b border-white/[0.07] space-y-2 shrink-0 bg-black/20"
            >
              <div className="flex items-center gap-1.5">
                <input
                  type="text"
                  value={liveUrlInput}
                  onChange={(e) => setLiveUrlInput(e.target.value)}
                  placeholder="http://localhost:5173 or port (e.g. 5173)"
                  aria-label="Live game dev server URL"
                  className="flex-1 min-w-0 h-8 rounded-lg border border-white/12 bg-[#0D111A] px-2.5 font-mono text-[11px] text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-[var(--ui-accent)]"
                />
                <button
                  type="submit"
                  className="h-8 px-2.5 rounded-lg border border-[rgba(var(--ui-accent-rgb),0.45)] bg-[rgba(var(--ui-accent-rgb),0.16)] hover:bg-[rgba(var(--ui-accent-rgb),0.26)] font-mono text-[11px] text-white cursor-pointer transition-colors shrink-0"
                >
                  Go
                </button>
                <button
                  type="button"
                  onClick={() => setLiveNonce((n) => n + 1)}
                  title="Reload live game viewport"
                  className="h-8 w-8 rounded-lg border border-white/10 bg-white/[0.03] hover:bg-white/[0.09] text-zinc-300 hover:text-white inline-flex items-center justify-center cursor-pointer shrink-0"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                </button>
                <a
                  href={liveUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  title="Open dev server in new tab"
                  className="h-8 w-8 rounded-lg border border-white/10 bg-white/[0.03] hover:bg-white/[0.09] text-zinc-300 hover:text-white inline-flex items-center justify-center shrink-0"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                </a>
                <button
                  type="button"
                  onClick={() => setLiveFullscreen(true)}
                  title="Fullscreen live game viewport"
                  className="h-8 w-8 rounded-lg border border-white/10 bg-white/[0.03] hover:bg-white/[0.09] text-zinc-300 hover:text-white inline-flex items-center justify-center cursor-pointer shrink-0"
                >
                  <Maximize2 className="w-3.5 h-3.5" />
                </button>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-1.5">
                <div className="flex flex-wrap items-center gap-1">
                  {[
                    { label: ':5173 Vite', url: 'http://localhost:5173/' },
                    { label: ':3000', url: 'http://localhost:3000/' },
                    { label: ':8080', url: 'http://localhost:8080/' },
                    { label: ':4173', url: 'http://localhost:4173/' },
                  ].map((preset) => (
                    <button
                      key={preset.url}
                      type="button"
                      onClick={() => {
                        setLiveUrlInput(preset.url);
                        setLiveUrl(preset.url);
                        setLiveNonce((n) => n + 1);
                      }}
                      className={`px-2 py-0.5 rounded-md border font-mono text-[10px] cursor-pointer transition-colors ${
                        liveUrl === preset.url
                          ? 'border-[rgba(var(--ui-accent-rgb),0.55)] bg-[rgba(var(--ui-accent-rgb),0.18)] text-white'
                          : 'border-white/10 bg-white/[0.03] text-zinc-300 hover:text-white'
                      }`}
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>
                <div className="inline-flex items-center gap-1">
                  {(
                    [
                      { id: 'fill', label: 'Fill', icon: Monitor },
                      { id: '16:9', label: '16:9', icon: null },
                      { id: 'mobile', label: 'Mobile', icon: Smartphone },
                    ] as const
                  ).map((vp) => {
                    const Icon = vp.icon;
                    return (
                      <button
                        key={vp.id}
                        type="button"
                        onClick={() => setLiveViewport(vp.id)}
                        className={`px-1.5 py-0.5 rounded border font-mono text-[10px] inline-flex items-center gap-1 cursor-pointer transition-colors ${
                          liveViewport === vp.id
                            ? 'border-[rgba(var(--ui-accent-rgb),0.55)] bg-[rgba(var(--ui-accent-rgb),0.18)] text-white'
                            : 'border-white/10 bg-white/[0.03] text-zinc-400 hover:text-white'
                        }`}
                      >
                        {Icon && <Icon className="w-2.5 h-2.5" />}
                        <span>{vp.label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            </form>

            <div className="flex-1 min-h-0 bg-[#05070B] flex items-center justify-center p-2 overflow-auto cyber-scroll">
              <div
                className={
                  liveViewport === 'mobile'
                    ? 'w-[375px] h-[680px] max-w-full max-h-full rounded-2xl border border-white/15 overflow-hidden bg-black shadow-2xl'
                    : liveViewport === '16:9'
                    ? 'w-full aspect-video max-h-full rounded-xl border border-white/12 overflow-hidden bg-black shadow-xl'
                    : 'w-full h-full rounded-lg border border-white/10 overflow-hidden bg-black'
                }
              >
                <iframe
                  key={`${liveUrl}-${liveNonce}`}
                  title="Live Local Game Dev Server"
                  src={liveUrl}
                  allow="autoplay; fullscreen; gamepad; pointer-lock"
                  className="w-full h-full border-0 block"
                />
              </div>
            </div>
          </div>
        )}

        {/* ===================== GLSL SHADER PLAYGROUND TAB ===================== */}
        {panelTab === 'shader' && (
          <StageErrorBoundary label="GLSL Shader Lab">
            <Suspense fallback={<StageChunkFallback label="GLSL Shader Lab" />}>
              <ShaderPlayground externalShader={externalShader} onSendSnapshotToChat={onSendSnapshotToChat} onPrefillPrompt={onPrefillPrompt} />
            </Suspense>
          </StageErrorBoundary>
        )}

        {/* ===================== WORKSPACE FILES BROWSER TAB ===================== */}
        {panelTab === 'files' && (
          <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
            {/* Directory Path Bar */}
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void fetchBrowseDir(browseDir);
              }}
              className="p-3 border-b border-white/[0.07] space-y-2 shrink-0 bg-black/20"
            >
              <div className="flex items-center gap-1.5">
                <input
                  type="text"
                  value={browseDir}
                  onChange={(e) => setBrowseDir(e.target.value)}
                  placeholder="Enter local folder (e.g. ./public/assets or C:\Projects\Game)"
                  aria-label="Workspace asset folder path"
                  className="flex-1 min-w-0 h-8 rounded-lg border border-white/12 bg-[#0D111A] px-2.5 font-mono text-[11px] text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-[var(--ui-accent)]"
                />
                <button
                  type="submit"
                  className="h-8 px-2.5 rounded-lg border border-[rgba(var(--ui-accent-rgb),0.45)] bg-[rgba(var(--ui-accent-rgb),0.16)] hover:bg-[rgba(var(--ui-accent-rgb),0.26)] font-mono text-[11px] text-white cursor-pointer transition-colors shrink-0"
                >
                  Scan
                </button>
              </div>
              <div className="flex flex-wrap items-center gap-1">
                {[
                  { label: 'Project ./', path: './' },
                  { label: 'public/', path: './public' },
                  { label: 'Uploads', path: '~/.hermes/uploads' },
                ].map((q) => (
                  <button
                    key={q.path}
                    type="button"
                    onClick={() => {
                      setBrowseDir(q.path);
                      void fetchBrowseDir(q.path);
                    }}
                    className="px-2 py-0.5 rounded-md border border-white/10 bg-white/[0.03] hover:bg-white/[0.08] font-mono text-[10px] text-zinc-300 hover:text-white cursor-pointer transition-colors"
                  >
                    {q.label}
                  </button>
                ))}
              </div>
              <div className="flex items-center gap-1.5">
                <div className="relative flex-1 min-w-0">
                  <Search className="w-3 h-3 text-zinc-500 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={browseSearch}
                    onChange={(e) => setBrowseSearch(e.target.value)}
                    placeholder="Filter files..."
                    className="w-full h-7 rounded-lg border border-white/10 bg-black/35 pl-7 pr-2 font-mono text-[11px] text-zinc-200 placeholder:text-zinc-500 focus:outline-none focus:border-white/25"
                  />
                </div>
                {(['all', '3d', 'image', 'audio', 'video'] as const).map((k) => (
                  <button
                    key={k}
                    type="button"
                    onClick={() => setBrowseKind(k)}
                    className={`h-7 px-2 rounded-md border font-mono text-[10px] capitalize cursor-pointer transition-colors ${
                      browseKind === k
                        ? 'border-[rgba(var(--ui-accent-rgb),0.55)] bg-[rgba(var(--ui-accent-rgb),0.18)] text-white'
                        : 'border-white/10 bg-white/[0.02] text-zinc-400 hover:text-white'
                    }`}
                  >
                    {k === 'all' ? 'All' : k === '3d' ? '3D' : k}
                  </button>
                ))}
              </div>
            </form>

            {/* Scanned File List */}
            <div className="flex-1 min-h-0 overflow-y-auto cyber-scroll p-3 space-y-1.5">
              {resolvedDir && (
                <div className="font-mono text-[10px] text-zinc-500 truncate px-0.5 pb-1">
                  {resolvedDir} ({filteredBrowseFiles.length} assets)
                </div>
              )}

              {browseLoading && (
                <div className="py-12 flex flex-col items-center justify-center gap-2 text-zinc-400">
                  <Loader2 className="w-5 h-5 motion-safe-only animate-spin text-[var(--ui-accent-soft)]" />
                  <span className="font-mono text-xs">Scanning game assets…</span>
                </div>
              )}

              {browseError && !browseLoading && (
                <div className="rounded-xl border border-rose-400/25 bg-rose-500/10 p-3 font-mono text-xs text-rose-200">
                  {browseError}
                </div>
              )}

              {!browseLoading && !browseError && filteredBrowseFiles.length === 0 && (
                <div className="py-10 text-center space-y-2">
                  <FolderOpen className="w-6 h-6 text-zinc-600 mx-auto" />
                  <div className="font-mono text-xs text-zinc-400">
                    No 3D models, textures, audio, or video found here.
                  </div>
                  <div className="font-mono text-[10.5px] text-zinc-500">
                    Try another folder path or drag & drop a .glb onto this panel.
                  </div>
                </div>
              )}

              {!browseLoading &&
                filteredBrowseFiles.map((file) => (
                  <div
                    key={file.path}
                    className="group/row flex items-center justify-between gap-2 rounded-lg border border-white/[0.08] bg-[#0D1017] hover:border-white/22 px-2.5 py-2 transition-colors"
                  >
                    <button
                      type="button"
                      onClick={() => openWorkspaceFileInStage(file)}
                      className="flex items-center gap-2.5 min-w-0 flex-1 text-left cursor-pointer"
                    >
                      {file.kind === 'image' ? (
                        <img
                          src={file.previewUrl}
                          alt={file.name}
                          loading="lazy"
                          className="w-9 h-9 rounded-md object-cover bg-black/50 border border-white/10 shrink-0"
                        />
                      ) : (
                        <div
                          className={`w-9 h-9 rounded-md border flex flex-col items-center justify-center shrink-0 ${kindBadgeColor(
                            file.kind
                          )}`}
                        >
                          <AssetKindIcon kind={file.kind} className="w-3.5 h-3.5" />
                          <span className="font-mono text-[8px] uppercase leading-none mt-0.5">
                            {file.ext.replace('.', '')}
                          </span>
                        </div>
                      )}
                      <div className="min-w-0 flex-1">
                        <div className="font-mono text-[11.5px] text-zinc-100 group-hover/row:text-white truncate">
                          {file.name}
                        </div>
                        <div className="font-mono text-[10px] text-zinc-500 truncate">
                          {file.relativePath} · {formatFileSize(file.sizeBytes)}
                        </div>
                      </div>
                    </button>

                    {onAttachAssetToChat && (
                      <button
                        type="button"
                        onClick={() =>
                          onAttachAssetToChat({
                            filename: file.name,
                            path: file.path,
                            kind: file.kind,
                            previewUrl: file.previewUrl,
                          })
                        }
                        title="Attach asset path to chat composer"
                        className="h-7 px-2 rounded-md border border-white/10 bg-white/[0.04] hover:bg-[rgba(var(--ui-accent-rgb),0.2)] hover:border-[rgba(var(--ui-accent-rgb),0.45)] font-mono text-[10px] text-zinc-300 hover:text-white inline-flex items-center gap-1 shrink-0 transition-colors cursor-pointer"
                      >
                        <Plus className="w-3 h-3" />
                        <span>Chat</span>
                      </button>
                    )}
                  </div>
                ))}
            </div>
          </div>
        )}

        {/* ===================== STAGE INSPECTOR TAB ===================== */}
        {panelTab === 'stage' && (
          <>
            {/* Row 2: Top Horizontal Filmstrip */}
            {items.length > 1 && (
              <div
                data-testid="thread-media-filmstrip"
                className="flex items-center gap-1.5 px-3 py-2 border-b border-white/[0.07] bg-black/25 overflow-x-auto cyber-scroll shrink-0"
              >
                {items.map((item) => {
                  const isSelected = !localPreviewItem && item.key === activeItem?.key;
                  return (
                    <button
                      key={item.key}
                      type="button"
                      onClick={() => handleSelectThreadKey(item.key)}
                      title={`${formatOrdinal(item.index)} ${item.filename}`}
                      className={`relative h-10 w-14 rounded-md overflow-hidden border shrink-0 transition-opacity cursor-pointer flex items-center justify-center bg-[#090C12] ${
                        isSelected
                          ? 'border-[var(--ui-accent)] opacity-100 ring-1 ring-[rgba(var(--ui-accent-rgb),0.45)]'
                          : 'border-white/10 opacity-65 hover:opacity-100'
                      }`}
                    >
                      {item.kind === 'image' ? (
                        <img
                          src={withAssetCacheBust(item.src, reloadNonce)}
                          alt={item.alt}
                          loading="lazy"
                          className="w-full h-full object-cover bg-black/60 block"
                        />
                      ) : (
                        <div className="flex flex-col items-center justify-center gap-0.5 text-zinc-200">
                          <AssetKindIcon kind={item.kind} className="w-3.5 h-3.5 text-[var(--ui-accent-soft)]" />
                          <span className="font-mono text-[8.5px] uppercase text-zinc-400">
                            {item.kind === 'preview' ? 'PLAY' : item.extension.replace('.', '')}
                          </span>
                        </div>
                      )}
                    </button>
                  );
                })}
              </div>
            )}

            {/* Row 3: Scrollable Hero Stage + Filters + Numbered Asset Grid */}
            <div className="flex-1 min-h-0 overflow-y-auto cyber-scroll p-3.5 space-y-3.5">
              {!activeItem ? (
                /* Empty Game Dev Dropzone */
                <div
                  data-testid="game-stage-empty"
                  className="rounded-xl border border-dashed border-white/15 bg-[#0D111A]/80 p-6 flex flex-col items-center justify-center text-center gap-3 min-h-[280px]"
                >
                  <div className="w-11 h-11 rounded-2xl border border-[rgba(var(--ui-accent-rgb),0.35)] bg-[rgba(var(--ui-accent-rgb),0.12)] flex items-center justify-center text-[var(--ui-accent-soft)]">
                    <Box className="w-5 h-5" />
                  </div>
                  <div className="space-y-1">
                    <div className="text-sm font-semibold text-white">Game Dev Asset Stage</div>
                    <p className="text-xs text-zinc-400 max-w-[280px] leading-relaxed">
                      Drop <code className="font-mono text-zinc-200">.glb</code>,{' '}
                      <code className="font-mono text-zinc-200">.gltf</code>,{' '}
                      <code className="font-mono text-zinc-200">.obj</code>,{' '}
                      <code className="font-mono text-zinc-200">.stl</code>, textures, SFX, or
                      playtest videos here — or mention any local asset path in chat.
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => localFileInputRef.current?.click()}
                      className="h-8 px-3 rounded-lg border border-[rgba(var(--ui-accent-rgb),0.5)] bg-[rgba(var(--ui-accent-rgb),0.18)] hover:bg-[rgba(var(--ui-accent-rgb),0.28)] font-mono text-[11px] text-white inline-flex items-center gap-1.5 cursor-pointer transition-colors"
                    >
                      <Upload className="w-3.5 h-3.5" />
                      <span>Open Local Asset</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setPanelTab('files')}
                      className="h-8 px-3 rounded-lg border border-white/12 bg-white/[0.04] hover:bg-white/[0.09] font-mono text-[11px] text-zinc-200 hover:text-white inline-flex items-center gap-1.5 cursor-pointer transition-colors"
                    >
                      <FolderOpen className="w-3.5 h-3.5" />
                      <span>Browse Folder</span>
                    </button>
                  </div>
                </div>
              ) : (
                /* Framed Hero Card */
                <div className="rounded-xl border border-white/[0.10] bg-[#0E121A]/90 overflow-hidden">
                  {/* Hero Toolbar */}
                  <div className="flex items-center justify-between gap-2 px-3 py-2 border-b border-white/[0.07]">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span
                        className={`px-1.5 py-0.5 rounded border font-mono text-[9.5px] uppercase shrink-0 ${kindBadgeColor(
                          activeItem.kind
                        )}`}
                      >
                        {activeItem.kind === 'preview'
                          ? 'LIVE'
                          : activeItem.extension.replace('.', '') || activeItem.kind}
                      </span>
                      {activeItem.index > 0 && (
                        <span className="font-mono text-[10.5px] text-[var(--ui-accent-soft)] shrink-0">
                          {formatOrdinal(activeItem.index)}
                        </span>
                      )}
                      <span className="text-xs font-semibold text-white truncate">
                        {activeItem.alt}
                      </span>
                    </div>

                    <div className="flex items-center gap-1 shrink-0">
                      {activeItem.isLocalFile && (
                        <button
                          type="button"
                          data-testid="stage-auto-watch-toggle"
                          onClick={() => setAutoWatch((w) => !w)}
                          aria-pressed={autoWatch}
                          title={
                            autoWatch
                              ? 'Auto-reload ON: updates automatically when saved on disk'
                              : 'Auto-reload OFF: click to watch file changes'
                          }
                          className={`h-6 px-1.5 rounded-md border font-mono text-[9.5px] inline-flex items-center gap-1 transition-colors cursor-pointer ${
                            justAutoReloaded
                              ? 'border-emerald-400/60 bg-emerald-500/25 text-emerald-100'
                              : autoWatch
                              ? 'border-emerald-400/35 bg-emerald-500/12 text-emerald-200'
                              : 'border-white/10 bg-white/[0.03] text-zinc-400 hover:text-white'
                          }`}
                        >
                          <Radio className="w-2.5 h-2.5" />
                          <span>{justAutoReloaded ? 'Updated' : 'Live'}</span>
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={handleReload}
                        title="Reload latest file from disk"
                        className="w-6 h-6 rounded-md text-zinc-400 hover:text-white hover:bg-white/[0.08] inline-flex items-center justify-center transition-colors cursor-pointer"
                      >
                        <RotateCcw className="w-3 h-3" />
                      </button>

                      {compareBeforeItem && (
                        <button
                          type="button"
                          data-testid="stage-compare-toggle"
                          onClick={() => {
                            setCompareMode((prev) => {
                              const next = !prev;
                              if (next) setSpriteMode(false);
                              return next;
                            });
                          }}
                          aria-pressed={compareMode}
                          title="Compare before / after"
                          className={`h-6 px-1.5 rounded-md border font-mono text-[9.5px] inline-flex items-center gap-1 transition-colors cursor-pointer ${
                            compareMode
                              ? 'border-[rgba(var(--ui-accent-rgb),0.55)] bg-[rgba(var(--ui-accent-rgb),0.22)] text-white'
                              : 'border-white/10 bg-white/[0.03] text-zinc-400 hover:text-white'
                          }`}
                        >
                          <SplitSquareHorizontal className="w-3 h-3" />
                          <span>Diff</span>
                        </button>
                      )}

                      {activeItem.kind === 'image' && (
                        <button
                          type="button"
                          data-testid="stage-sprite-toggle"
                          onClick={() => {
                            setSpriteMode((prev) => {
                              const next = !prev;
                              if (next) setCompareMode(false);
                              return next;
                            });
                          }}
                          aria-pressed={spriteMode}
                          title="Animate 2D sprite sheet"
                          className={`h-6 px-1.5 rounded-md border font-mono text-[9.5px] inline-flex items-center gap-1 transition-colors cursor-pointer ${
                            spriteMode
                              ? 'border-[rgba(var(--ui-accent-rgb),0.55)] bg-[rgba(var(--ui-accent-rgb),0.22)] text-white'
                              : 'border-white/10 bg-white/[0.03] text-zinc-400 hover:text-white'
                          }`}
                        >
                          <Clapperboard className="w-3 h-3" />
                          <span>Sprite</span>
                        </button>
                      )}

                      {activeItem.kind === 'image' && (
                        <>
                          <button
                            type="button"
                            onClick={() => setZoomed((z) => !z)}
                            aria-pressed={zoomed}
                            title={zoomed ? 'Fit image' : 'Zoom 1:1'}
                            className={`w-6 h-6 rounded-md inline-flex items-center justify-center transition-colors cursor-pointer ${
                              zoomed
                                ? 'bg-[rgba(var(--ui-accent-rgb),0.22)] text-white'
                                : 'text-zinc-400 hover:text-white hover:bg-white/[0.08]'
                            }`}
                          >
                            {zoomed ? <ZoomOut className="w-3 h-3" /> : <ZoomIn className="w-3 h-3" />}
                          </button>
                          <button
                            type="button"
                            onClick={() => setPixelated((p) => !p)}
                            aria-pressed={pixelated}
                            title="Toggle crisp pixel-art scaling"
                            className={`w-6 h-6 rounded-md inline-flex items-center justify-center transition-colors cursor-pointer ${
                              pixelated
                                ? 'bg-[rgba(var(--ui-accent-rgb),0.22)] text-white'
                                : 'text-zinc-400 hover:text-white hover:bg-white/[0.08]'
                            }`}
                          >
                            <Grid2X2 className="w-3 h-3" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setCheckerboard((c) => !c)}
                            aria-pressed={checkerboard}
                            title="Toggle alpha checkerboard background"
                            className={`w-6 h-6 rounded-md inline-flex items-center justify-center transition-colors cursor-pointer ${
                              checkerboard
                                ? 'bg-[rgba(var(--ui-accent-rgb),0.22)] text-white'
                                : 'text-zinc-400 hover:text-white hover:bg-white/[0.08]'
                            }`}
                          >
                            <Layers className="w-3 h-3" />
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setTilePreview((t) => {
                                const next = !t;
                                if (next) setOffsetPreview(false);
                                return next;
                              });
                            }}
                            aria-pressed={tilePreview}
                            title="Toggle 2×2 seamless texture tiling check"
                            className={`h-6 px-1 rounded-md font-mono text-[9.5px] inline-flex items-center justify-center transition-colors cursor-pointer ${
                              tilePreview
                                ? 'bg-[rgba(var(--ui-accent-rgb),0.22)] text-white'
                                : 'text-zinc-400 hover:text-white hover:bg-white/[0.08]'
                            }`}
                          >
                            2×2
                          </button>
                          <button
                            type="button"
                            data-testid="stage-texture-offset-toggle"
                            onClick={() => {
                              setOffsetPreview((o) => {
                                const next = !o;
                                if (next) setTilePreview(false);
                                return next;
                              });
                            }}
                            aria-pressed={offsetPreview}
                            title="Shift texture by +50% X/Y to inspect wrap seams dead-center"
                            className={`h-6 px-1.5 rounded-md font-mono text-[9.5px] inline-flex items-center justify-center transition-colors cursor-pointer ${
                              offsetPreview
                                ? 'bg-sky-500/25 text-sky-100 border border-sky-400/40'
                                : 'text-zinc-400 hover:text-white hover:bg-white/[0.08]'
                            }`}
                          >
                            Offset ½
                          </button>
                          <button
                            type="button"
                            data-testid="stage-texture-channel-toggle"
                            onClick={() => setTextureChannel((c) => nextTextureChannel(c))}
                            aria-pressed={textureChannel !== 'rgb'}
                            title={`Inspect RGBA texture channel (${formatTextureChannelLabel(textureChannel)} — click to cycle RGB / R / G / B / A)`}
                            className={`h-6 px-1.5 rounded-md font-mono text-[9.5px] inline-flex items-center justify-center transition-colors cursor-pointer ${
                              textureChannel === 'r'
                                ? 'bg-rose-500/25 text-rose-200 border border-rose-400/40'
                                : textureChannel === 'g'
                                ? 'bg-emerald-500/25 text-emerald-200 border border-emerald-400/40'
                                : textureChannel === 'b'
                                ? 'bg-sky-500/25 text-sky-200 border border-sky-400/40'
                                : textureChannel === 'a'
                                ? 'bg-amber-500/25 text-amber-200 border border-amber-400/40'
                                : 'text-zinc-400 hover:text-white hover:bg-white/[0.08]'
                            }`}
                          >
                            {formatTextureChannelLabel(textureChannel)}
                          </button>
                          <button
                            type="button"
                            data-testid="stage-eyedropper-toggle"
                            onClick={() => {
                              setEyedropperOn((on) => {
                                if (on) setSampledPixel(null);
                                return !on;
                              });
                            }}
                            aria-pressed={eyedropperOn}
                            title="Pixel Eyedropper: hover to inspect #HEX / RGBA, click to copy hex"
                            className={`w-6 h-6 rounded-md inline-flex items-center justify-center transition-colors cursor-pointer ${
                              eyedropperOn
                                ? 'bg-cyan-500/25 text-cyan-200 border border-cyan-400/45'
                                : 'text-zinc-400 hover:text-white hover:bg-white/[0.08]'
                            }`}
                          >
                            <Pipette className="w-3 h-3" />
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleCopyImage()}
                            title="Copy image to clipboard"
                            className="w-6 h-6 rounded-md text-zinc-400 hover:text-white hover:bg-white/[0.08] inline-flex items-center justify-center transition-colors cursor-pointer"
                          >
                            {copiedImg ? (
                              <Check className="w-3 h-3 text-[var(--ui-accent-soft)]" />
                            ) : (
                              <ImageIcon className="w-3 h-3" />
                            )}
                          </button>
                        </>
                      )}

                      <button
                        type="button"
                        onClick={handleCopyPath}
                        title="Copy file path or URL"
                        className="w-6 h-6 rounded-md text-zinc-400 hover:text-white hover:bg-white/[0.08] inline-flex items-center justify-center transition-colors cursor-pointer"
                      >
                        {copiedPath ? (
                          <Check className="w-3 h-3 text-[var(--ui-accent-soft)]" />
                        ) : (
                          <Copy className="w-3 h-3" />
                        )}
                      </button>

                      {activeItem.kind !== 'audio' && (
                        <button
                          type="button"
                          onClick={() => setFullscreen(true)}
                          title="Fullscreen preview"
                          className="w-6 h-6 rounded-md text-zinc-400 hover:text-white hover:bg-white/[0.08] inline-flex items-center justify-center transition-colors cursor-pointer"
                        >
                          <Maximize2 className="w-3 h-3" />
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Hero Viewport by Asset Kind */}
                  {compareMode &&
                  compareBeforeItem &&
                  (activeItem.kind === 'image' || activeItem.kind === '3d') ? (
                    <StageErrorBoundary label="Asset Compare"><Suspense fallback={<StageChunkFallback label="Compare View" />}><AssetCompareView
                      afterItem={activeItem}
                      beforeItem={compareBeforeItem}
                      candidates={sameKindCandidates}
                      reloadNonce={reloadNonce}
                      pixelated={pixelated}
                      checkerboardStyle={checkerboard ? CHECKERBOARD_STYLE : undefined}
                      onChangeBeforeKey={setCompareBeforeKey}
                      onSwap={() => {
                        const prevActiveKey = activeItem.key;
                        const nextActive = compareBeforeItem;
                        if (items.some((i) => i.key === nextActive.key)) {
                          setLocalPreviewItem(null);
                          onSelectKey(nextActive.key);
                        } else {
                          setLocalPreviewItem(nextActive);
                        }
                        setCompareBeforeKey(prevActiveKey);
                      }}
                      onSendSnapshotToChat={onSendSnapshotToChat}
                    /></Suspense></StageErrorBoundary>
                  ) : spriteMode && activeItem.kind === 'image' ? (
                    <StageErrorBoundary label="Sprite Animator"><Suspense fallback={<StageChunkFallback label="Sprite Animator" />}><SpriteSheetAnimator
                      src={activeSrc}
                      filename={activeItem.filename}
                      pixelated={pixelated}
                      checkerboardStyle={checkerboard ? CHECKERBOARD_STYLE : undefined}
                      onSendSnapshotToChat={onSendSnapshotToChat}
                    /></Suspense></StageErrorBoundary>
                  ) : (
                    <>
                  {activeItem.kind === '3d' && (
<StageErrorBoundary label="3D Model Viewer"><Suspense fallback={<StageChunkFallback label="3D WebGL2 Engine" />}>
<StageErrorBoundary label="3D Model Viewer"><Suspense fallback={<StageChunkFallback label="3D WebGL2 Engine" />}>
                    <GameModelViewer
                      src={activeSrc}
                      rawSource={activeItem.rawSource}
                      isLocalFile={activeItem.isLocalFile}
                      filename={activeItem.filename}
                      extension={activeItem.extension}
                      reloadNonce={reloadNonce}
                      onSendSnapshotToChat={onSendSnapshotToChat}
                      onPrefillPrompt={onPrefillPrompt}
                    />
</Suspense></StageErrorBoundary>
</Suspense></StageErrorBoundary>
                  )}

                  {activeItem.kind === 'image' && (
                    <div
                      style={checkerboard ? CHECKERBOARD_STYLE : undefined}
                      className="group/hero relative bg-[#07090E] min-h-[200px] max-h-[360px] flex items-center justify-center overflow-auto cyber-scroll"
                    >
                      <svg aria-hidden="true" className="absolute w-0 h-0 pointer-events-none">
                        <defs>
                          <filter id="hermes-ch-r">
                            <feColorMatrix type="matrix" values={TEXTURE_CHANNEL_MATRIX.r} />
                          </filter>
                          <filter id="hermes-ch-g">
                            <feColorMatrix type="matrix" values={TEXTURE_CHANNEL_MATRIX.g} />
                          </filter>
                          <filter id="hermes-ch-b">
                            <feColorMatrix type="matrix" values={TEXTURE_CHANNEL_MATRIX.b} />
                          </filter>
                          <filter id="hermes-ch-a">
                            <feColorMatrix type="matrix" values={TEXTURE_CHANNEL_MATRIX.a} />
                          </filter>
                        </defs>
                      </svg>
                      {items.length > 1 && !localPreviewItem && (
                        <>
                          <button
                            type="button"
                            aria-label="Previous asset"
                            onClick={stepPrev}
                            className="absolute left-2 top-1/2 -translate-y-1/2 z-10 w-7 h-7 rounded-full border border-white/15 bg-black/65 hover:bg-black/90 text-white opacity-0 group-hover/hero:opacity-100 focus:opacity-100 inline-flex items-center justify-center transition-opacity cursor-pointer"
                          >
                            <ChevronLeft className="w-4 h-4" />
                          </button>
                          <button
                            type="button"
                            aria-label="Next asset"
                            onClick={stepNext}
                            className="absolute right-2 top-1/2 -translate-y-1/2 z-10 w-7 h-7 rounded-full border border-white/15 bg-black/65 hover:bg-black/90 text-white opacity-0 group-hover/hero:opacity-100 focus:opacity-100 inline-flex items-center justify-center transition-opacity cursor-pointer"
                          >
                            <ChevronRight className="w-4 h-4" />
                          </button>
                        </>
                      )}

                      {(imgDims || textureChannel !== 'rgb') && (
                        <div className="absolute top-2 left-2 z-10 flex items-center gap-1 pointer-events-none">
                          {imgDims && (
                            <span className="px-1.5 py-0.5 rounded bg-black/72 border border-white/12 font-mono text-[10px] text-zinc-300 tabular-nums">
                              {imgDims.w}×{imgDims.h}px
                            </span>
                          )}
                          {textureChannel !== 'rgb' && (
                            <span className="px-1.5 py-0.5 rounded bg-black/80 border border-white/18 font-mono text-[10px] text-white uppercase">
                              {textureChannel === 'a' ? 'Alpha' : `${textureChannel.toUpperCase()} ch`}
                            </span>
                          )}
                          {eyedropperOn && sampledPixel && (
                            <span
                              data-testid="stage-eyedropper-hud"
                              className="px-1.5 py-0.5 rounded bg-black/85 border border-cyan-400/45 font-mono text-[10px] text-zinc-100 inline-flex items-center gap-1.5 tabular-nums"
                            >
                              <span
                                style={{ backgroundColor: sampledPixel.hex }}
                                className="w-2.5 h-2.5 rounded-xs border border-white/30 shrink-0"
                              />
                              <span>{copiedHex ? `${sampledPixel.hex} ✓` : sampledPixel.hex}</span>
                              <span className="text-zinc-400">
                                α{sampledPixel.alphaPct}% ({sampledPixel.x},{sampledPixel.y})
                              </span>
                            </span>
                          )}
                        </div>
                      )}

                      {failedKeys[activeItem.key] ? (
                        <div className="p-8 flex flex-col items-center gap-2 text-center">
                          <ImageIcon className="w-6 h-6 text-zinc-500" />
                          <span className="font-mono text-xs text-zinc-300">{activeItem.filename}</span>
                          <span className="font-mono text-[11px] text-zinc-500">
                            Preview unavailable on disk
                          </span>
                        </div>
                      ) : offsetPreview ? (
                        <div className="relative flex items-center justify-center w-full">
                          <canvas
                            ref={offsetCanvasRef}
                            data-testid="stage-texture-offset-canvas"
                            aria-label={`${activeItem.alt} 50% seam offset preview`}
                            style={{
                              ...(pixelated ? { imageRendering: 'pixelated' } : {}),
                              ...(textureChannel !== 'rgb' ? { filter: `url(#hermes-ch-${textureChannel})` } : {}),
                            }}
                            className={
                              zoomed
                                ? 'max-w-none max-h-none block'
                                : 'w-full max-h-[360px] object-contain block'
                            }
                          />
                          <span className="absolute bottom-2 left-2 px-1.5 py-0.5 rounded bg-black/75 border border-sky-400/35 font-mono text-[9.5px] text-sky-200 pointer-events-none">
                            Offset +50% X/Y · Center Seam Check
                          </span>
                        </div>
                      ) : tilePreview ? (
                        <div className="grid grid-cols-2 w-full h-[300px]">
                          {[0, 1, 2, 3].map((tile) => (
                            <img
                              key={tile}
                              src={activeSrc}
                              alt={`${activeItem.alt} tile ${tile + 1}`}
                              style={{
                                ...(pixelated ? { imageRendering: 'pixelated' } : {}),
                                ...(textureChannel !== 'rgb' ? { filter: `url(#hermes-ch-${textureChannel})` } : {}),
                              }}
                              className="w-full h-full object-cover block"
                            />
                          ))}
                        </div>
                      ) : (
                        <img
                          src={activeSrc}
                          alt={activeItem.alt}
                          crossOrigin="anonymous"
                          style={{
                            ...(pixelated ? { imageRendering: 'pixelated' } : {}),
                            ...(textureChannel !== 'rgb' ? { filter: `url(#hermes-ch-${textureChannel})` } : {}),
                          }}
                          onLoad={(e) => {
                            const el = e.currentTarget;
                            samplerCanvasRef.current = null;
                            if (el.naturalWidth > 0 && el.naturalHeight > 0) {
                              setImgDims({ w: el.naturalWidth, h: el.naturalHeight });
                            }
                          }}
                          onError={() => markFailed(activeItem.key)}
                          onMouseMove={(e) => {
                            if (eyedropperOn) sampleImageAtEvent(e);
                          }}
                          onClick={(e) => {
                            if (eyedropperOn) {
                              const info = sampleImageAtEvent(e);
                              if (info) {
                                void navigator.clipboard?.writeText(info.hex);
                                setCopiedHex(true);
                                window.setTimeout(() => setCopiedHex(false), 1200);
                              }
                              return;
                            }
                            setZoomed((z) => !z);
                          }}
                          className={
                            eyedropperOn
                              ? zoomed
                                ? 'max-w-none max-h-none block cursor-crosshair'
                                : 'w-full max-h-[360px] object-contain block cursor-crosshair'
                              : zoomed
                              ? 'max-w-none max-h-none block cursor-zoom-out'
                              : 'w-full max-h-[360px] object-contain block cursor-zoom-in'
                          }
                        />
                      )}
                    </div>
                  )}

                  {activeItem.kind === 'audio' && (
                    <StageErrorBoundary label="Audio Player"><Suspense fallback={<StageChunkFallback label="Audio Waveform" />}><AudioWaveformPlayer
                      src={activeSrc}
                      filename={activeItem.filename}
                      reloadNonce={reloadNonce}
                      loop={mediaLoop}
                      rate={mediaRate}
                      onToggleLoop={() => setMediaLoop((l) => !l)}
                      onChangeRate={setMediaRate}
                    /></Suspense></StageErrorBoundary>
                  )}

                  {activeItem.kind === 'video' && (
                    <div
                      data-testid="game-video-player"
                      className="bg-[#07090E] flex flex-col"
                    >
                      <video
                        ref={videoRef}
                        key={`${activeItem.key}-${reloadNonce}`}
                        src={activeSrc}
                        controls
                        loop={mediaLoop}
                        playsInline
                        className="w-full max-h-[340px] bg-black block"
                      />
                      <div className="flex flex-wrap items-center justify-between gap-1.5 px-2.5 py-1.5 border-t border-white/[0.07] bg-[#0B0E16]">
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => setMediaLoop((l) => !l)}
                            aria-pressed={mediaLoop}
                            className={`h-6 px-2 rounded-md border font-mono text-[10px] inline-flex items-center gap-1 cursor-pointer transition-colors ${
                              mediaLoop
                                ? 'border-violet-400/45 bg-violet-500/18 text-violet-100'
                                : 'border-white/10 bg-white/[0.03] text-zinc-400 hover:text-white'
                            }`}
                          >
                            <Repeat className="w-3 h-3" />
                            <span>Loop</span>
                          </button>
                          <button
                            type="button"
                            data-testid="game-video-step-back"
                            onClick={() => handleStepVideoFrame(-1)}
                            title="Step back 1 frame (-1/30s)"
                            className="h-6 px-1.5 rounded-md border border-white/10 bg-white/[0.03] hover:bg-white/[0.08] font-mono text-[10px] text-zinc-300 hover:text-white inline-flex items-center gap-0.5 cursor-pointer transition-colors"
                          >
                            <SkipBack className="w-2.5 h-2.5" />
                            <span>-1f</span>
                          </button>
                          <button
                            type="button"
                            data-testid="game-video-step-fwd"
                            onClick={() => handleStepVideoFrame(1)}
                            title="Step forward 1 frame (+1/30s)"
                            className="h-6 px-1.5 rounded-md border border-white/10 bg-white/[0.03] hover:bg-white/[0.08] font-mono text-[10px] text-zinc-300 hover:text-white inline-flex items-center gap-0.5 cursor-pointer transition-colors"
                          >
                            <span>+1f</span>
                            <SkipForward className="w-2.5 h-2.5" />
                          </button>
                        </div>
                        <div className="flex items-center gap-1">
                          {[0.25, 0.5, 1, 1.5, 2].map((r) => (
                            <button
                              key={r}
                              type="button"
                              onClick={() => setMediaRate(r)}
                              className={`h-6 px-1.5 rounded-md border font-mono text-[10px] cursor-pointer transition-colors ${
                                mediaRate === r
                                  ? 'border-[rgba(var(--ui-accent-rgb),0.55)] bg-[rgba(var(--ui-accent-rgb),0.18)] text-white'
                                  : 'border-white/10 bg-white/[0.03] text-zinc-400 hover:text-white'
                              }`}
                            >
                              {r}x
                            </button>
                          ))}
                          <button
                            type="button"
                            data-testid="game-video-send-frame"
                            onClick={(e) => void handleGrabVideoFrame(e.shiftKey)}
                            title={
                              onSendSnapshotToChat
                                ? 'Attach current video frame to chat for Hermes (Shift+click to download PNG)'
                                : 'Download current video frame as PNG'
                            }
                            className="h-6 px-2 rounded-md border border-emerald-400/35 bg-emerald-500/14 hover:bg-emerald-500/24 font-mono text-[10px] text-emerald-200 hover:text-white inline-flex items-center gap-1 cursor-pointer transition-colors"
                          >
                            {sentVideoFrame ? (
                              <>
                                <Check className="w-2.5 h-2.5" />
                                <span>Sent</span>
                              </>
                            ) : onSendSnapshotToChat ? (
                              <>
                                <MessageSquarePlus className="w-2.5 h-2.5" />
                                <span>Frame</span>
                              </>
                            ) : (
                              <>
                                <Camera className="w-2.5 h-2.5" />
                                <span>Frame</span>
                              </>
                            )}
                          </button>
                        </div>
                      </div>
                    </div>
                  )}

                  {activeItem.kind === 'preview' && activeItem.previewHtml && (
                    <div
                      data-testid="game-playable-stage"
                      className="bg-[#07090E]"
                    >
                      <iframe
                        key={`${activeItem.key}-${reloadNonce}`}
                        title={activeItem.previewLabel || 'Playable Game Preview'}
                        sandbox="allow-scripts"
                        srcDoc={activeItem.previewHtml}
                        className="w-full h-[360px] border-0 block"
                      />
                    </div>
                  )}

                    </>
                  )}

                  {/* Hero Metadata Footer */}
                  <div className="px-3 py-2.5 border-t border-white/[0.07] space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-[10.5px] text-zinc-400 truncate">
                        {activeItem.rawSource}
                      </span>
                      <div className="flex items-center gap-2 shrink-0">
                        {activeItem.role === 'workspace' &&
                          activeItem.isLocalFile &&
                          onAttachAssetToChat && (
                            <button
                              type="button"
                              onClick={() =>
                                onAttachAssetToChat({
                                  filename: activeItem.filename,
                                  path: activeItem.rawSource,
                                  kind: activeItem.kind,
                                  previewUrl: activeItem.src,
                                })
                              }
                              className="font-mono text-[10.5px] text-emerald-300 hover:text-white inline-flex items-center gap-1 transition-colors cursor-pointer"
                            >
                              <Plus className="w-3 h-3" />
                              <span>Attach</span>
                            </button>
                          )}
                        {onJumpToEntry && activeItem.entryId && (
                          <button
                            type="button"
                            onClick={() => onJumpToEntry(activeItem.entryId)}
                            title="Scroll to message in thread"
                            className="font-mono text-[10.5px] text-[var(--ui-accent-soft)] hover:text-white inline-flex items-center gap-1 transition-colors cursor-pointer"
                          >
                            <CornerUpLeft className="w-3 h-3" />
                            <span>Turn</span>
                          </button>
                        )}
                      </div>
                    </div>
                    <div className="flex items-center gap-2 font-mono text-[10px] text-zinc-500">
                      <span>
                        {activeItem.role === 'user'
                          ? 'Attached by you'
                          : activeItem.role === 'workspace'
                          ? 'Local workspace preview'
                          : 'From Hermes'}
                      </span>
                      {activeItem.timestamp && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>{activeItem.timestamp}</span>
                        </>
                      )}
                      {activeItem.sizeBytes !== undefined && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>{formatFileSize(activeItem.sizeBytes)}</span>
                        </>
                      )}
                      <span aria-hidden="true">·</span>
                      <span>{activeItem.group}</span>
                    </div>
                  </div>
                </div>
              )}

              {/* Asset Kind Filter Pills (when 2+ asset kinds exist) */}
              {availableKinds.length > 1 && (
                <div
                  data-testid="thread-media-kind-filters"
                  className="flex flex-wrap items-center gap-1.5"
                >
                  <button
                    type="button"
                    onClick={() => setActiveKind('all')}
                    className={`px-2.5 py-1 rounded-full font-mono text-[10.5px] border transition-colors cursor-pointer ${
                      activeKind === 'all'
                        ? 'border-[rgba(var(--ui-accent-rgb),0.55)] bg-[rgba(var(--ui-accent-rgb),0.18)] text-white'
                        : 'border-white/10 bg-white/[0.03] text-zinc-400 hover:text-white'
                    }`}
                  >
                    All ({items.length})
                  </button>
                  {availableKinds.map((k) => {
                    const count = items.filter((i) => i.kind === k).length;
                    const active = activeKind === k;
                    return (
                      <button
                        key={k}
                        type="button"
                        onClick={() => setActiveKind(k)}
                        className={`px-2.5 py-1 rounded-full font-mono text-[10.5px] border inline-flex items-center gap-1 transition-colors cursor-pointer ${
                          active
                            ? 'border-[rgba(var(--ui-accent-rgb),0.55)] bg-[rgba(var(--ui-accent-rgb),0.18)] text-white'
                            : 'border-white/10 bg-white/[0.03] text-zinc-400 hover:text-white'
                        }`}
                      >
                        <AssetKindIcon kind={k} className="w-3 h-3" />
                        <span>
                          {kindLabel(k)} ({count})
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}

              {/* Folder / Host Filter Pills (when 2+ groups exist) */}
              {groups.length > 1 && (
                <div
                  data-testid="thread-media-group-filters"
                  className="flex flex-wrap items-center gap-1.5"
                >
                  <button
                    type="button"
                    onClick={() => setActiveGroup('all')}
                    className={`px-2.5 py-1 rounded-full font-mono text-[10.5px] border transition-colors cursor-pointer ${
                      activeGroup === 'all'
                        ? 'border-[rgba(var(--ui-accent-rgb),0.55)] bg-[rgba(var(--ui-accent-rgb),0.18)] text-white'
                        : 'border-white/10 bg-white/[0.03] text-zinc-400 hover:text-white'
                    }`}
                  >
                    All folders ({items.length})
                  </button>
                  {groups.map((grp) => {
                    const grpCount = items.filter((i) => i.group === grp).length;
                    const active = activeGroup === grp;
                    return (
                      <button
                        key={grp}
                        type="button"
                        onClick={() => setActiveGroup(grp)}
                        className={`px-2.5 py-1 rounded-full font-mono text-[10.5px] border transition-colors cursor-pointer ${
                          active
                            ? 'border-[rgba(var(--ui-accent-rgb),0.55)] bg-[rgba(var(--ui-accent-rgb),0.18)] text-white'
                            : 'border-white/10 bg-white/[0.03] text-zinc-400 hover:text-white'
                        }`}
                      >
                        {grp} ({grpCount})
                      </button>
                    );
                  })}
                </div>
              )}

              {/* Numbered Asset Grid (#01, #02, #03...) */}
              {filteredItems.length > 0 && (
                <div
                  data-testid="thread-media-grid"
                  className="grid grid-cols-2 2xl:grid-cols-3 gap-2"
                >
                  {filteredItems.map((item) => {
                    const isSelected = !localPreviewItem && item.key === activeItem?.key;
                    return (
                      <button
                        key={item.key}
                        type="button"
                        onClick={() => handleSelectThreadKey(item.key)}
                        className={`group/card rounded-lg border overflow-hidden text-left transition-colors cursor-pointer ${
                          isSelected
                            ? 'border-[var(--ui-accent)] bg-[rgba(var(--ui-accent-rgb),0.10)]'
                            : 'border-white/[0.08] bg-[#0D1017] hover:border-white/22'
                        }`}
                      >
                        <div className="relative aspect-[4/3] w-full bg-[#07090E] overflow-hidden flex items-center justify-center">
                          {item.kind === 'image' ? (
                            failedKeys[item.key] ? (
                              <div className="w-full h-full flex items-center justify-center text-zinc-600">
                                <ImageIcon className="w-4 h-4" />
                              </div>
                            ) : (
                              <img
                                src={withAssetCacheBust(item.src, reloadNonce)}
                                alt={item.alt}
                                loading="lazy"
                                decoding="async"
                                onError={() => markFailed(item.key)}
                                className="w-full h-full object-cover block transition-transform duration-200 group-hover/card:scale-[1.03]"
                              />
                            )
                          ) : (
                            <div className="w-full h-full flex flex-col items-center justify-center gap-1.5 p-2 bg-gradient-to-br from-white/[0.03] to-transparent">
                              <div
                                className={`w-9 h-9 rounded-xl border flex items-center justify-center ${kindBadgeColor(
                                  item.kind
                                )}`}
                              >
                                <AssetKindIcon kind={item.kind} className="w-4 h-4" />
                              </div>
                              <span className="font-mono text-[9.5px] uppercase tracking-wider text-zinc-400">
                                {item.kind === 'preview'
                                  ? item.previewLabel || 'Playable'
                                  : item.extension.replace('.', '')}
                              </span>
                            </div>
                          )}
                          {item.kind !== 'image' && (
                            <span
                              className={`absolute top-1.5 right-1.5 px-1.5 py-0.5 rounded border font-mono text-[8.5px] uppercase ${kindBadgeColor(
                                item.kind
                              )}`}
                            >
                              {item.kind === '3d'
                                ? '3D'
                                : item.kind === 'preview'
                                ? 'LIVE'
                                : item.kind}
                            </span>
                          )}
                        </div>
                        <div className="px-2 py-1.5 flex items-center gap-1.5">
                          <span className="font-mono text-[10px] text-[var(--ui-accent-soft)] shrink-0">
                            {formatOrdinal(item.index)}
                          </span>
                          <span className="font-mono text-[10.5px] text-zinc-200 truncate">
                            {item.filename}
                          </span>
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          </>
        )}
      </aside>

      {/* Fullscreen Modal (supports 3D Models, Images, Video, and Playable HTML5!) */}
      {fullscreen && activeItem && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`Fullscreen preview: ${activeItem.filename}`}
          onClick={() => setFullscreen(false)}
          className="fixed inset-0 z-50 bg-black/88 backdrop-blur-md flex flex-col items-center justify-center p-4 sm:p-6"
        >
          <button
            type="button"
            aria-label="Close fullscreen preview"
            onClick={() => setFullscreen(false)}
            className="fixed top-4 right-4 z-50 w-9 h-9 rounded-full border border-white/15 bg-black/70 hover:bg-black text-white inline-flex items-center justify-center cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>

          {activeItem.kind === '3d' && (
            <div
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-5xl rounded-xl border border-white/15 overflow-hidden bg-[#07090E] shadow-2xl"
            >
              <GameModelViewer
                src={activeSrc}
                rawSource={activeItem.rawSource}
                isLocalFile={activeItem.isLocalFile}
                filename={activeItem.filename}
                extension={activeItem.extension}
                reloadNonce={reloadNonce}
                onSendSnapshotToChat={onSendSnapshotToChat}
                onPrefillPrompt={onPrefillPrompt}
                className="[&>div:first-child]:h-[76vh]"
              />
            </div>
          )}

          {activeItem.kind === 'image' && (
            <img
              src={activeSrc}
              alt={activeItem.alt}
              onClick={(e) => e.stopPropagation()}
              style={{
                ...(pixelated ? { imageRendering: 'pixelated' } : {}),
                ...(checkerboard ? CHECKERBOARD_STYLE : {}),
                ...(textureChannel !== 'rgb' ? { filter: `url(#hermes-ch-${textureChannel})` } : {}),
              }}
              className="max-w-full max-h-[84vh] object-contain rounded-lg border border-white/12 bg-[#07090E] shadow-2xl"
            />
          )}

          {activeItem.kind === 'video' && (
            <video
              src={activeSrc}
              controls
              autoPlay
              loop={mediaLoop}
              onClick={(e) => e.stopPropagation()}
              className="max-w-full max-h-[84vh] rounded-lg border border-white/12 bg-black shadow-2xl"
            />
          )}

          {activeItem.kind === 'preview' && activeItem.previewHtml && (
            <div
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-5xl h-[82vh] rounded-xl border border-white/15 overflow-hidden bg-[#07090E] shadow-2xl"
            >
              <iframe
                title={activeItem.previewLabel || 'Fullscreen Playable Preview'}
                sandbox="allow-scripts"
                srcDoc={activeItem.previewHtml}
                className="w-full h-full border-0 block"
              />
            </div>
          )}

          <div
            onClick={(e) => e.stopPropagation()}
            className="mt-3 font-mono text-xs text-zinc-300 flex items-center gap-2"
          >
            <Sparkles className="w-3.5 h-3.5 text-[var(--ui-accent-soft)]" />
            <span>
              {activeItem.index > 0 ? `${formatOrdinal(activeItem.index)} ` : ''}
              {activeItem.filename} — {activeItem.rawSource}
            </span>
          </div>
        </div>
      )}
      {/* Fullscreen Live Dev Server Modal */}
      {liveFullscreen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`Fullscreen live preview: ${liveUrl}`}
          onClick={() => setLiveFullscreen(false)}
          className="fixed inset-0 z-50 bg-black/90 backdrop-blur-md flex flex-col items-center justify-center p-4 sm:p-6"
        >
          <button
            type="button"
            aria-label="Close fullscreen live preview"
            onClick={() => setLiveFullscreen(false)}
            className="fixed top-4 right-4 z-50 w-9 h-9 rounded-full border border-white/15 bg-black/70 hover:bg-black text-white inline-flex items-center justify-center cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-6xl h-[86vh] rounded-xl border border-white/15 overflow-hidden bg-black shadow-2xl"
          >
            <iframe
              key={`fs-${liveUrl}-${liveNonce}`}
              title="Fullscreen Live Game Dev Server"
              src={liveUrl}
              allow="autoplay; fullscreen; gamepad; pointer-lock"
              className="w-full h-full border-0 block"
            />
          </div>
          <div
            onClick={(e) => e.stopPropagation()}
            className="mt-2 font-mono text-xs text-zinc-400"
          >
            {liveUrl}
          </div>
        </div>
      )}
    </>
  );
});
