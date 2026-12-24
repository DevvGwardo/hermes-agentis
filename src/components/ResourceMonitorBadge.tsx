import { memo, useState, useSyncExternalStore } from 'react';
import { Activity, Cpu, Pause, Square, X } from 'lucide-react';
import {
  formatBytesCompact,
  formatOsBadgeText,
  formatUiTabBadgeText,
  resourceMonitorStore,
  type OsProcessRollup,
  type ResourceSeverity,
  type UiTabId,
  type UiTabMetrics,
} from '../utils/resourceMonitor';

function severityPillClass(severity: ResourceSeverity): string {
  switch (severity) {
    case 'runaway':
      return 'border-rose-400/45 bg-rose-500/15 text-rose-200';
    case 'high':
      return 'border-amber-400/45 bg-amber-500/15 text-amber-200';
    case 'normal':
      return 'border-emerald-400/25 bg-emerald-500/10 text-emerald-200/90';
    default:
      return 'border-white/[0.08] bg-white/[0.03] text-zinc-400';
  }
}

function severityDotClass(severity: ResourceSeverity): string {
  switch (severity) {
    case 'runaway':
      return 'bg-rose-400';
    case 'high':
      return 'bg-amber-400';
    case 'normal':
      return 'bg-emerald-400';
    default:
      return 'bg-zinc-500';
  }
}

function MiniSparkline({
  values,
  stroke = '#38bdf8',
  maxHint = 32,
}: {
  values: number[];
  stroke?: string;
  maxHint?: number;
}) {
  if (values.length < 2) {
    return (
      <div className="h-6 flex items-center text-[9.5px] font-mono text-zinc-500">
        Collecting samples…
      </div>
    );
  }
  const w = 160;
  const h = 24;
  const maxVal = Math.max(maxHint, ...values, 1);
  const pts = values
    .map((v, idx) => {
      const x = (idx / Math.max(1, values.length - 1)) * w;
      const y = h - Math.min(1, Math.max(0, v / maxVal)) * (h - 4) - 2;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');
  return (
    <svg
      width={w}
      height={h}
      viewBox={`0 0 ${w} ${h}`}
      aria-hidden="true"
      className="w-full h-6 overflow-visible"
    >
      <polyline
        fill="none"
        stroke={stroke}
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
        points={pts}
      />
    </svg>
  );
}

/**
 * Compact per-tab pill badge (for `chat`, `stage`, `live`, `shader`, `files`).
 * Reads directly from `resourceMonitorStore` via `useSyncExternalStore` so
 * updates never re-render parent chat or 3D stage trees.
 */
export const UiTabResourcePill = memo(function UiTabResourcePill({
  tabId,
  onUnloadOrPause,
  actionLabel = 'Unload',
}: {
  tabId: UiTabId;
  onUnloadOrPause?: () => void;
  actionLabel?: string;
}) {
  const [open, setOpen] = useState(false);
  const tab: UiTabMetrics = useSyncExternalStore(
    resourceMonitorStore.subscribe,
    () => resourceMonitorStore.getSnapshot().uiTabs[tabId]
  );

  const badgeText = formatUiTabBadgeText(tab);
  const pillClass = severityPillClass(tab.severity);
  const strokeColor =
    tab.severity === 'runaway'
      ? '#fb7185'
      : tab.severity === 'high'
        ? '#fbbf24'
        : '#34d399';

  return (
    <div className="relative inline-flex items-center">
      <button
        type="button"
        data-testid={`resource-pill-tab-${tabId}`}
        onClick={(e) => {
          e.stopPropagation();
          setOpen((v) => !v);
        }}
        title={`${tab.label} in-process metrics (click for breakdown)`}
        className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full border font-mono text-[9px] tabular-nums leading-none cursor-pointer transition-colors hover:brightness-110 ${pillClass}`}
      >
        <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${severityDotClass(tab.severity)}`} />
        <span className="whitespace-nowrap">{badgeText}</span>
      </button>

      {open && (
        <div
          role="dialog"
          aria-label={`${tab.label} resource breakdown`}
          data-testid={`resource-popover-tab-${tabId}`}
          onClick={(e) => e.stopPropagation()}
          className="absolute right-0 top-full mt-1.5 z-50 w-56 rounded-xl border border-white/15 bg-[#0B0F18]/98 backdrop-blur-md shadow-2xl p-2.5 text-left space-y-2"
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 min-w-0">
              <Activity className="w-3 h-3 text-cyan-300 shrink-0" />
              <span className="font-mono text-[10.5px] font-semibold text-white truncate">
                {tab.label} · UI Tab
              </span>
            </div>
            <button
              type="button"
              onClick={() => setOpen(false)}
              aria-label="Close resource popover"
              className="text-zinc-400 hover:text-white p-0.5 rounded cursor-pointer"
            >
              <X className="w-3 h-3" />
            </button>
          </div>

          <MiniSparkline values={tab.history} stroke={strokeColor} maxHint={16.7} />

          <div className="grid grid-cols-2 gap-x-2 gap-y-1 font-mono text-[9.5px] tabular-nums">
            <span className="text-zinc-500">Frame work</span>
            <span className="text-right text-zinc-200">{tab.avgFrameMs.toFixed(1)} ms</span>
            <span className="text-zinc-500">GPU VRAM est</span>
            <span className="text-right text-zinc-200">
              {tab.estimatedVramBytes > 0 ? formatBytesCompact(tab.estimatedVramBytes) : '—'}
            </span>
            <span className="text-zinc-500">Draw calls</span>
            <span className="text-right text-zinc-200">{tab.gpuDrawCalls}</span>
            <span className="text-zinc-500">Geos / Tex</span>
            <span className="text-right text-zinc-200">
              {tab.gpuGeometries} / {tab.gpuTextures}
            </span>
            <span className="text-zinc-500">Active rAF</span>
            <span className="text-right text-zinc-200">{tab.activeRafCount}</span>
            <span className="text-zinc-500">SSE / Timers</span>
            <span className="text-right text-zinc-200">
              {tab.openSseCount} / {tab.activeTimerCount}
            </span>
          </div>

          {onUnloadOrPause && (
            <button
              type="button"
              onClick={() => {
                onUnloadOrPause();
                setOpen(false);
              }}
              className="w-full h-6 rounded-md border border-white/12 bg-white/[0.05] hover:bg-white/[0.1] font-mono text-[10px] text-zinc-200 inline-flex items-center justify-center gap-1 cursor-pointer transition-colors"
            >
              <Pause className="w-2.5 h-2.5" />
              <span>{actionLabel}</span>
            </button>
          )}
        </div>
      )}
    </div>
  );
});

/**
 * Compact sidebar resource summary strip showing real OS server/task processes
 * plus active in-process UI tab metrics in a single quiet bar with click-to-expand
 * breakdown popover. Isolated via `useSyncExternalStore`.
 */
export const SidebarResourceMonitorStrip = memo(function SidebarResourceMonitorStrip({
  onCancelTask,
}: {
  onCancelTask?: (taskId: string) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const snap = useSyncExternalStore(
    resourceMonitorStore.subscribe,
    resourceMonitorStore.getSnapshot
  );

  const stageTab = snap.uiTabs.stage;
  const shaderTab = snap.uiTabs.shader;
  const server = snap.serverProcess;
  const activeOsTasks = snap.osTasks.filter((t) => t.alive);

  const worstSeverity: ResourceSeverity = (() => {
    const severities: ResourceSeverity[] = [
      stageTab.severity,
      shaderTab.severity,
      snap.uiTabs.chat.severity,
      ...(server ? [server.severity] : []),
      ...activeOsTasks.map((t) => t.severity),
    ];
    if (severities.includes('runaway')) return 'runaway';
    if (severities.includes('high')) return 'high';
    if (severities.includes('normal')) return 'normal';
    return 'idle';
  })();

  const handleKillPid = async (proc: OsProcessRollup) => {
    if (proc.taskId && onCancelTask) {
      onCancelTask(proc.taskId);
      return;
    }
    try {
      await fetch('/api/hermes/system-metrics/stop', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pid: proc.rootPid }),
      });
      void resourceMonitorStore.pollOsMetrics();
    } catch {
      // ignore
    }
  };

  const gpuActive = stageTab.estimatedVramBytes > 0 || stageTab.gpuDrawCalls > 0 || shaderTab.activeRafCount > 0;
  const compactSummary = server
    ? formatOsBadgeText(server)
    : gpuActive
      ? formatUiTabBadgeText(stageTab)
      : 'Idle';

  return (
    <div
      data-testid="sidebar-resource-monitor"
      className="mx-3 mb-2 rounded-xl border border-white/[0.08] bg-white/[0.02] overflow-hidden"
    >
      <button
        type="button"
        data-testid="sidebar-resource-toggle"
        onClick={() => setExpanded((e) => !e)}
        className="w-full flex items-center justify-between gap-2 px-2.5 py-1.5 text-left hover:bg-white/[0.03] transition-colors cursor-pointer"
      >
        <div className="flex items-center gap-1.5 min-w-0">
          <Cpu className="w-3 h-3 text-zinc-400 shrink-0" />
          <span className="font-mono text-[10px] text-zinc-300 truncate">Resources</span>
          {activeOsTasks.length > 0 && (
            <span className="font-mono text-[9px] text-zinc-500">
              ({activeOsTasks.length} proc)
            </span>
          )}
        </div>
        <span
          className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full border font-mono text-[9px] tabular-nums shrink-0 ${severityPillClass(
            worstSeverity
          )}`}
        >
          <span className={`w-1.5 h-1.5 rounded-full ${severityDotClass(worstSeverity)}`} />
          <span>{compactSummary}</span>
        </span>
      </button>

      {expanded && (
        <div
          data-testid="sidebar-resource-details"
          className="px-2.5 pb-2.5 pt-1 border-t border-white/[0.06] space-y-2"
        >
          {/* OS Processes section (real CPU % + RSS) */}
          {(server || activeOsTasks.length > 0) && (
            <div className="space-y-1">
              <div className="font-mono text-[9px] uppercase tracking-wider text-zinc-500">
                OS Processes
              </div>
              {server && (
                <div className="flex items-center justify-between gap-1.5 font-mono text-[9.5px] tabular-nums">
                  <span className="text-zinc-300 truncate" title={`PID ${server.rootPid}`}>
                    {server.label} <span className="text-zinc-500">#{server.rootPid}</span>
                  </span>
                  <span className={`px-1.5 py-0.5 rounded border text-[9px] ${severityPillClass(server.severity)}`}>
                    {formatOsBadgeText(server)}
                  </span>
                </div>
              )}
              {activeOsTasks.map((proc) => (
                <div
                  key={proc.rootPid}
                  className="flex items-center justify-between gap-1 font-mono text-[9.5px] tabular-nums"
                >
                  <span className="text-zinc-300 truncate" title={proc.command || `PID ${proc.rootPid}`}>
                    {proc.label}
                  </span>
                  <div className="flex items-center gap-1 shrink-0">
                    <span className={`px-1.5 py-0.5 rounded border text-[9px] ${severityPillClass(proc.severity)}`}>
                      {formatOsBadgeText(proc)}
                    </span>
                    <button
                      type="button"
                      onClick={() => void handleKillPid(proc)}
                      title={`Stop PID ${proc.rootPid}`}
                      aria-label={`Stop ${proc.label}`}
                      className="p-0.5 rounded border border-white/10 text-zinc-400 hover:text-rose-300 hover:border-rose-400/40 cursor-pointer"
                    >
                      <Square className="w-2.5 h-2.5 fill-current" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* In-process UI Tabs section (honest frame ms / GPU VRAM / rAF — no fake CPU %) */}
          <div className="space-y-1">
            <div className="font-mono text-[9px] uppercase tracking-wider text-zinc-500">
              UI Tabs (In-Process)
            </div>
            {(['chat', 'stage', 'shader', 'live', 'files'] as UiTabId[]).map((id) => {
              const t = snap.uiTabs[id];
              return (
                <div
                  key={id}
                  className="flex items-center justify-between gap-1.5 font-mono text-[9.5px] tabular-nums"
                >
                  <span className="text-zinc-400 truncate">{t.label}</span>
                  <span className={`px-1.5 py-0.5 rounded border text-[9px] ${severityPillClass(t.severity)}`}>
                    {formatUiTabBadgeText(t)}
                  </span>
                </div>
              );
            })}
          </div>

          {stageTab.history.length >= 2 && (
            <div className="pt-0.5">
              <div className="font-mono text-[9px] text-zinc-500 mb-0.5">
                3D Stage frame work (ms)
              </div>
              <MiniSparkline values={stageTab.history} stroke="#38bdf8" maxHint={16.7} />
            </div>
          )}
        </div>
      )}
    </div>
  );
});
