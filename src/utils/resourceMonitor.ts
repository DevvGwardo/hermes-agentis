/**
 * Lightweight Per-Task & Per-Tab Resource Monitor store and pure utilities.
 *
 * Honest measurement split:
 * - OS-backed tasks / child processes: real CPU % and RSS memory rolled up by
 *   process tree (sampled at low cadence from desktop/server, paused when hidden).
 * - In-process UI tabs (`chat`, `stage`, `live`, `shader`, `files`): real main-thread
 *   work ms, WebGL GPU footprint (`renderer.info`), estimated texture VRAM, active
 *   rAF loops, and open SSE/timer counts. Never fabricates OS CPU % for UI tabs.
 */

export type UiTabId = 'chat' | 'stage' | 'live' | 'shader' | 'files';

export type ResourceSeverity = 'idle' | 'normal' | 'high' | 'runaway';

export interface RawOsProcessSample {
  pid: number;
  ppid: number;
  cpuPercent: number;
  rssBytes: number;
  command: string;
}

export interface OsProcessRollup {
  rootPid: number;
  label: string;
  taskId?: string;
  cpuPercent: number;
  rssBytes: number;
  processCount: number;
  pids: number[];
  command: string;
  alive: boolean;
  severity: ResourceSeverity;
  history: number[];
}

export interface UiTabMetrics {
  tabId: UiTabId;
  label: string;
  avgFrameMs: number;
  longTaskCount: number;
  gpuDrawCalls: number;
  gpuTriangles: number;
  gpuGeometries: number;
  gpuTextures: number;
  estimatedVramBytes: number;
  activeRafCount: number;
  openSseCount: number;
  activeTimerCount: number;
  updatedAtMs: number;
  severity: ResourceSeverity;
  history: number[];
}

export interface ResourceMonitorSnapshot {
  osTasks: OsProcessRollup[];
  serverProcess: OsProcessRollup | null;
  uiTabs: Record<UiTabId, UiTabMetrics>;
  samplingEnabled: boolean;
  lastSampleMs: number;
  sampleOverheadMs: number;
}

const MAX_HISTORY = 16;

export function formatBytesCompact(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0B';
  if (bytes >= 1024 * 1024 * 1024) {
    return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)}GB`;
  }
  if (bytes >= 1024 * 1024) {
    return `${Math.round(bytes / (1024 * 1024))}MB`;
  }
  if (bytes >= 1024) {
    return `${Math.round(bytes / 1024)}KB`;
  }
  return `${Math.round(bytes)}B`;
}

export function classifyOsSeverity(cpuPercent: number, rssBytes: number): ResourceSeverity {
  if (!Number.isFinite(cpuPercent) || !Number.isFinite(rssBytes)) return 'idle';
  if (cpuPercent >= 85 || rssBytes >= 1536 * 1024 * 1024) return 'runaway';
  if (cpuPercent >= 35 || rssBytes >= 512 * 1024 * 1024) return 'high';
  if (cpuPercent < 0.5 && rssBytes < 16 * 1024 * 1024) return 'idle';
  return 'normal';
}

export function classifyUiTabSeverity(tab: {
  avgFrameMs: number;
  estimatedVramBytes: number;
  activeRafCount: number;
  gpuDrawCalls: number;
  openSseCount: number;
  activeTimerCount: number;
}): ResourceSeverity {
  const isIdle =
    tab.activeRafCount === 0 &&
    tab.avgFrameMs < 0.5 &&
    tab.gpuDrawCalls === 0 &&
    tab.estimatedVramBytes === 0;
  if (isIdle && tab.openSseCount === 0 && tab.activeTimerCount === 0) {
    return 'idle';
  }
  if (tab.avgFrameMs >= 24 || tab.estimatedVramBytes >= 512 * 1024 * 1024 || tab.gpuDrawCalls >= 250) {
    return 'runaway';
  }
  if (tab.avgFrameMs >= 10 || tab.estimatedVramBytes >= 192 * 1024 * 1024 || tab.gpuDrawCalls >= 80) {
    return 'high';
  }
  if (tab.activeRafCount === 0 && tab.avgFrameMs < 0.5) {
    return 'idle';
  }
  return 'normal';
}

export function formatOsBadgeText(proc: Pick<OsProcessRollup, 'cpuPercent' | 'rssBytes' | 'alive'>): string {
  if (!proc.alive) return 'Exited';
  const cpu = Math.max(0, Math.round(proc.cpuPercent));
  const mem = formatBytesCompact(proc.rssBytes);
  if (cpu === 0 && proc.rssBytes <= 0) return 'Idle';
  return `${cpu}% · ${mem}`;
}

export function formatUiTabBadgeText(
  tab: Pick<
    UiTabMetrics,
    'avgFrameMs' | 'estimatedVramBytes' | 'activeRafCount' | 'gpuDrawCalls' | 'openSseCount'
  >
): string {
  const hasGpu = tab.estimatedVramBytes > 0 || tab.gpuDrawCalls > 0;
  if (tab.activeRafCount === 0 && tab.avgFrameMs < 0.5 && !hasGpu) {
    return tab.openSseCount > 0 ? `Idle · ${tab.openSseCount} SSE` : 'Idle';
  }
  const msPart = tab.avgFrameMs >= 0.1 ? `${tab.avgFrameMs.toFixed(1)}ms` : 'Idle';
  if (hasGpu) {
    const vram = tab.estimatedVramBytes > 0 ? formatBytesCompact(tab.estimatedVramBytes) : `${tab.gpuDrawCalls} dc`;
    return `${msPart} · ${vram} GPU`;
  }
  return msPart;
}

/**
 * Estimates RGBA8 + mipmap (~1.33x) texture VRAM in bytes from texture dimensions.
 */
export function estimateTextureVramBytes(
  textures: ReadonlyArray<{ width: number; height: number; mipmaps?: boolean }>
): number {
  let total = 0;
  for (const t of textures) {
    if (!Number.isFinite(t.width) || !Number.isFinite(t.height) || t.width <= 0 || t.height <= 0) {
      continue;
    }
    const base = t.width * t.height * 4;
    total += t.mipmaps === false ? base : Math.round(base * 1.333);
  }
  return total;
}

/**
 * Pure process-tree rollup: aggregates CPU % and RSS across each root PID and
 * all transitive descendants. Handles cycles, duplicate PIDs, and missing/exited
 * roots gracefully without double-counting.
 */
export function rollupProcessTree(
  samples: ReadonlyArray<RawOsProcessSample>,
  roots: ReadonlyArray<{ pid: number; label: string; taskId?: string }>,
  prevHistoryByPid?: ReadonlyMap<number, number[]>
): OsProcessRollup[] {
  const byPid = new Map<number, RawOsProcessSample>();
  const childrenByPpid = new Map<number, number[]>();

  for (const s of samples) {
    if (!Number.isInteger(s.pid) || s.pid <= 0) continue;
    byPid.set(s.pid, s);
    if (Number.isInteger(s.ppid) && s.ppid > 0 && s.ppid !== s.pid) {
      let list = childrenByPpid.get(s.ppid);
      if (!list) {
        list = [];
        childrenByPpid.set(s.ppid, list);
      }
      list.push(s.pid);
    }
  }

  const results: OsProcessRollup[] = [];
  for (const root of roots) {
    const rootSample = byPid.get(root.pid);
    const prevHist = prevHistoryByPid?.get(root.pid) ?? [];
    if (!rootSample) {
      results.push({
        rootPid: root.pid,
        label: root.label,
        taskId: root.taskId,
        cpuPercent: 0,
        rssBytes: 0,
        processCount: 0,
        pids: [],
        command: '',
        alive: false,
        severity: 'idle',
        history: prevHist.slice(-MAX_HISTORY),
      });
      continue;
    }

    const visited = new Set<number>();
    const stack: number[] = [root.pid];
    let totalCpu = 0;
    let totalRss = 0;
    const pids: number[] = [];

    while (stack.length > 0) {
      const cur = stack.pop()!;
      if (visited.has(cur)) continue;
      visited.add(cur);
      const proc = byPid.get(cur);
      if (!proc) continue;
      totalCpu += Math.max(0, Number.isFinite(proc.cpuPercent) ? proc.cpuPercent : 0);
      totalRss += Math.max(0, Number.isFinite(proc.rssBytes) ? proc.rssBytes : 0);
      pids.push(cur);
      const kids = childrenByPpid.get(cur);
      if (kids) {
        for (const k of kids) {
          if (!visited.has(k)) stack.push(k);
        }
      }
    }

    const roundedCpu = Math.round(totalCpu * 10) / 10;
    const nextHistory = [...prevHist, roundedCpu].slice(-MAX_HISTORY);
    results.push({
      rootPid: root.pid,
      label: root.label,
      taskId: root.taskId,
      cpuPercent: roundedCpu,
      rssBytes: totalRss,
      processCount: pids.length,
      pids,
      command: rootSample.command,
      alive: true,
      severity: classifyOsSeverity(roundedCpu, totalRss),
      history: nextHistory,
    });
  }

  return results;
}

function createInitialTab(tabId: UiTabId, label: string): UiTabMetrics {
  return {
    tabId,
    label,
    avgFrameMs: 0,
    longTaskCount: 0,
    gpuDrawCalls: 0,
    gpuTriangles: 0,
    gpuGeometries: 0,
    gpuTextures: 0,
    estimatedVramBytes: 0,
    activeRafCount: 0,
    openSseCount: 0,
    activeTimerCount: 0,
    updatedAtMs: 0,
    severity: 'idle',
    history: [],
  };
}

class ResourceMonitorStore {
  private listeners = new Set<() => void>();
  private snapshot: ResourceMonitorSnapshot = {
    osTasks: [],
    serverProcess: null,
    uiTabs: {
      chat: createInitialTab('chat', 'Chat'),
      stage: createInitialTab('stage', '3D Stage'),
      live: createInitialTab('live', 'Live'),
      shader: createInitialTab('shader', 'Shader Lab'),
      files: createInitialTab('files', 'Files'),
    },
    samplingEnabled: true,
    lastSampleMs: 0,
    sampleOverheadMs: 0,
  };
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private activeSubscribers = 0;
  private inflightPoll = false;
  private visibilityListenerBound = false;
  private longTaskObserver: PerformanceObserver | null = null;
  private activeTabForLongTasks: UiTabId = 'chat';

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    this.activeSubscribers += 1;
    if (this.activeSubscribers === 1) {
      this.startBackgroundSampling();
    }
    return () => {
      this.listeners.delete(listener);
      this.activeSubscribers = Math.max(0, this.activeSubscribers - 1);
      if (this.activeSubscribers === 0) {
        this.stopBackgroundSampling();
      }
    };
  };

  getSnapshot = (): ResourceMonitorSnapshot => this.snapshot;

  setActiveTab = (tabId: UiTabId): void => {
    this.activeTabForLongTasks = tabId;
  };

  reportUiTab = (
    tabId: UiTabId,
    patch: Partial<Omit<UiTabMetrics, 'tabId' | 'label' | 'severity' | 'history' | 'updatedAtMs'>>
  ): void => {
    const prev = this.snapshot.uiTabs[tabId];
    if (!prev) return;
    const merged: UiTabMetrics = {
      ...prev,
      ...patch,
      updatedAtMs: Date.now(),
      severity: 'idle',
      history: prev.history,
    };
    merged.severity = classifyUiTabSeverity(merged);
    const sampleVal = Number(merged.avgFrameMs.toFixed(1));
    const nextHist =
      merged.activeRafCount > 0 || sampleVal > 0
        ? [...prev.history, sampleVal].slice(-MAX_HISTORY)
        : prev.history.length > 0 && prev.history[prev.history.length - 1] !== 0
          ? [...prev.history, 0].slice(-MAX_HISTORY)
          : prev.history;
    merged.history = nextHist;

    // Skip emit if nothing meaningful changed
    if (
      prev.avgFrameMs === merged.avgFrameMs &&
      prev.gpuDrawCalls === merged.gpuDrawCalls &&
      prev.gpuTriangles === merged.gpuTriangles &&
      prev.gpuGeometries === merged.gpuGeometries &&
      prev.gpuTextures === merged.gpuTextures &&
      prev.estimatedVramBytes === merged.estimatedVramBytes &&
      prev.activeRafCount === merged.activeRafCount &&
      prev.openSseCount === merged.openSseCount &&
      prev.activeTimerCount === merged.activeTimerCount &&
      prev.longTaskCount === merged.longTaskCount &&
      prev.severity === merged.severity
    ) {
      return;
    }

    this.snapshot = {
      ...this.snapshot,
      uiTabs: {
        ...this.snapshot.uiTabs,
        [tabId]: merged,
      },
    };
    this.emit();
  };

  private emit(): void {
    for (const listener of this.listeners) {
      listener();
    }
  }

  private handleVisibilityChange = (): void => {
    if (typeof document === 'undefined') return;
    if (document.hidden) {
      if (this.pollTimer) {
        clearInterval(this.pollTimer);
        this.pollTimer = null;
      }
    } else if (this.activeSubscribers > 0 && !this.pollTimer) {
      void this.pollOsMetrics();
      this.pollTimer = setInterval(() => {
        void this.pollOsMetrics();
      }, 2500);
    }
  };

  private startBackgroundSampling(): void {
    if (typeof window === 'undefined') return;

    // Observe Long Tasks (>50ms main-thread blocks) where supported
    if (!this.longTaskObserver && typeof PerformanceObserver !== 'undefined') {
      try {
        const supported = (PerformanceObserver as unknown as { supportedEntryTypes?: string[] })
          .supportedEntryTypes;
        if (Array.isArray(supported) && supported.includes('longtask')) {
          this.longTaskObserver = new PerformanceObserver((list) => {
            const entries = list.getEntries();
            if (entries.length === 0) return;
            const target = this.activeTabForLongTasks;
            const prev = this.snapshot.uiTabs[target];
            if (!prev) return;
            const maxDur = Math.max(...entries.map((e) => e.duration));
            this.reportUiTab(target, {
              longTaskCount: prev.longTaskCount + entries.length,
              avgFrameMs: Math.max(prev.avgFrameMs, Number(maxDur.toFixed(1))),
            });
          });
          this.longTaskObserver.observe({ type: 'longtask', buffered: false });
        }
      } catch {
        // Long Task API not supported in this runtime
      }
    }

    if (!this.visibilityListenerBound && typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', this.handleVisibilityChange);
      this.visibilityListenerBound = true;
    }

    if (typeof document !== 'undefined' && document.hidden) return;
    void this.pollOsMetrics();
    if (!this.pollTimer) {
      this.pollTimer = setInterval(() => {
        void this.pollOsMetrics();
      }, 2500);
    }
  }

  private stopBackgroundSampling(): void {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    if (this.visibilityListenerBound && typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this.handleVisibilityChange);
      this.visibilityListenerBound = false;
    }
    if (this.longTaskObserver) {
      try {
        this.longTaskObserver.disconnect();
      } catch {
        // ignore
      }
      this.longTaskObserver = null;
    }
  }

  async pollOsMetrics(): Promise<void> {
    if (this.inflightPoll || typeof fetch === 'undefined') return;
    if (typeof document !== 'undefined' && document.hidden) return;
    this.inflightPoll = true;
    const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
    try {
      const resp = await fetch('/api/hermes/system-metrics', {
        headers: { Accept: 'application/json' },
      });
      if (!resp.ok) return;
      const data = (await resp.json().catch(() => null)) as {
        ok?: boolean;
        server?: { pid: number; cpuPercent: number; rssBytes: number; command: string; childCount?: number };
        processes?: RawOsProcessSample[];
        tasks?: Array<{ pid: number; label: string; taskId?: string }>;
      } | null;
      if (!data?.ok) return;

      const prevHist = new Map<number, number[]>();
      for (const t of this.snapshot.osTasks) {
        prevHist.set(t.rootPid, t.history);
      }
      if (this.snapshot.serverProcess) {
        prevHist.set(this.snapshot.serverProcess.rootPid, this.snapshot.serverProcess.history);
      }

      const rolled =
        Array.isArray(data.processes) && Array.isArray(data.tasks) && data.tasks.length > 0
          ? rollupProcessTree(data.processes, data.tasks, prevHist)
          : [];

      let serverProc: OsProcessRollup | null = null;
      if (data.server && Number.isInteger(data.server.pid)) {
        const prevServerHist = prevHist.get(data.server.pid) ?? [];
        const cpu = Math.round(Math.max(0, data.server.cpuPercent) * 10) / 10;
        const rss = Math.max(0, data.server.rssBytes);
        serverProc = {
          rootPid: data.server.pid,
          label: 'Hermes Server',
          cpuPercent: cpu,
          rssBytes: rss,
          processCount: Math.max(1, data.server.childCount ?? 1),
          pids: [data.server.pid],
          command: data.server.command || 'node server.ts',
          alive: true,
          severity: classifyOsSeverity(cpu, rss),
          history: [...prevServerHist, cpu].slice(-MAX_HISTORY),
        };
      }

      const nowMs = Date.now();
      const nextUiTabs = { ...this.snapshot.uiTabs };
      for (const tabKey of Object.keys(nextUiTabs) as UiTabId[]) {
        const tab = nextUiTabs[tabKey];
        if (tab.activeRafCount === 0 && tab.avgFrameMs > 0 && nowMs - tab.updatedAtMs > 4000) {
          const decayed: UiTabMetrics = {
            ...tab,
            avgFrameMs: 0,
            history: tab.history.length > 0 && tab.history[tab.history.length - 1] !== 0
              ? [...tab.history, 0].slice(-MAX_HISTORY)
              : tab.history,
          };
          decayed.severity = classifyUiTabSeverity(decayed);
          nextUiTabs[tabKey] = decayed;
        }
      }

      const elapsed = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0;
      this.snapshot = {
        ...this.snapshot,
        osTasks: rolled,
        serverProcess: serverProc,
        uiTabs: nextUiTabs,
        lastSampleMs: nowMs,
        sampleOverheadMs: Number(elapsed.toFixed(1)),
      };
      this.emit();
    } catch {
      // Server offline or web-only preview without backend
    } finally {
      this.inflightPoll = false;
    }
  }
}

export const resourceMonitorStore = new ResourceMonitorStore();
