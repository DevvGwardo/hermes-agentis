import { Fragment, memo, useMemo, useState, type ReactNode } from 'react';
import {
  ArrowUpRight,
  Box,
  Check,
  Copy,
  Download,
  Film,
  Maximize2,
  Minimize2,
  Music,
  PanelRightOpen,
  Play,
  RotateCcw,
  Square,
} from 'lucide-react';
import {
  buildPreviewHtmlDocument,
  detectPreviewableArtifact,
  inferArtifactFilename,
} from '../utils/artifactPreview';
import {
  hasRichMarkdownSyntax,
  parseThreadMarkdown,
  type InlineToken,
} from '../utils/threadMarkdown';
import { extractMessageImages, type ChatImageItem } from '../utils/threadImages';
import { isGlslFragmentBlock } from '../utils/shaderPresets';
import { extractMessageGameAssets, type ChatAssetItem } from '../utils/threadAssets';
import { DecodedText } from './DecodedText';
import { GlbAssetCard } from './GlbAssetCard';
import { ThreadImageGallery } from './ThreadImageGallery';

interface ThreadMessageContentProps {
  text: string;
  entryId?: string;
  animateDecode?: boolean;
  isErrorDiagnostic?: boolean;
  highlightQuery?: string;
  onSelectImage?: (image: ChatImageItem) => void;
  onSelectAsset?: (asset: ChatAssetItem) => void;
  onOpenGlslInLab?: (code: string) => void;
}

export function renderHighlightedText(text: string, query: string): ReactNode {
  const clean = query.trim();
  if (!clean) return text;
  const lowerText = text.toLowerCase();
  const lowerQuery = clean.toLowerCase();
  const nodes: ReactNode[] = [];
  let cursor = 0;
  let matchIdx = lowerText.indexOf(lowerQuery, cursor);
  let keyIdx = 0;

  while (matchIdx !== -1) {
    if (matchIdx > cursor) {
      nodes.push(text.slice(cursor, matchIdx));
    }
    nodes.push(
      <mark
        key={`hl-${keyIdx++}`}
        className="rounded px-0.5 bg-amber-300/25 text-amber-100 border border-amber-300/35"
      >
        {text.slice(matchIdx, matchIdx + clean.length)}
      </mark>
    );
    cursor = matchIdx + clean.length;
    matchIdx = lowerText.indexOf(lowerQuery, cursor);
  }

  if (cursor < text.length) {
    nodes.push(text.slice(cursor));
  }
  return nodes.length > 0 ? nodes : text;
}

function renderInlineTokens(tokens: InlineToken[], highlightQuery: string): ReactNode {
  return tokens.map((token, idx) => {
    switch (token.type) {
      case 'text':
        return (
          <Fragment key={idx}>
            {renderHighlightedText(token.text, highlightQuery)}
          </Fragment>
        );
      case 'code':
        return (
          <code
            key={idx}
            className="font-mono text-[12.5px] px-1.5 py-0.5 rounded-md bg-white/[0.07] border border-white/[0.09] text-zinc-100 break-words"
          >
            {renderHighlightedText(token.text, highlightQuery)}
          </code>
        );
      case 'strong':
        return (
          <strong key={idx} className="font-semibold text-white">
            {renderInlineTokens(token.children, highlightQuery)}
          </strong>
        );
      case 'em':
        return (
          <em key={idx} className="italic text-zinc-200">
            {renderInlineTokens(token.children, highlightQuery)}
          </em>
        );
      case 'strike':
        return (
          <del key={idx} className="line-through text-zinc-400">
            {renderInlineTokens(token.children, highlightQuery)}
          </del>
        );
      case 'link':
        return (
          <a
            key={idx}
            href={token.href}
            target="_blank"
            rel="noopener noreferrer"
            className="text-[var(--ui-accent-soft)] hover:text-white underline underline-offset-4 decoration-white/30 break-all transition-colors"
          >
            {renderHighlightedText(token.label, highlightQuery)}
          </a>
        );
      default:
        return null;
    }
  });
}

const InlineGameAssetStrip = memo(function InlineGameAssetStrip({
  assets,
  onSelectAsset,
}: {
  assets: ChatAssetItem[];
  onSelectAsset?: (asset: ChatAssetItem) => void;
}) {
  if (assets.length === 0) return null;

  return (
    <div data-testid="thread-game-asset-strip" className="my-2 flex flex-wrap gap-2">
      {assets.map((asset) => {
        if (asset.kind === '3d' && (asset.extension === '.glb' || asset.extension === '.gltf')) {
          return (
            <GlbAssetCard
              key={asset.key}
              asset={asset}
              onInspect={(a) => onSelectAsset?.(a)}
            />
          );
        }
        const badgeClass =
          asset.kind === '3d'
            ? 'border-cyan-400/35 bg-cyan-500/15 text-cyan-200'
            : asset.kind === 'audio'
            ? 'border-amber-400/35 bg-amber-500/15 text-amber-200'
            : 'border-violet-400/35 bg-violet-500/15 text-violet-200';
        const Icon = asset.kind === '3d' ? Box : asset.kind === 'audio' ? Music : Film;
        const typeText =
          asset.kind === '3d'
            ? `3D ${asset.extension.replace('.', '').toUpperCase()}`
            : asset.kind === 'audio'
            ? `SFX ${asset.extension.replace('.', '').toUpperCase()}`
            : `VIDEO ${asset.extension.replace('.', '').toUpperCase()}`;

        return (
          <button
            key={asset.key}
            type="button"
            data-testid="thread-game-asset-card"
            onClick={() => onSelectAsset?.(asset)}
            className="group/asset flex items-center gap-2.5 rounded-xl border border-white/[0.11] bg-[#0C1018]/92 hover:border-[rgba(var(--ui-accent-rgb),0.55)] hover:bg-[#101624] px-3 py-2 text-left transition-colors cursor-pointer max-w-full"
          >
            <div
              className={`w-8 h-8 rounded-lg border flex items-center justify-center shrink-0 ${badgeClass}`}
            >
              <Icon className="w-4 h-4" />
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5">
                <span className="font-mono text-xs font-medium text-white truncate max-w-[220px]">
                  {asset.filename}
                </span>
                <span
                  className={`px-1.5 py-0.5 rounded border font-mono text-[9px] shrink-0 ${badgeClass}`}
                >
                  {typeText}
                </span>
              </div>
              <div className="font-mono text-[10px] text-zinc-400 truncate max-w-[260px]">
                {asset.rawSource}
              </div>
            </div>
            <div className="font-mono text-[10.5px] text-[var(--ui-accent-soft)] group-hover/asset:text-white inline-flex items-center gap-0.5 shrink-0 pl-1">
              <span className="hidden sm:inline">Stage</span>
              <ArrowUpRight className="w-3.5 h-3.5" />
            </div>
          </button>
        );
      })}
    </div>
  );
});

const CodeBlockCard = memo(function CodeBlockCard({
  language,
  code,
  highlightQuery,
  previewAssetKey,
  onOpenInStage,
  onOpenGlslInLab,
}: {
  language: string;
  code: string;
  highlightQuery: string;
  previewAssetKey?: string;
  onOpenInStage?: (asset: ChatAssetItem) => void;
  onOpenGlslInLab?: (code: string) => void;
}) {
  const [copied, setCopied] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [reloadNonce, setReloadNonce] = useState(0);

  const playableInfo = useMemo(() => detectPreviewableArtifact(language, code), [language, code]);
  const isGlslFrag = useMemo(() => isGlslFragmentBlock(language, code), [language, code]);
  const previewDoc = useMemo(
    () => (playing && playableInfo.playable ? buildPreviewHtmlDocument(language, code) : ''),
    [playing, playableInfo.playable, language, code]
  );
  const downloadName = useMemo(() => inferArtifactFilename(language, code), [language, code]);

  const handleCopy = () => {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(code).catch(() => {});
    }
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1500);
  };

  const handleDownload = () => {
    if (typeof document === 'undefined' || typeof URL === 'undefined') return;
    const blob = new Blob([code], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = downloadName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const handleDockToStage = () => {
    if (!onOpenInStage || !playableInfo.playable) return;
    onOpenInStage({
      key: previewAssetKey || `preview:inline:${downloadName}`,
      kind: 'preview',
      src: '',
      rawSource: `${playableInfo.label} · ${downloadName}`,
      alt: `${playableInfo.label} (${downloadName})`,
      filename: downloadName,
      extension: '.html',
      isLocalFile: false,
      previewHtml: buildPreviewHtmlDocument(language, code),
      previewLabel: playableInfo.label,
    });
  };

  return (
    <div
      data-testid="thread-code-block"
      className="my-2 rounded-xl border border-white/[0.10] bg-[#0C0E14]/92 overflow-hidden"
    >
      <div className="flex items-center justify-between gap-2 px-3 py-1.5 border-b border-white/[0.07] bg-white/[0.025]">
        <div className="flex items-center gap-2 min-w-0">
          <span className="font-mono text-[10.5px] text-zinc-400">
            {language || 'code'}
          </span>
          {playableInfo.playable && (
            <span className="font-mono text-[9.5px] px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-400/25">
              {playableInfo.label}
            </span>
          )}
        </div>
        <div className="flex items-center gap-2.5 shrink-0">
          {isGlslFrag && onOpenGlslInLab && (
            <button
              type="button"
              data-testid="code-block-run-glsl"
              onClick={() => onOpenGlslInLab(code)}
              title="Open this fragment shader in the right-side GLSL Lab"
              className="font-mono text-[10.5px] text-cyan-300 hover:text-white inline-flex items-center gap-1 transition-colors cursor-pointer"
            >
              <Play className="w-3 h-3" />
              <span>GLSL Lab</span>
            </button>
          )}
          {playableInfo.playable && (
            <>
              <button
                type="button"
                onClick={() => setPlaying((p) => !p)}
                aria-label={playing ? 'Stop live preview' : 'Run live preview'}
                className={`ui-tactile inline-flex items-center gap-1 font-mono text-[10.5px] px-2 py-0.5 rounded-md border transition-colors cursor-pointer ${
                  playing
                    ? 'border-rose-400/35 bg-rose-500/15 text-rose-200 hover:bg-rose-500/25'
                    : 'border-emerald-400/35 bg-emerald-500/15 text-emerald-200 hover:bg-emerald-500/25'
                }`}
              >
                {playing ? (
                  <>
                    <Square className="w-2.5 h-2.5 fill-current" />
                    <span>Stop</span>
                  </>
                ) : (
                  <>
                    <Play className="w-2.5 h-2.5 fill-current" />
                    <span>Preview</span>
                  </>
                )}
              </button>
              {onOpenInStage && (
                <button
                  type="button"
                  onClick={handleDockToStage}
                  title="Open playable preview in right-side Game Dev Stage"
                  className="ui-tactile inline-flex items-center gap-1 font-mono text-[10.5px] px-2 py-0.5 rounded-md border border-[rgba(var(--ui-accent-rgb),0.4)] bg-[rgba(var(--ui-accent-rgb),0.14)] text-zinc-100 hover:bg-[rgba(var(--ui-accent-rgb),0.24)] transition-colors cursor-pointer"
                >
                  <PanelRightOpen className="w-2.5 h-2.5" />
                  <span>Stage</span>
                </button>
              )}
              {playing && (
                <>
                  <button
                    type="button"
                    onClick={() => setReloadNonce((n) => n + 1)}
                    aria-label="Reload preview"
                    className="ui-tactile inline-flex items-center gap-1 font-mono text-[10.5px] text-zinc-400 hover:text-white transition-colors cursor-pointer"
                  >
                    <RotateCcw className="w-3 h-3" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setExpanded((e) => !e)}
                    aria-label={expanded ? 'Compact preview' : 'Expand preview'}
                    className="ui-tactile inline-flex items-center gap-1 font-mono text-[10.5px] text-zinc-400 hover:text-white transition-colors cursor-pointer"
                  >
                    {expanded ? <Minimize2 className="w-3 h-3" /> : <Maximize2 className="w-3 h-3" />}
                  </button>
                </>
              )}
            </>
          )}
          <button
            type="button"
            onClick={handleDownload}
            aria-label={`Download ${downloadName}`}
            title={`Download ${downloadName}`}
            className="ui-tactile inline-flex items-center gap-1 font-mono text-[10.5px] text-zinc-400 hover:text-white transition-colors cursor-pointer"
          >
            <Download className="w-3 h-3" />
            <span className="hidden sm:inline">Save</span>
          </button>
          <button
            type="button"
            onClick={handleCopy}
            aria-label="Copy code block"
            className="ui-tactile inline-flex items-center gap-1 font-mono text-[10.5px] text-zinc-400 hover:text-white transition-colors cursor-pointer"
          >
            {copied ? (
              <>
                <Check className="w-3 h-3 text-[var(--ui-accent-soft)]" />
                <span className="text-[var(--ui-accent-soft)]">Copied</span>
              </>
            ) : (
              <>
                <Copy className="w-3 h-3" />
                <span>Copy</span>
              </>
            )}
          </button>
        </div>
      </div>
      {playing && playableInfo.playable && (
        <div
          data-testid="thread-artifact-preview"
          className="border-b border-white/[0.08] bg-[#07090D]"
        >
          <iframe
            key={reloadNonce}
            title={playableInfo.label || 'Live Preview'}
            sandbox="allow-scripts"
            srcDoc={previewDoc}
            className={`w-full block border-0 transition-[height] duration-200 ${
              expanded ? 'h-[560px]' : 'h-[360px]'
            }`}
          />
        </div>
      )}
      <pre className="p-3 overflow-x-auto cyber-scroll font-mono text-[12px] leading-[1.6] text-zinc-100">
        <code>{renderHighlightedText(code, highlightQuery)}</code>
      </pre>
    </div>
  );
});

export const ThreadMessageContent = memo(function ThreadMessageContent({
  text,
  entryId,
  animateDecode = false,
  isErrorDiagnostic = false,
  highlightQuery = '',
  onSelectImage,
  onSelectAsset,
  onOpenGlslInLab,
}: ThreadMessageContentProps) {
  const cleanQuery = highlightQuery.trim();
  const gameAssets = useMemo(
    () => (isErrorDiagnostic ? [] : extractMessageGameAssets(text)),
    [text, isErrorDiagnostic]
  );
  const useStructured =
    !isErrorDiagnostic &&
    (hasRichMarkdownSyntax(text) || cleanQuery.length > 0 || gameAssets.length > 0);

  const { blocks, trailingImages } = useMemo(() => {
    if (!useStructured) {
      return { blocks: [] as ReturnType<typeof parseThreadMarkdown>, trailingImages: [] as ChatImageItem[] };
    }
    const parsedBlocks = parseThreadMarkdown(text);
    const inlineImageKeys = new Set<string>();
    for (const b of parsedBlocks) {
      if (b.type === 'image-group') {
        for (const img of b.images) inlineImageKeys.add(img.key);
      }
    }
    return {
      blocks: parsedBlocks,
      trailingImages: extractMessageImages(text, inlineImageKeys),
    };
  }, [useStructured, text]);

  if (!useStructured) {
    return (
      <p
        className={`text-[14.5px] sm:text-[15px] leading-[1.68] font-normal whitespace-pre-wrap break-words ${
          isErrorDiagnostic ? 'text-rose-100/95' : 'text-[#F1F5F9]'
        }`}
      >
        {cleanQuery ? (
          renderHighlightedText(text, cleanQuery)
        ) : (
          <DecodedText text={text} animate={animateDecode} />
        )}
      </p>
    );
  }
  let playablePreviewIdx = 0;

  return (
    <div
      data-testid="thread-markdown-content"
      className="space-y-2.5 text-[14.5px] sm:text-[15px] leading-[1.68] font-normal text-[#F1F5F9] break-words"
    >
      {blocks.map((block, bIdx) => {
        if (block.type === 'heading') {
          const headingClass =
            block.level === 1
              ? 'text-[17px] font-semibold text-white tracking-tight pt-1'
              : block.level === 2
              ? 'text-[15.5px] font-semibold text-white tracking-tight pt-1'
              : 'text-[14.5px] font-semibold text-zinc-100 pt-0.5';
          return (
            <div key={bIdx} className={headingClass}>
              {renderInlineTokens(block.tokens, cleanQuery)}
            </div>
          );
        }

        if (block.type === 'code') {
          const isPlayable = detectPreviewableArtifact(block.language, block.code).playable;
          const previewKey =
            isPlayable && entryId ? `preview:${entryId}:${playablePreviewIdx++}` : undefined;
          return (
            <CodeBlockCard
              key={bIdx}
              language={block.language}
              code={block.code}
              highlightQuery={cleanQuery}
              previewAssetKey={previewKey}
              onOpenInStage={onSelectAsset}
              onOpenGlslInLab={onOpenGlslInLab}
            />
          );
        }

        if (block.type === 'hr') {
          return <hr key={bIdx} className="border-white/[0.08] my-2" />;
        }

        if (block.type === 'image-group') {
          return <ThreadImageGallery key={bIdx} images={block.images} onSelectImage={onSelectImage} />;
        }

        if (block.type === 'blockquote') {
          return (
            <div
              key={bIdx}
              className="rounded-lg border border-white/[0.08] bg-white/[0.025] px-3 py-2 text-[13.5px] text-zinc-300 space-y-1"
            >
              {block.lines.map((lineTokens, lIdx) => (
                <p key={lIdx}>{renderInlineTokens(lineTokens, cleanQuery)}</p>
              ))}
            </div>
          );
        }

        if (block.type === 'ul') {
          return (
            <ul key={bIdx} className="space-y-1.5 pl-4 list-disc marker:text-zinc-500">
              {block.items.map((itemTokens, iIdx) => (
                <li key={iIdx} className="pl-1">
                  {renderInlineTokens(itemTokens, cleanQuery)}
                </li>
              ))}
            </ul>
          );
        }

        if (block.type === 'ol') {
          return (
            <ol
              key={bIdx}
              start={block.start}
              className="space-y-1.5 pl-5 list-decimal marker:text-zinc-400 marker:font-mono marker:text-[12.5px] tabular-nums"
            >
              {block.items.map((itemTokens, iIdx) => (
                <li key={iIdx} className="pl-1">
                  {renderInlineTokens(itemTokens, cleanQuery)}
                </li>
              ))}
            </ol>
          );
        }

        return (
          <p key={bIdx} className="whitespace-pre-wrap">
            {block.lines.map((lineTokens, lIdx) => (
              <Fragment key={lIdx}>
                {lIdx > 0 && <br />}
                {renderInlineTokens(lineTokens, cleanQuery)}
              </Fragment>
            ))}
          </p>
        );
      })}
      {gameAssets.length > 0 && (
        <InlineGameAssetStrip assets={gameAssets} onSelectAsset={onSelectAsset} />
      )}
      {trailingImages.length > 0 && (
        <ThreadImageGallery images={trailingImages} onSelectImage={onSelectImage} />
      )}
    </div>
  );
});
