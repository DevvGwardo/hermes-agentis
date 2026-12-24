import { useMemo, useRef, useState } from 'react';
import { ArrowLeftRight, Blend, Link2 } from 'lucide-react';
import { auditModelBudget, clampSplitRatio } from '../utils/gameStageTools';
import { formatFileSize, withAssetCacheBust, type ThreadAssetItem } from '../utils/threadAssets';
import { GameModelViewer, type ModelStats } from './GameModelViewer';

interface AssetCompareViewProps {
  afterItem: ThreadAssetItem;
  beforeItem: ThreadAssetItem;
  candidates: ThreadAssetItem[];
  reloadNonce: number;
  pixelated?: boolean;
  checkerboardStyle?: React.CSSProperties;
  onChangeBeforeKey: (key: string) => void;
  onSwap: () => void;
  onSendSnapshotToChat?: (dataUri: string, filename: string) => Promise<void> | void;
}

export function AssetCompareView({
  afterItem,
  beforeItem,
  candidates,
  reloadNonce,
  pixelated = false,
  checkerboardStyle,
  onChangeBeforeKey,
  onSwap,
  onSendSnapshotToChat,
}: AssetCompareViewProps) {
  const [splitRatio, setSplitRatio] = useState(0.5);
  const [diffBlend, setDiffBlend] = useState(false);
  const [statsBefore, setStatsBefore] = useState<ModelStats | null>(null);
  const [statsAfter, setStatsAfter] = useState<ModelStats | null>(null);
  const [syncCam, setSyncCam] = useState(true);
  const [syncToBefore, setSyncToBefore] = useState<{ pos: [number, number, number]; target: [number, number, number]; nonce: number } | null>(null);
  const [syncToAfter, setSyncToAfter] = useState<{ pos: [number, number, number]; target: [number, number, number]; nonce: number } | null>(null);
  const camNonceRef = useRef(0);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const draggingRef = useRef(false);

  const beforeSrc = withAssetCacheBust(beforeItem.src, reloadNonce);
  const afterSrc = withAssetCacheBust(afterItem.src, reloadNonce);

  const updateFromClientX = (clientX: number) => {
    const el = stageRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0) return;
    setSplitRatio(clampSplitRatio((clientX - rect.left) / rect.width));
  };

  const modelDeltas = useMemo(() => {
    if (!statsBefore || !statsAfter) return null;
    const fmt = (diff: number, unit: string) => `${diff > 0 ? '+' : ''}${diff.toLocaleString()} ${unit}`;

    const beforeAudit = auditModelBudget({
      profile: 'pc',
      triangles: statsBefore.triangles,
      meshes: statsBefore.meshes,
      materials: statsBefore.materials,
      width: statsBefore.width,
      height: statsBefore.height,
      depth: statsBefore.depth,
      qaReport: statsBefore.qaReport,
    });
    const afterAudit = auditModelBudget({
      profile: 'pc',
      triangles: statsAfter.triangles,
      meshes: statsAfter.meshes,
      materials: statsAfter.materials,
      width: statsAfter.width,
      height: statsAfter.height,
      depth: statsAfter.depth,
      qaReport: statsAfter.qaReport,
    });

    const sizeDelta =
      typeof beforeItem.sizeBytes === 'number' && typeof afterItem.sizeBytes === 'number'
        ? (() => {
            const diff = afterItem.sizeBytes - beforeItem.sizeBytes;
            return `${diff > 0 ? '+' : diff < 0 ? '-' : ''}${formatFileSize(Math.abs(diff))}`;
          })()
        : null;

    const c0Diff =
      statsAfter.qaReport && statsBefore.qaReport
        ? statsAfter.qaReport.color0Warnings.length - statsBefore.qaReport.color0Warnings.length
        : null;
    const rigBefore = statsBefore.qaReport
      ? statsBefore.qaReport.skinning.unweightedVerts + statsBefore.qaReport.skinning.over4Influences
      : null;
    const rigAfter = statsAfter.qaReport
      ? statsAfter.qaReport.skinning.unweightedVerts + statsAfter.qaReport.skinning.over4Influences
      : null;
    const rigDiff = rigBefore !== null && rigAfter !== null ? rigAfter - rigBefore : null;

    const trisDiff = statsAfter.triangles - statsBefore.triangles;
    const meshesDiff = statsAfter.meshes - statsBefore.meshes;
    const matsDiff = statsAfter.materials - statsBefore.materials;
    const sizeDiffBytes =
      typeof beforeItem.sizeBytes === 'number' && typeof afterItem.sizeBytes === 'number'
        ? afterItem.sizeBytes - beforeItem.sizeBytes
        : null;
    const gradeRank: Record<string, number> = { A: 4, B: 3, C: 2, D: 1 };
    const gradeDiff = (gradeRank[afterAudit.grade] ?? 0) - (gradeRank[beforeAudit.grade] ?? 0);

    return {
      tris: fmt(trisDiff, 'tris'),
      trisDiff,
      meshes: fmt(meshesDiff, 'dc/meshes'),
      meshesDiff,
      mats: fmt(matsDiff, 'mats'),
      matsDiff,
      size: sizeDelta,
      sizeDiffBytes,
      grade: `${beforeAudit.grade}→${afterAudit.grade}`,
      gradeDiff,
      color0: c0Diff !== null && (c0Diff !== 0 || statsAfter.qaReport!.color0Warnings.length > 0) ? `${c0Diff > 0 ? '+' : ''}${c0Diff} C0` : null,
      c0Diff,
      rig: rigDiff !== null && (rigDiff !== 0 || rigAfter! > 0) ? `${rigDiff > 0 ? '+' : ''}${rigDiff} rig` : null,
      rigDiff,
    };
  }, [statsBefore, statsAfter, beforeItem.sizeBytes, afterItem.sizeBytes]);

  const pct = Math.round(splitRatio * 100);

  return (
    <div data-testid="asset-compare-view" className="flex flex-col bg-[#07090E]">
      {/* Compare Selector Header */}
      <div className="flex flex-wrap items-center justify-between gap-1.5 px-2.5 py-1.5 border-b border-white/[0.07] bg-[#0B0E16]">
        <div className="flex items-center gap-1.5 min-w-0">
          <span className="font-mono text-[9.5px] uppercase text-zinc-500 shrink-0">vs</span>
          <select
            value={beforeItem.key}
            onChange={(e) => onChangeBeforeKey(e.target.value)}
            aria-label="Select comparison asset"
            className="h-6 max-w-[180px] rounded-md border border-white/12 bg-[#0D111A] px-1.5 font-mono text-[10.5px] text-zinc-200 focus:outline-none focus:border-[var(--ui-accent)]"
          >
            {candidates
              .filter((c) => c.key !== afterItem.key)
              .map((c) => (
                <option key={c.key} value={c.key}>
                  #{String(c.index).padStart(2, '0')} {c.filename}
                </option>
              ))}
          </select>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          {afterItem.kind === 'image' && (
            <button
              type="button"
              onClick={() => setDiffBlend((d) => !d)}
              aria-pressed={diffBlend}
              title="Toggle pixel difference blend mode"
              className={`h-6 px-2 rounded-md border font-mono text-[10px] inline-flex items-center gap-1 cursor-pointer transition-colors ${
                diffBlend
                  ? 'border-amber-400/50 bg-amber-500/20 text-amber-100'
                  : 'border-white/10 bg-white/[0.03] text-zinc-400 hover:text-white'
              }`}
            >
              <Blend className="w-3 h-3" />
              <span>Diff</span>
            </button>
          )}
          {afterItem.kind === '3d' && (
            <button
              type="button"
              data-testid="asset-compare-sync-cam"
              onClick={() => setSyncCam((s) => !s)}
              aria-pressed={syncCam}
              title="Synchronize orbit cameras across Before and After 3D viewports"
              className={`h-6 px-2 rounded-md border font-mono text-[10px] inline-flex items-center gap-1 cursor-pointer transition-colors ${
                syncCam
                  ? 'border-cyan-400/50 bg-cyan-500/20 text-cyan-100'
                  : 'border-white/10 bg-white/[0.03] text-zinc-400 hover:text-white'
              }`}
            >
              <Link2 className="w-3 h-3" />
              <span>Sync Cam</span>
            </button>
          )}
          <button
            type="button"
            onClick={onSwap}
            title="Swap Before and After"
            className="h-6 px-2 rounded-md border border-white/10 bg-white/[0.03] hover:bg-white/[0.08] font-mono text-[10px] text-zinc-300 hover:text-white inline-flex items-center gap-1 cursor-pointer transition-colors"
          >
            <ArrowLeftRight className="w-3 h-3" />
            <span>Swap</span>
          </button>
        </div>
      </div>

      {/* Image Split-Wipe / Pixel-Diff Viewport */}
      {afterItem.kind === 'image' && (
        <>
          <div
            ref={stageRef}
            style={checkerboardStyle}
            onPointerDown={(e) => {
              if (diffBlend) return;
              draggingRef.current = true;
              (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
              updateFromClientX(e.clientX);
            }}
            onPointerMove={(e) => {
              if (!draggingRef.current || diffBlend) return;
              updateFromClientX(e.clientX);
            }}
            onPointerUp={() => {
              draggingRef.current = false;
            }}
            className={`relative h-[300px] w-full overflow-hidden select-none bg-[#07090E] ${
              diffBlend ? '' : 'cursor-ew-resize'
            }`}
          >
            {/* Base layer: Before */}
            <img
              src={beforeSrc}
              alt={`Before: ${beforeItem.filename}`}
              draggable={false}
              style={pixelated ? { imageRendering: 'pixelated' } : undefined}
              className="absolute inset-0 w-full h-full object-contain pointer-events-none"
            />

            {/* Top layer: After (clipped or pixel-difference blended) */}
            <img
              src={afterSrc}
              alt={`After: ${afterItem.filename}`}
              draggable={false}
              style={{
                ...(pixelated ? { imageRendering: 'pixelated' } : {}),
                ...(diffBlend
                  ? { mixBlendMode: 'difference' }
                  : { clipPath: `inset(0 ${100 - pct}% 0 0)` }),
              }}
              className="absolute inset-0 w-full h-full object-contain pointer-events-none"
            />

            {/* Split Divider Line */}
            {!diffBlend && (
              <div
                style={{ left: `${pct}%` }}
                className="absolute inset-y-0 w-0.5 bg-[var(--ui-accent)] shadow-[0_0_12px_rgba(var(--ui-accent-rgb),0.8)] pointer-events-none"
              >
                <div className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-6 h-6 rounded-full border border-white/40 bg-[#0A0D13]/90 text-white flex items-center justify-center shadow-lg">
                  <ArrowLeftRight className="w-3 h-3" />
                </div>
              </div>
            )}

            {/* Corner Labels */}
            <span className="absolute top-2 left-2 px-1.5 py-0.5 rounded bg-black/75 border border-white/12 font-mono text-[9.5px] text-emerald-200 pointer-events-none max-w-[44%] truncate">
              AFTER · {afterItem.filename}
            </span>
            <span className="absolute top-2 right-2 px-1.5 py-0.5 rounded bg-black/75 border border-white/12 font-mono text-[9.5px] text-zinc-300 pointer-events-none max-w-[44%] truncate">
              BEFORE · {beforeItem.filename}
            </span>
          </div>

          {!diffBlend && (
            <div className="px-3 py-1.5 border-t border-white/[0.06] bg-black/30 flex items-center gap-2">
              <span className="font-mono text-[9.5px] text-zinc-500 tabular-nums w-8">
                {pct}%
              </span>
              <input
                type="range"
                min={2}
                max={98}
                value={pct}
                onChange={(e) => setSplitRatio(clampSplitRatio(Number(e.target.value) / 100))}
                aria-label="Split wipe position"
                className="flex-1 accent-[var(--ui-accent)] cursor-pointer h-1.5"
              />
            </div>
          )}
        </>
      )}

      {/* Side-by-Side 3D Model Compare */}
      {afterItem.kind === '3d' && (
        <div className="flex flex-col">
          {modelDeltas && (
            <div
              data-testid="asset-compare-deltas"
              className="px-3 py-1 border-b border-white/[0.06] bg-black/35 flex flex-wrap items-center justify-between gap-2 font-mono text-[10px]"
            >
              <span className="text-zinc-400">Delta (After vs Before)</span>
              <div className="flex flex-wrap items-center gap-1.5 tabular-nums">
                <span
                  className={`px-1.5 py-0.5 rounded border text-[9.5px] ${
                    modelDeltas.trisDiff < 0
                      ? 'border-emerald-400/35 bg-emerald-500/15 text-emerald-200'
                      : modelDeltas.trisDiff > 0
                        ? 'border-rose-400/35 bg-rose-500/15 text-rose-200'
                        : 'border-white/10 bg-white/[0.04] text-zinc-300'
                  }`}
                >
                  {modelDeltas.tris}
                </span>
                <span
                  className={`px-1.5 py-0.5 rounded border text-[9.5px] ${
                    modelDeltas.meshesDiff < 0
                      ? 'border-emerald-400/35 bg-emerald-500/15 text-emerald-200'
                      : modelDeltas.meshesDiff > 0
                        ? 'border-amber-400/35 bg-amber-500/15 text-amber-200'
                        : 'border-white/10 bg-white/[0.04] text-zinc-300'
                  }`}
                >
                  {modelDeltas.meshes}
                </span>
                <span className="px-1.5 py-0.5 rounded border border-white/10 bg-white/[0.04] text-[9.5px] text-zinc-300">
                  {modelDeltas.mats}
                </span>
                {modelDeltas.size && (
                  <span
                    className={`px-1.5 py-0.5 rounded border text-[9.5px] ${
                      (modelDeltas.sizeDiffBytes ?? 0) < 0
                        ? 'border-emerald-400/35 bg-emerald-500/15 text-emerald-200'
                        : (modelDeltas.sizeDiffBytes ?? 0) > 0
                          ? 'border-rose-400/35 bg-rose-500/15 text-rose-200'
                          : 'border-white/10 bg-white/[0.04] text-zinc-200'
                    }`}
                  >
                    {modelDeltas.size}
                  </span>
                )}
                <span
                  className={`px-1.5 py-0.5 rounded border text-[9.5px] ${
                    modelDeltas.gradeDiff > 0
                      ? 'border-emerald-400/40 bg-emerald-500/18 text-emerald-200'
                      : modelDeltas.gradeDiff < 0
                        ? 'border-rose-400/40 bg-rose-500/18 text-rose-200'
                        : 'border-cyan-400/30 bg-cyan-500/12 text-cyan-200'
                  }`}
                >
                  QA {modelDeltas.grade}
                </span>
                {modelDeltas.color0 && (
                  <span
                    className={`px-1.5 py-0.5 rounded border text-[9.5px] ${
                      (modelDeltas.c0Diff ?? 0) < 0
                        ? 'border-emerald-400/35 bg-emerald-500/15 text-emerald-200'
                        : 'border-rose-400/40 bg-rose-500/18 text-rose-200'
                    }`}
                  >
                    {modelDeltas.color0}
                  </span>
                )}
                {modelDeltas.rig && (
                  <span
                    className={`px-1.5 py-0.5 rounded border text-[9.5px] ${
                      (modelDeltas.rigDiff ?? 0) < 0
                        ? 'border-emerald-400/35 bg-emerald-500/15 text-emerald-200'
                        : 'border-amber-400/40 bg-amber-500/18 text-amber-200'
                    }`}
                  >
                    {modelDeltas.rig}
                  </span>
                )}
              </div>
            </div>
          )}
          <div className="grid grid-cols-1 xl:grid-cols-2 divide-y xl:divide-y-0 xl:divide-x divide-white/[0.08]">
            <div className="min-w-0">
              <div className="px-2.5 py-1 bg-black/40 border-b border-white/[0.06] font-mono text-[10px] text-zinc-400 truncate">
                BEFORE · {beforeItem.filename}
              </div>
              <GameModelViewer
                src={beforeSrc}
                rawSource={beforeItem.rawSource}
                isLocalFile={beforeItem.isLocalFile}
                filename={beforeItem.filename}
                extension={beforeItem.extension}
                reloadNonce={reloadNonce}
                compact
                onStatsReady={setStatsBefore}
                syncedCamera={syncCam ? syncToBefore : null}
                onCameraChange={(pos, target) => {
                  if (!syncCam) return;
                  camNonceRef.current += 1;
                  setSyncToAfter({ pos, target, nonce: camNonceRef.current });
                }}
              />
            </div>
            <div className="min-w-0">
              <div className="px-2.5 py-1 bg-black/40 border-b border-white/[0.06] font-mono text-[10px] text-emerald-200 truncate">
                AFTER · {afterItem.filename}
              </div>
              <GameModelViewer
                src={afterSrc}
                rawSource={afterItem.rawSource}
                isLocalFile={afterItem.isLocalFile}
                filename={afterItem.filename}
                extension={afterItem.extension}
                reloadNonce={reloadNonce}
                compact
                onStatsReady={setStatsAfter}
                onSendSnapshotToChat={onSendSnapshotToChat}
                syncedCamera={syncCam ? syncToAfter : null}
                onCameraChange={(pos, target) => {
                  if (!syncCam) return;
                  camNonceRef.current += 1;
                  setSyncToBefore({ pos, target, nonce: camNonceRef.current });
                }}
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
