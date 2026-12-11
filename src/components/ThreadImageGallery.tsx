import { useEffect, useState } from 'react';
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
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
  getGalleryLayout,
  withImageCacheBust,
  type ChatImageItem,
} from '../utils/threadImages';

interface ThreadImageGalleryProps {
  images: ChatImageItem[];
  compact?: boolean;
  onSelectImage?: (image: ChatImageItem) => void;
}

const MAX_VISIBLE_TILES = 6;

export function ThreadImageGallery({
  images,
  compact = false,
  onSelectImage,
}: ThreadImageGalleryProps) {
  const [failedKeys, setFailedKeys] = useState<Record<string, boolean>>({});
  const [lightboxIdx, setLightboxIdx] = useState<number | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [copiedPath, setCopiedPath] = useState(false);
  const [copiedImg, setCopiedImg] = useState(false);
  const [zoomed, setZoomed] = useState(false);
  const [pixelated, setPixelated] = useState(false);

  const count = images.length;
  const layout = getGalleryLayout(count);
  const visibleImages = images.slice(0, MAX_VISIBLE_TILES);
  const overflowCount = Math.max(0, count - MAX_VISIBLE_TILES);

  useEffect(() => {
    if (lightboxIdx === null) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setLightboxIdx(null);
      } else if (e.key === 'ArrowRight' && count > 1) {
        setLightboxIdx((idx) => (idx === null ? null : (idx + 1) % count));
      } else if (e.key === 'ArrowLeft' && count > 1) {
        setLightboxIdx((idx) => (idx === null ? null : (idx - 1 + count) % count));
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [lightboxIdx, count]);

  if (count === 0) return null;

  const markFailed = (key: string) => {
    setFailedKeys((prev) => (prev[key] ? prev : { ...prev, [key]: true }));
  };

  const handleReloadAll = () => {
    setFailedKeys({});
    setReloadNonce((n) => n + 1);
  };

  const activeLightbox = lightboxIdx !== null ? images[lightboxIdx] : null;
  const activeLightboxSrc = activeLightbox
    ? withImageCacheBust(activeLightbox.src, reloadNonce)
    : '';

  const handleCopyPath = () => {
    if (!activeLightbox) return;
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(activeLightbox.rawSource).catch(() => {});
    }
    setCopiedPath(true);
    window.setTimeout(() => setCopiedPath(false), 1500);
  };

  const handleCopyImage = async () => {
    if (!activeLightbox || typeof navigator === 'undefined') return;
    const ClipboardItemCtor = (
      window as unknown as { ClipboardItem?: new (items: Record<string, Blob>) => ClipboardItem }
    ).ClipboardItem;
    if (!navigator.clipboard?.write || !ClipboardItemCtor) {
      handleCopyPath();
      return;
    }
    try {
      const resp = await fetch(activeLightboxSrc);
      const blob = await resp.blob();
      const mime = blob.type || 'image/png';
      await navigator.clipboard.write([new ClipboardItemCtor({ [mime]: blob })]);
      setCopiedImg(true);
      window.setTimeout(() => setCopiedImg(false), 1500);
    } catch {
      handleCopyPath();
    }
  };

  return (
    <>
      <div
        data-testid="thread-image-gallery"
        data-layout={layout}
        data-count={count}
        className={`my-2 rounded-xl border border-white/[0.10] bg-[#0C0E14]/90 overflow-hidden ${
          layout === 'single' ? (compact ? 'max-w-[340px]' : 'max-w-[480px]') : 'w-full'
        }`}
      >
        {count > 1 && (
          <div className="flex items-center justify-between gap-2 px-3 py-1.5 border-b border-white/[0.07] bg-white/[0.025]">
            <div className="flex items-center gap-1.5 min-w-0">
              <ImageIcon className="w-3 h-3 text-[var(--ui-accent-soft)] shrink-0" />
              <span className="font-mono text-[10.5px] text-zinc-300">
                {count} images
              </span>
            </div>
            <div className="flex items-center gap-2.5 shrink-0">
              <button
                type="button"
                onClick={handleReloadAll}
                title="Reload image previews from disk"
                className="font-mono text-[10.5px] text-zinc-400 hover:text-white inline-flex items-center gap-1 transition-colors cursor-pointer"
              >
                <RotateCcw className="w-2.5 h-2.5" />
                <span className="hidden sm:inline">Refresh</span>
              </button>
              <button
                type="button"
                data-testid="thread-image-gallery-expand"
                onClick={() => {
                  if (onSelectImage && images[0]) {
                    onSelectImage(images[0]);
                  } else {
                    setLightboxIdx(0);
                  }
                }}
                className="font-mono text-[10.5px] text-zinc-400 hover:text-white inline-flex items-center gap-1 transition-colors cursor-pointer"
              >
                <Maximize2 className="w-2.5 h-2.5" />
                <span>View all</span>
              </button>
            </div>
          </div>
        )}

        <div
          className={
            layout === 'single'
              ? 'p-1.5'
              : layout === 'grid'
              ? 'p-1.5 grid grid-cols-2 sm:grid-cols-3 gap-1.5'
              : 'p-1.5 grid grid-cols-2 gap-1.5'
          }
        >
          {visibleImages.map((img, idx) => {
            const isFailed = Boolean(failedKeys[img.key]);
            const isTrioHero = layout === 'trio' && idx === 0;
            const isOverflowTile = overflowCount > 0 && idx === MAX_VISIBLE_TILES - 1;
            const tileSrc = withImageCacheBust(img.src, reloadNonce);

            const tileAspect =
              layout === 'single'
                ? compact
                  ? 'max-h-[240px]'
                  : 'max-h-[380px]'
                : isTrioHero
                ? 'col-span-2 aspect-[16/9]'
                : layout === 'grid'
                ? 'aspect-square'
                : 'aspect-[4/3]';

            return (
              <button
                key={img.key}
                type="button"
                data-testid="thread-image-tile"
                onClick={() => {
                  if (onSelectImage) {
                    onSelectImage(img);
                  } else {
                    setLightboxIdx(idx);
                  }
                }}
                title={`${img.alt} (${img.rawSource})`}
                className={`group/img relative w-full overflow-hidden rounded-lg border border-white/[0.08] bg-[#07090E] text-left focus:outline-none focus:border-[var(--ui-accent)] transition-colors cursor-pointer ${tileAspect}`}
              >
                {isFailed ? (
                  <div className="w-full h-full min-h-[112px] p-3 flex flex-col items-center justify-center gap-1.5 text-center">
                    <ImageIcon className="w-5 h-5 text-zinc-500" />
                    <span className="font-mono text-[11px] text-zinc-300 truncate max-w-full">
                      {img.filename}
                    </span>
                    <span className="font-mono text-[10px] text-zinc-500 truncate max-w-full">
                      Preview unavailable
                    </span>
                  </div>
                ) : (
                  <img
                    src={tileSrc}
                    alt={img.alt}
                    loading="lazy"
                    decoding="async"
                    onError={() => markFailed(img.key)}
                    className={
                      layout === 'single'
                        ? `w-full ${compact ? 'max-h-[240px]' : 'max-h-[380px]'} object-contain bg-black/40 block`
                        : 'w-full h-full object-cover block transition-transform duration-200 group-hover/img:scale-[1.02]'
                    }
                  />
                )}

                {!isOverflowTile && !isFailed && (
                  <div
                    className={`absolute inset-x-0 bottom-0 px-2 py-1.5 bg-gradient-to-t from-black/85 via-black/45 to-transparent flex items-center justify-between gap-2 transition-opacity ${
                      layout === 'single'
                        ? 'opacity-90 group-hover/img:opacity-100'
                        : 'opacity-0 group-hover/img:opacity-100'
                    }`}
                  >
                    <span className="font-mono text-[10px] text-zinc-100 truncate">
                      {img.filename}
                    </span>
                    <Maximize2 className="w-3 h-3 text-zinc-200 shrink-0" />
                  </div>
                )}

                {isOverflowTile && (
                  <div className="absolute inset-0 bg-black/68 backdrop-blur-[2px] flex items-center justify-center">
                    <span className="font-mono text-sm font-semibold text-white">
                      +{overflowCount + 1} more
                    </span>
                  </div>
                )}
              </button>
            );
          })}
        </div>
      </div>

      {/* Grouped Image Lightbox Modal */}
      {activeLightbox && lightboxIdx !== null && (
        <div
          data-testid="thread-image-lightbox"
          role="dialog"
          aria-modal="true"
          aria-label={`Image preview: ${activeLightbox.filename}`}
          onClick={() => setLightboxIdx(null)}
          className="fixed inset-0 z-50 bg-black/85 backdrop-blur-md flex flex-col items-center justify-between p-4 sm:p-6"
        >
          {/* Top Bar */}
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-5xl flex flex-wrap items-center justify-between gap-2 rounded-xl border border-white/12 bg-[#0E1117]/92 px-3.5 py-2 text-xs"
          >
            <div className="flex items-center gap-2 min-w-0">
              <ImageIcon className="w-3.5 h-3.5 text-[var(--ui-accent-soft)] shrink-0" />
              <span className="font-mono text-white truncate max-w-[200px] sm:max-w-[320px]">
                {activeLightbox.filename}
              </span>
              {count > 1 && (
                <span className="font-mono text-[11px] text-zinc-400 tabular-nums shrink-0">
                  {lightboxIdx + 1} / {count}
                </span>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={handleReloadAll}
                title="Reload latest image from disk"
                className="h-7 px-2 rounded-lg border border-white/12 bg-white/[0.04] hover:bg-white/[0.1] text-[11px] text-zinc-200 hover:text-white inline-flex items-center gap-1 transition-colors cursor-pointer"
              >
                <RotateCcw className="w-3 h-3" />
                <span className="hidden md:inline">Reload</span>
              </button>
              <button
                type="button"
                onClick={() => setZoomed((z) => !z)}
                aria-pressed={zoomed}
                title={zoomed ? 'Fit to screen' : 'Zoom to 1:1'}
                className={`h-7 px-2 rounded-lg border text-[11px] inline-flex items-center gap-1 transition-colors cursor-pointer ${
                  zoomed
                    ? 'border-[rgba(var(--ui-accent-rgb),0.5)] bg-[rgba(var(--ui-accent-rgb),0.18)] text-white'
                    : 'border-white/12 bg-white/[0.04] hover:bg-white/[0.1] text-zinc-200 hover:text-white'
                }`}
              >
                {zoomed ? <ZoomOut className="w-3 h-3" /> : <ZoomIn className="w-3 h-3" />}
                <span className="hidden md:inline">{zoomed ? 'Fit' : '1:1'}</span>
              </button>
              <button
                type="button"
                onClick={() => setPixelated((p) => !p)}
                aria-pressed={pixelated}
                title="Toggle crisp nearest-neighbor scaling (ideal for pixel art & sprites)"
                className={`h-7 px-2 rounded-lg border text-[11px] inline-flex items-center gap-1 transition-colors cursor-pointer ${
                  pixelated
                    ? 'border-[rgba(var(--ui-accent-rgb),0.5)] bg-[rgba(var(--ui-accent-rgb),0.18)] text-white'
                    : 'border-white/12 bg-white/[0.04] hover:bg-white/[0.1] text-zinc-200 hover:text-white'
                }`}
              >
                <Grid2X2 className="w-3 h-3" />
                <span className="hidden md:inline">Crisp</span>
              </button>
              <button
                type="button"
                onClick={handleCopyPath}
                title="Copy file path or URL"
                className="h-7 px-2 rounded-lg border border-white/12 bg-white/[0.04] hover:bg-white/[0.1] text-[11px] text-zinc-200 hover:text-white inline-flex items-center gap-1 transition-colors cursor-pointer"
              >
                {copiedPath ? (
                  <>
                    <Check className="w-3 h-3 text-[var(--ui-accent-soft)]" />
                    <span className="hidden sm:inline text-[var(--ui-accent-soft)]">Copied</span>
                  </>
                ) : (
                  <>
                    <Copy className="w-3 h-3" />
                    <span className="hidden sm:inline">Path</span>
                  </>
                )}
              </button>
              <button
                type="button"
                onClick={() => void handleCopyImage()}
                title="Copy image to clipboard"
                className="h-7 px-2 rounded-lg border border-white/12 bg-white/[0.04] hover:bg-white/[0.1] text-[11px] text-zinc-200 hover:text-white inline-flex items-center gap-1 transition-colors cursor-pointer"
              >
                {copiedImg ? (
                  <>
                    <Check className="w-3 h-3 text-[var(--ui-accent-soft)]" />
                    <span className="hidden sm:inline text-[var(--ui-accent-soft)]">Copied</span>
                  </>
                ) : (
                  <>
                    <ImageIcon className="w-3 h-3" />
                    <span className="hidden sm:inline">Copy img</span>
                  </>
                )}
              </button>
              <a
                href={activeLightboxSrc}
                target="_blank"
                rel="noopener noreferrer"
                className="h-7 px-2 rounded-lg border border-white/12 bg-white/[0.04] hover:bg-white/[0.1] text-[11px] text-zinc-200 hover:text-white inline-flex items-center gap-1 transition-colors"
              >
                <ExternalLink className="w-3 h-3" />
                <span className="hidden sm:inline">Open</span>
              </a>
              <a
                href={activeLightboxSrc}
                download={activeLightbox.filename}
                className="h-7 px-2 rounded-lg border border-white/12 bg-white/[0.04] hover:bg-white/[0.1] text-[11px] text-zinc-200 hover:text-white inline-flex items-center gap-1 transition-colors"
              >
                <Download className="w-3 h-3" />
                <span className="hidden sm:inline">Save</span>
              </a>
              <button
                type="button"
                aria-label="Close image preview"
                onClick={() => setLightboxIdx(null)}
                className="w-7 h-7 rounded-lg text-zinc-400 hover:text-white hover:bg-white/[0.09] inline-flex items-center justify-center transition-colors cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          {/* Center Image Stage */}
          <div
            onClick={(e) => e.stopPropagation()}
            className="relative flex-1 w-full max-w-5xl min-h-0 my-3 flex items-center justify-center overflow-auto cyber-scroll"
          >
            {count > 1 && (
              <button
                type="button"
                aria-label="Previous image"
                onClick={() => setLightboxIdx((lightboxIdx - 1 + count) % count)}
                className="fixed left-4 sm:left-8 top-1/2 -translate-y-1/2 z-10 w-9 h-9 rounded-full border border-white/15 bg-black/65 hover:bg-black/85 text-white inline-flex items-center justify-center transition-colors cursor-pointer"
              >
                <ChevronLeft className="w-5 h-5" />
              </button>
            )}

            <img
              src={activeLightboxSrc}
              alt={activeLightbox.alt}
              style={pixelated ? { imageRendering: 'pixelated' } : undefined}
              onClick={() => setZoomed((z) => !z)}
              className={
                zoomed
                  ? 'max-w-none max-h-none rounded-lg border border-white/12 bg-[#07090E] shadow-2xl cursor-zoom-out'
                  : 'max-w-full max-h-[72vh] object-contain rounded-lg border border-white/12 bg-[#07090E] shadow-2xl cursor-zoom-in'
              }
            />

            {count > 1 && (
              <button
                type="button"
                aria-label="Next image"
                onClick={() => setLightboxIdx((lightboxIdx + 1) % count)}
                className="fixed right-4 sm:right-8 top-1/2 -translate-y-1/2 z-10 w-9 h-9 rounded-full border border-white/15 bg-black/65 hover:bg-black/85 text-white inline-flex items-center justify-center transition-colors cursor-pointer"
              >
                <ChevronRight className="w-5 h-5" />
              </button>
            )}
          </div>

          {/* Bottom Caption & Grouped Thumbnail Strip */}
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-5xl flex flex-col items-center gap-2"
          >
            <div className="font-mono text-[11px] text-zinc-400 truncate max-w-full">
              {activeLightbox.rawSource}
            </div>
            {count > 1 && (
              <div className="flex items-center gap-1.5 overflow-x-auto max-w-full py-1 px-2 rounded-xl border border-white/10 bg-[#0E1117]/90">
                {images.map((thumb, tIdx) => (
                  <button
                    key={thumb.key}
                    type="button"
                    onClick={() => setLightboxIdx(tIdx)}
                    aria-label={`View ${thumb.filename}`}
                    className={`w-11 h-11 rounded-md overflow-hidden border shrink-0 transition-opacity cursor-pointer ${
                      tIdx === lightboxIdx
                        ? 'border-[var(--ui-accent)] opacity-100'
                        : 'border-white/10 opacity-55 hover:opacity-90'
                    }`}
                  >
                    <img
                      src={withImageCacheBust(thumb.src, reloadNonce)}
                      alt={thumb.alt}
                      className="w-full h-full object-cover"
                    />
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </>
  );
}
