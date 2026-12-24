import { memo } from 'react';
import { ArrowUpRight, Box, ShieldCheck } from 'lucide-react';
import { formatFileSize, type ChatAssetItem } from '../utils/threadAssets';

export interface GlbAssetCardProps {
  asset: ChatAssetItem;
  sizeBytes?: number;
  onInspect: (asset: ChatAssetItem) => void;
}

/**
 * Compact inline card for `.glb` / `.gltf` asset references in chat threads.
 * Opens the right-side Game Dev Stage directly on the selected asset via `onInspect`.
 */
export const GlbAssetCard = memo(function GlbAssetCard({ asset, sizeBytes, onInspect }: GlbAssetCardProps) {
  const extLabel = asset.extension.replace('.', '').toUpperCase() || 'GLB';
  const formattedSize = formatFileSize(sizeBytes);

  return (
    <div
      data-testid="glb-asset-card"
      className="group/glb flex items-center gap-3 rounded-xl border border-cyan-400/25 bg-[#0A1019]/95 hover:border-cyan-400/55 px-3 py-2 max-w-full transition-colors"
    >
      <div className="w-9 h-9 rounded-lg border border-cyan-400/35 bg-cyan-500/15 text-cyan-200 flex items-center justify-center shrink-0">
        <Box className="w-4 h-4" />
      </div>

      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5 flex-wrap">
          <span className="font-mono text-xs font-medium text-white truncate max-w-[220px]">
            {asset.filename}
          </span>
          <span className="px-1.5 py-0.5 rounded border border-cyan-400/35 bg-cyan-500/15 font-mono text-[9px] text-cyan-200 shrink-0">
            3D {extLabel}
          </span>
          {formattedSize && (
            <span className="px-1.5 py-0.5 rounded border border-white/10 bg-white/[0.04] font-mono text-[9px] text-zinc-300 tabular-nums shrink-0">
              {formattedSize}
            </span>
          )}
        </div>
        <div className="font-mono text-[10px] text-zinc-400 truncate max-w-[280px]">
          {asset.rawSource}
        </div>
      </div>

      <button
        type="button"
        data-testid="glb-asset-card-inspect"
        onClick={() => onInspect(asset)}
        className="h-7 px-2.5 rounded-lg border border-cyan-400/40 bg-cyan-500/15 hover:bg-cyan-500/28 font-mono text-[10.5px] text-cyan-100 hover:text-white inline-flex items-center gap-1 shrink-0 cursor-pointer transition-colors"
      >
        <ShieldCheck className="w-3 h-3 text-cyan-300" />
        <span>Inspect in Stage</span>
        <ArrowUpRight className="w-3 h-3" />
      </button>
    </div>
  );
});
