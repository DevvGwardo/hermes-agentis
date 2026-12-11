import { useEffect, useMemo, useState } from 'react';
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  CornerUpLeft,
  Download,
  ExternalLink,
  Grid2X2,
  Image as ImageIcon,
  Maximize2,
  RotateCcw,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import {
  withImageCacheBust,
  type ThreadMediaItem,
} from '../utils/threadImages';

interface ThreadMediaSidebarProps {
  items: ThreadMediaItem[];
  groups: string[];
  selectedKey: string | null;
  overlayMode?: boolean;
  onSelectKey: (key: string) => void;
  onClose: () => void;
  onJumpToEntry?: (entryId: string) => void;
}

function formatOrdinal(n: number): string {
  return `#${String(n).padStart(2, '0')}`;
}

export function ThreadMediaSidebar({
  items,
  groups,
  selectedKey,
  overlayMode = false,
  onSelectKey,
  onClose,
  onJumpToEntry,
}: ThreadMediaSidebarProps) {
  const [activeGroup, setActiveGroup] = useState<string>('all');
  const [reloadNonce, setReloadNonce] = useState(0);
  const [failedKeys, setFailedKeys] = useState<Record<string, boolean>>({});
  const [zoomed, setZoomed] = useState(false);
  const [pixelated, setPixelated] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [copiedPath, setCopiedPath] = useState(false);
  const [copiedImg, setCopiedImg] = useState(false);

  // Reset group filter if selected group disappears on channel switch
  useEffect(() => {
    if (activeGroup !== 'all' && !groups.includes(activeGroup)) {
      setActiveGroup('all');
    }
  }, [activeGroup, groups]);

  const activeIdx = useMemo(() => {
    if (items.length === 0) return -1;
    if (selectedKey) {
      const idx = items.findIndex((it) => it.key === selectedKey);
      if (idx !== -1) return idx;
    }
    return items.length - 1;
  }, [items, selectedKey]);

  const activeItem = activeIdx >= 0 ? items[activeIdx] : null;
  const activeSrc = activeItem ? withImageCacheBust(activeItem.src, reloadNonce) : '';

  const filteredItems = useMemo(
    () => (activeGroup === 'all' ? items : items.filter((it) => it.group === activeGroup)),
    [items, activeGroup]
  );

  useEffect(() => {
    if (!fullscreen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setFullscreen(false);
      } else if (e.key === 'ArrowRight' && items.length > 1 && activeIdx >= 0) {
        onSelectKey(items[(activeIdx + 1) % items.length].key);
      } else if (e.key === 'ArrowLeft' && items.length > 1 && activeIdx >= 0) {
        onSelectKey(items[(activeIdx - 1 + items.length) % items.length].key);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [fullscreen, items, activeIdx, onSelectKey]);

  if (!activeItem) return null;

  const markFailed = (key: string) => {
    setFailedKeys((prev) => (prev[key] ? prev : { ...prev, [key]: true }));
  };

  const handleReload = () => {
    setFailedKeys({});
    setReloadNonce((n) => n + 1);
  };

  const handleCopyPath = () => {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(activeItem.rawSource).catch(() => {});
    }
    setCopiedPath(true);
    window.setTimeout(() => setCopiedPath(false), 1500);
  };

  const handleCopyImage = async () => {
    if (typeof navigator === 'undefined') return;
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

  const stepPrev = () => {
    if (items.length <= 1) return;
    onSelectKey(items[(activeIdx - 1 + items.length) % items.length].key);
  };

  const stepNext = () => {
    if (items.length <= 1) return;
    onSelectKey(items[(activeIdx + 1) % items.length].key);
  };

  const containerClass = overlayMode
    ? 'fixed inset-y-0 right-0 z-40 w-[min(92vw,460px)] border-l border-white/14 bg-[#0A0D13]/96 backdrop-blur-xl shadow-[-16px_0_48px_rgba(0,0,0,0.72)] flex flex-col overflow-hidden'
    : 'w-[400px] xl:w-[460px] 2xl:w-[520px] shrink-0 h-full border-l border-white/[0.08] bg-[#0A0D13]/92 backdrop-blur-xl flex flex-col overflow-hidden';

  return (
    <>
      <aside
        data-testid="thread-media-sidebar"
        aria-label="Thread media stage"
        className={containerClass}
      >
        {/* Row 1: Header Bar (active filename + counter + Open / Save / Close) */}
        <div className="flex items-center justify-between gap-2 px-3.5 py-2.5 border-b border-white/[0.08] shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <ImageIcon className="w-3.5 h-3.5 text-[var(--ui-accent-soft)] shrink-0" />
            <span className="font-mono text-xs font-medium text-white truncate">
              {activeItem.filename}
            </span>
            <span className="font-mono text-[11px] text-zinc-400 tabular-nums shrink-0">
              {activeIdx + 1} of {items.length}
            </span>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            <a
              href={activeSrc}
              target="_blank"
              rel="noopener noreferrer"
              title="Open image in new tab"
              className="h-7 px-2 rounded-lg border border-white/10 bg-white/[0.03] hover:bg-white/[0.09] text-[11px] text-zinc-300 hover:text-white inline-flex items-center gap-1 transition-colors"
            >
              <ExternalLink className="w-3 h-3" />
              <span className="hidden xl:inline">Open</span>
            </a>
            <a
              href={activeSrc}
              download={activeItem.filename}
              title="Download image"
              className="h-7 px-2 rounded-lg border border-white/10 bg-white/[0.03] hover:bg-white/[0.09] text-[11px] text-zinc-300 hover:text-white inline-flex items-center gap-1 transition-colors"
            >
              <Download className="w-3 h-3" />
              <span className="hidden xl:inline">Save</span>
            </a>
            <button
              type="button"
              data-testid="thread-media-sidebar-close"
              aria-label="Close media stage"
              onClick={onClose}
              className="w-7 h-7 rounded-lg text-zinc-400 hover:text-white hover:bg-white/[0.08] inline-flex items-center justify-center transition-colors cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {/* Row 2: Top Horizontal Thumbnail Filmstrip */}
        {items.length > 1 && (
          <div
            data-testid="thread-media-filmstrip"
            className="flex items-center gap-1.5 px-3 py-2 border-b border-white/[0.07] bg-black/25 overflow-x-auto cyber-scroll shrink-0"
          >
            {items.map((item) => {
              const isSelected = item.key === activeItem.key;
              return (
                <button
                  key={item.key}
                  type="button"
                  onClick={() => onSelectKey(item.key)}
                  title={`${formatOrdinal(item.index)} ${item.filename}`}
                  className={`relative h-10 w-14 rounded-md overflow-hidden border shrink-0 transition-opacity cursor-pointer ${
                    isSelected
                      ? 'border-[var(--ui-accent)] opacity-100 ring-1 ring-[rgba(var(--ui-accent-rgb),0.45)]'
                      : 'border-white/10 opacity-60 hover:opacity-95'
                  }`}
                >
                  <img
                    src={withImageCacheBust(item.src, reloadNonce)}
                    alt={item.alt}
                    loading="lazy"
                    className="w-full h-full object-cover bg-black/60 block"
                  />
                </button>
              );
            })}
          </div>
        )}

        {/* Row 3: Scrollable Hero Stage + Filter Pills + Numbered Gallery Grid */}
        <div className="flex-1 min-h-0 overflow-y-auto cyber-scroll p-3.5 space-y-3.5">
          {/* Framed Hero Card */}
          <div className="rounded-xl border border-white/[0.10] bg-[#0E121A]/90 overflow-hidden">
            {/* Hero Toolbar */}
            <div className="flex items-center justify-between gap-2 px-3 py-2 border-b border-white/[0.07]">
              <div className="flex items-center gap-1.5 min-w-0">
                <span className="font-mono text-[10.5px] text-[var(--ui-accent-soft)] shrink-0">
                  {formatOrdinal(activeItem.index)}
                </span>
                <span className="text-xs font-semibold text-white truncate">
                  {activeItem.alt}
                </span>
              </div>
              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  onClick={handleReload}
                  title="Reload latest file from disk"
                  className="w-6 h-6 rounded-md text-zinc-400 hover:text-white hover:bg-white/[0.08] inline-flex items-center justify-center transition-colors cursor-pointer"
                >
                  <RotateCcw className="w-3 h-3" />
                </button>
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
                <button
                  type="button"
                  onClick={() => setFullscreen(true)}
                  title="Fullscreen preview"
                  className="w-6 h-6 rounded-md text-zinc-400 hover:text-white hover:bg-white/[0.08] inline-flex items-center justify-center transition-colors cursor-pointer"
                >
                  <Maximize2 className="w-3 h-3" />
                </button>
              </div>
            </div>

            {/* Hero Image Viewport */}
            <div className="group/hero relative bg-[#07090E] min-h-[200px] max-h-[360px] flex items-center justify-center overflow-auto cyber-scroll">
              {items.length > 1 && (
                <>
                  <button
                    type="button"
                    aria-label="Previous image"
                    onClick={stepPrev}
                    className="absolute left-2 top-1/2 -translate-y-1/2 z-10 w-7 h-7 rounded-full border border-white/15 bg-black/65 hover:bg-black/90 text-white opacity-0 group-hover/hero:opacity-100 focus:opacity-100 inline-flex items-center justify-center transition-opacity cursor-pointer"
                  >
                    <ChevronLeft className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    aria-label="Next image"
                    onClick={stepNext}
                    className="absolute right-2 top-1/2 -translate-y-1/2 z-10 w-7 h-7 rounded-full border border-white/15 bg-black/65 hover:bg-black/90 text-white opacity-0 group-hover/hero:opacity-100 focus:opacity-100 inline-flex items-center justify-center transition-opacity cursor-pointer"
                  >
                    <ChevronRight className="w-4 h-4" />
                  </button>
                </>
              )}

              {failedKeys[activeItem.key] ? (
                <div className="p-8 flex flex-col items-center gap-2 text-center">
                  <ImageIcon className="w-6 h-6 text-zinc-500" />
                  <span className="font-mono text-xs text-zinc-300">{activeItem.filename}</span>
                  <span className="font-mono text-[11px] text-zinc-500">
                    Preview unavailable on disk
                  </span>
                </div>
              ) : (
                <img
                  src={activeSrc}
                  alt={activeItem.alt}
                  style={pixelated ? { imageRendering: 'pixelated' } : undefined}
                  onError={() => markFailed(activeItem.key)}
                  onClick={() => setZoomed((z) => !z)}
                  className={
                    zoomed
                      ? 'max-w-none max-h-none block cursor-zoom-out'
                      : 'w-full max-h-[360px] object-contain block cursor-zoom-in'
                  }
                />
              )}
            </div>

            {/* Hero Metadata Footer */}
            <div className="px-3 py-2.5 border-t border-white/[0.07] space-y-1">
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono text-[10.5px] text-zinc-400 truncate">
                  {activeItem.rawSource}
                </span>
                {onJumpToEntry && (
                  <button
                    type="button"
                    onClick={() => onJumpToEntry(activeItem.entryId)}
                    title="Scroll to message in thread"
                    className="font-mono text-[10.5px] text-[var(--ui-accent-soft)] hover:text-white inline-flex items-center gap-1 shrink-0 transition-colors cursor-pointer"
                  >
                    <CornerUpLeft className="w-3 h-3" />
                    <span>Turn</span>
                  </button>
                )}
              </div>
              <div className="flex items-center gap-2 font-mono text-[10px] text-zinc-500">
                <span>{activeItem.role === 'user' ? 'Attached by you' : 'From Hermes'}</span>
                {activeItem.timestamp && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>{activeItem.timestamp}</span>
                  </>
                )}
                <span aria-hidden="true">·</span>
                <span>{activeItem.group}</span>
              </div>
            </div>
          </div>

          {/* Filter Pills Row (when 2+ groups exist) */}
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
                All ({items.length})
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

          {/* Numbered Thumbnail Grid (#01, #02, #03...) */}
          <div
            data-testid="thread-media-grid"
            className="grid grid-cols-2 2xl:grid-cols-3 gap-2"
          >
            {filteredItems.map((item) => {
              const isSelected = item.key === activeItem.key;
              return (
                <button
                  key={item.key}
                  type="button"
                  onClick={() => onSelectKey(item.key)}
                  className={`group/card rounded-lg border overflow-hidden text-left transition-colors cursor-pointer ${
                    isSelected
                      ? 'border-[var(--ui-accent)] bg-[rgba(var(--ui-accent-rgb),0.10)]'
                      : 'border-white/[0.08] bg-[#0D1017] hover:border-white/22'
                  }`}
                >
                  <div className="aspect-[4/3] w-full bg-[#07090E] overflow-hidden">
                    {failedKeys[item.key] ? (
                      <div className="w-full h-full flex items-center justify-center text-zinc-600">
                        <ImageIcon className="w-4 h-4" />
                      </div>
                    ) : (
                      <img
                        src={withImageCacheBust(item.src, reloadNonce)}
                        alt={item.alt}
                        loading="lazy"
                        decoding="async"
                        onError={() => markFailed(item.key)}
                        className="w-full h-full object-cover block transition-transform duration-200 group-hover/card:scale-[1.03]"
                      />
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
        </div>
      </aside>

      {/* Optional Fullscreen Modal triggered from Hero toolbar */}
      {fullscreen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`Fullscreen preview: ${activeItem.filename}`}
          onClick={() => setFullscreen(false)}
          className="fixed inset-0 z-50 bg-black/88 backdrop-blur-md flex flex-col items-center justify-center p-6"
        >
          <button
            type="button"
            aria-label="Close fullscreen preview"
            onClick={() => setFullscreen(false)}
            className="fixed top-4 right-4 w-9 h-9 rounded-full border border-white/15 bg-black/70 hover:bg-black text-white inline-flex items-center justify-center cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
          <img
            src={activeSrc}
            alt={activeItem.alt}
            onClick={(e) => e.stopPropagation()}
            style={pixelated ? { imageRendering: 'pixelated' } : undefined}
            className="max-w-full max-h-[86vh] object-contain rounded-lg border border-white/12 bg-[#07090E] shadow-2xl"
          />
          <div
            onClick={(e) => e.stopPropagation()}
            className="mt-3 font-mono text-xs text-zinc-300"
          >
            {formatOrdinal(activeItem.index)} {activeItem.filename} — {activeItem.rawSource}
          </div>
        </div>
      )}
    </>
  );
}
