import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyOsSeverity,
  classifyUiTabSeverity,
  estimateTextureVramBytes,
  formatBytesCompact,
  formatOsBadgeText,
  formatUiTabBadgeText,
  resourceMonitorStore,
  rollupProcessTree,
} from './resourceMonitor';

test('rollupProcessTree aggregates multi-level descendants without double counting', () => {
  const samples = [
    { pid: 100, ppid: 1, cpuPercent: 5.5, rssBytes: 60 * 1024 * 1024, command: 'node' },
    { pid: 101, ppid: 100, cpuPercent: 18.2, rssBytes: 140 * 1024 * 1024, command: 'blender' },
    { pid: 102, ppid: 101, cpuPercent: 2.3, rssBytes: 24 * 1024 * 1024, command: 'python3' },
    { pid: 500, ppid: 1, cpuPercent: 99.0, rssBytes: 500 * 1024 * 1024, command: 'unrelated' },
  ];

  const [rollup] = rollupProcessTree(samples, [{ pid: 100, label: 'Bake GLB', taskId: 'task-1' }]);
  assert.equal(rollup.alive, true);
  assert.equal(rollup.processCount, 3);
  assert.equal(rollup.cpuPercent, 26);
  assert.equal(rollup.rssBytes, 224 * 1024 * 1024);
  assert.equal(rollup.severity, 'normal');
  assert.equal(formatOsBadgeText(rollup), '26% · 224MB');
});

test('rollupProcessTree handles missing/exited PIDs and parent-child cycles safely', () => {
  const samples = [
    { pid: 200, ppid: 201, cpuPercent: 1.5, rssBytes: 20 * 1024 * 1024, command: 'cyc-a' },
    { pid: 201, ppid: 200, cpuPercent: 2.5, rssBytes: 30 * 1024 * 1024, command: 'cyc-b' },
  ];

  const results = rollupProcessTree(samples, [
    { pid: 9999, label: 'Exited Worker', taskId: 'task-gone' },
    { pid: 200, label: 'Cyclic Tree' },
  ]);

  assert.equal(results[0].alive, false);
  assert.equal(results[0].processCount, 0);
  assert.equal(formatOsBadgeText(results[0]), 'Exited');

  assert.equal(results[1].alive, true);
  assert.equal(results[1].processCount, 2);
  assert.equal(results[1].cpuPercent, 4);
  assert.equal(results[1].rssBytes, 50 * 1024 * 1024);
});

test('formatBytesCompact and severity classifiers cover idle, normal, high, runaway', () => {
  assert.equal(formatBytesCompact(0), '0B');
  assert.equal(formatBytesCompact(2048), '2KB');
  assert.equal(formatBytesCompact(184 * 1024 * 1024), '184MB');
  assert.equal(formatBytesCompact(2.5 * 1024 * 1024 * 1024), '2.5GB');

  assert.equal(classifyOsSeverity(0.1, 4 * 1024 * 1024), 'idle');
  assert.equal(classifyOsSeverity(12, 184 * 1024 * 1024), 'normal');
  assert.equal(classifyOsSeverity(45, 200 * 1024 * 1024), 'high');
  assert.equal(classifyOsSeverity(92, 200 * 1024 * 1024), 'runaway');

  assert.equal(
    classifyUiTabSeverity({
      avgFrameMs: 0,
      estimatedVramBytes: 0,
      activeRafCount: 0,
      gpuDrawCalls: 0,
      openSseCount: 0,
      activeTimerCount: 0,
    }),
    'idle'
  );
  assert.equal(
    classifyUiTabSeverity({
      avgFrameMs: 3.2,
      estimatedVramBytes: 42 * 1024 * 1024,
      activeRafCount: 1,
      gpuDrawCalls: 18,
      openSseCount: 1,
      activeTimerCount: 0,
    }),
    'normal'
  );
  assert.equal(
    classifyUiTabSeverity({
      avgFrameMs: 28,
      estimatedVramBytes: 42 * 1024 * 1024,
      activeRafCount: 1,
      gpuDrawCalls: 18,
      openSseCount: 0,
      activeTimerCount: 0,
    }),
    'runaway'
  );
});

test('formatUiTabBadgeText reports honest frame ms + GPU VRAM without fake CPU %', () => {
  assert.equal(
    formatUiTabBadgeText({
      avgFrameMs: 0,
      estimatedVramBytes: 0,
      activeRafCount: 0,
      gpuDrawCalls: 0,
      openSseCount: 0,
    }),
    'Idle'
  );
  assert.equal(
    formatUiTabBadgeText({
      avgFrameMs: 0,
      estimatedVramBytes: 0,
      activeRafCount: 0,
      gpuDrawCalls: 0,
      openSseCount: 1,
    }),
    'Idle · 1 SSE'
  );
  const badge = formatUiTabBadgeText({
    avgFrameMs: 3.2,
    estimatedVramBytes: 42 * 1024 * 1024,
    activeRafCount: 1,
    gpuDrawCalls: 24,
    openSseCount: 1,
  });
  assert.equal(badge, '3.2ms · 42MB GPU');
  assert.ok(!badge.includes('%'), 'UI tab badge must never fabricate OS CPU percentages');
});

test('estimateTextureVramBytes accounts for RGBA8 + mipmaps cleanly', () => {
  const vram = estimateTextureVramBytes([
    { width: 1024, height: 1024, mipmaps: true },
    { width: 512, height: 512, mipmaps: false },
    { width: 0, height: 512 },
  ]);
  const expected = Math.round(1024 * 1024 * 4 * 1.333) + 512 * 512 * 4;
  assert.equal(vram, expected);
});

test('resourceMonitorStore attributes UI tab metrics and suppresses redundant emits', () => {
  let emits = 0;
  const unsub = resourceMonitorStore.subscribe(() => {
    emits += 1;
  });
  try {
    resourceMonitorStore.reportUiTab('stage', {
      avgFrameMs: 4.5,
      gpuDrawCalls: 14,
      gpuTriangles: 12000,
      gpuGeometries: 6,
      gpuTextures: 4,
      estimatedVramBytes: 24 * 1024 * 1024,
      activeRafCount: 1,
    });
    const emitsAfterFirst = emits;
    assert.ok(emitsAfterFirst >= 1);
    const snap = resourceMonitorStore.getSnapshot();
    assert.equal(snap.uiTabs.stage.gpuDrawCalls, 14);
    assert.equal(snap.uiTabs.stage.gpuTextures, 4);

    // Identical report should not emit again
    resourceMonitorStore.reportUiTab('stage', {
      avgFrameMs: 4.5,
      gpuDrawCalls: 14,
      gpuTriangles: 12000,
      gpuGeometries: 6,
      gpuTextures: 4,
      estimatedVramBytes: 24 * 1024 * 1024,
      activeRafCount: 1,
    });
    assert.equal(emits, emitsAfterFirst);

    // Reset back to idle
    resourceMonitorStore.reportUiTab('stage', {
      avgFrameMs: 0,
      gpuDrawCalls: 0,
      gpuTriangles: 0,
      gpuGeometries: 0,
      gpuTextures: 0,
      estimatedVramBytes: 0,
      activeRafCount: 0,
    });
  } finally {
    unsub();
  }
});
