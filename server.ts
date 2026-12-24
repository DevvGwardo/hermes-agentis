import dotenv from "dotenv";
import express from "express";
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createServer as createHttpServer } from "node:http";
import { fileURLToPath } from "node:url";
import {
  applyStreamingDeltaToSteps,
  applyToolProgressToSteps,
  deriveTurnTaskTitle,
  finalizeTurnTaskSteps,
} from "./src/utils/taskInsights.ts";
import {
  ChatCompletionsStreamParser,
  RunsEventStreamParser,
  SessionChatStreamParser,
  buildGatewayUrl,
  chooseGatewayTransport,
  classifyGatewaySessionOrigin,
  createIdempotencyKey,
  extractModelOptions,
  fetchWithConcurrentRetry,
  mapGatewayJobs,
  mapGatewaySessionMessages,
  mapGatewaySessions,
  mapGatewaySkills,
  mapGatewayToolsets,
  parseCapabilitiesPayload,
  parseChatCompletionsJson,
  resolveProfileGatewayConfig,
  sanitizeSessionKeyHeader,
  type TerminalTurnOutcome,
} from "./src/utils/hermesProtocol.ts";
import {
  buildProfileCatalog,
  isValidCustomProfileSlug,
  isValidHttpUrl,
  normalizeBaseUrl,
  normalizeProfileId,
  toRedactedProfileSummary,
  type HermesProfileDefinition,
  type HermesProfileRuntime,
} from "./src/utils/profileRegistry.ts";
import type {
  HermesCapabilities,
  HermesGatewayStatus,
  HermesProfileMode,
  HermesSessionOrigin,
  HermesToolset,
  HermesTransportMode,
} from "./src/types/hermes.ts";
import {
  applyGitPullUpdate,
  buildAppUpdateStatus,
  createCustomProfilesStore,
  createPreferencesVaultStore,
  fetchUpstreamReleaseInfo,
  isCommitAncestorOfHead,
  readLocalBuildMetadata,
  readPackageVersion,
  resolveVoxcellDataDir,
  type UpstreamReleaseInfo,
} from "./src/utils/appUpdater.ts";
import {
  normalizePreferencesSnapshot,
  summarizePreservedCategories,
  type UpdateStepResult,
} from "./src/utils/settingsSnapshot.ts";
import {
  JEV_CONTEXT_LIMITS,
  analyzeSessionEntries,
  buildCalibratedBaselineEvaluation,
  buildTypeSafeJevRequestPayload,
  parseTypeSafeJevResponse,
  type UniichatRetrievalMode,
} from "./src/utils/jevRecallEngine.ts";
import {
  VERIFIED_MODEL_SPECS,
  extractProviderTokenUsage,
  parseExternalModelCatalog,
  resolveModelInfoSpec,
  type ModelInfoResponse,
  type ModelInfoSpec,
  type ProviderTokenUsage,
} from "./src/utils/modelContextEngine.ts";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
dotenv.config({ path: path.join(__dirname, ".env") });
const VOXCELL_DATA_DIR = resolveVoxcellDataDir(__dirname, process.env);
const preferencesStore = createPreferencesVaultStore(
  VOXCELL_DATA_DIR,
  readPackageVersion(__dirname)
);
const customProfilesStore = createCustomProfilesStore(VOXCELL_DATA_DIR);

function getConfiguredDeepgramKey(): string | null {
  const key = process.env.DEEPGRAM_API_KEY?.trim();
  if (!key || key === "MY_DEEPGRAM_API_KEY") return null;
  return key;
}
let cachedUpstreamRelease: { info: UpstreamReleaseInfo; fetchedAt: number } | null = null;
const UPSTREAM_CACHE_TTL_MS = 30_000;

const lastUsageByChannel = new Map<string, ProviderTokenUsage>();
let cachedLiveModelCatalog: { specs: ModelInfoSpec[]; fetchedAt: number } | null = null;
const LIVE_MODEL_CATALOG_TTL_MS = 30 * 60 * 1000;

async function fetchLiveModelCatalog(forceRefresh = false): Promise<{
  specs: ModelInfoSpec[];
  liveFetched: boolean;
}> {
  const now = Date.now();
  if (
    !forceRefresh &&
    cachedLiveModelCatalog &&
    now - cachedLiveModelCatalog.fetchedAt < LIVE_MODEL_CATALOG_TTL_MS
  ) {
    return { specs: cachedLiveModelCatalog.specs, liveFetched: true };
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 2600);
  try {
    const res = await fetch("https://openrouter.ai/api/v1/models", {
      method: "GET",
      headers: { Accept: "application/json" },
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (res.ok) {
      const json = await res.json().catch(() => null);
      const specs = parseExternalModelCatalog(json, "openrouter-live", now);
      if (specs.length > 0) {
        cachedLiveModelCatalog = { specs, fetchedAt: now };
        return { specs, liveFetched: true };
      }
    }
  } catch {
    clearTimeout(timer);
  }
  if (cachedLiveModelCatalog) {
    return { specs: cachedLiveModelCatalog.specs, liveFetched: true };
  }
  return { specs: [], liveFetched: false };
}

function readHermesLocalModelConfig(): {
  modelId?: string;
  contextWindow?: number;
  compactionThresholdRatio: number;
} {
  const hermesHomeRoot = process.env.HERMES_HOME_ROOT || path.join(os.homedir(), ".hermes");
  const configPath = path.join(hermesHomeRoot, "config.yaml");
  let compactionThresholdRatio = 0.8;
  let contextWindow: number | undefined;
  let modelId: string | undefined;
  try {
    if (fs.existsSync(configPath)) {
      const raw = fs.readFileSync(configPath, "utf8");
      const ctxMatch = raw.match(/^\s*(?:context_length|context_window|max_context_tokens)\s*:\s*(\d+)/m);
      if (ctxMatch) {
        const parsed = Number(ctxMatch[1]);
        if (Number.isFinite(parsed) && parsed >= 1024) contextWindow = parsed;
      }
      const threshMatch = raw.match(/^\s*(?:threshold|compression_threshold|compact_threshold)\s*:\s*([0-9.]+)/m);
      if (threshMatch) {
        const parsed = Number(threshMatch[1]);
        if (Number.isFinite(parsed) && parsed >= 0.5 && parsed <= 0.95) {
          compactionThresholdRatio = parsed;
        }
      }
      const modelMatch = raw.match(/^\s*default\s*:\s*["']?([^\s"'#]+)["']?/m);
      if (modelMatch && modelMatch[1]) {
        modelId = modelMatch[1].trim();
      }
    }
  } catch {
    // ignore unreadable optional local config
  }
  return { modelId, contextWindow, compactionThresholdRatio };
}

const sseUsageLineBuffer = new Map<string, string>();

function captureUsageFromSseChunk(channelId: string, chunk: string, model: string): void {
  const combined = (sseUsageLineBuffer.get(channelId) ?? "") + chunk;
  const lines = combined.split(/\r?\n/);
  const remainder = lines.pop() ?? "";
  if (remainder.length > 0 && remainder.length < 65_536) {
    sseUsageLineBuffer.set(channelId, remainder);
  } else {
    sseUsageLineBuffer.delete(channelId);
  }
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("data:")) continue;
    if (!trimmed.includes("usage") && !trimmed.includes("prompt_tokens") && !trimmed.includes("input_tokens")) {
      continue;
    }
    const payload = trimmed.slice(5).trim();
    if (!payload || payload === "[DONE]") continue;
    try {
      const parsed = JSON.parse(payload);
      const usage = extractProviderTokenUsage(parsed, model);
      if (usage) {
        lastUsageByChannel.set(channelId, usage);
      }
    } catch {
      // ignore non-JSON SSE frames
    }
  }
}

function parseArgFlag(name: string): string | undefined {
  const args = process.argv.slice(2);
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === `--${name}` && args[i + 1]) return args[i + 1];
    if (arg.startsWith(`--${name}=`)) return arg.slice(name.length + 3);
  }
  return undefined;
}

const PORT = Number(parseArgFlag("port") || process.env.PORT || 3000);
const HOST = parseArgFlag("host") || process.env.HOST || "0.0.0.0";
// Identifies THIS process in /api/health so the boot self-probe can tell a
// shadowing listener (Docker forward, an old instance) from this server.
const BOOT_ID = Math.random().toString(36).slice(2, 8);
const HERMES_CHAT_TIMEOUT_MS = Number(process.env.HERMES_CHAT_TIMEOUT_MS || 300_000);

function getGatewayConfig(profileId?: string | null) {
  if (!profileId || !profileId.trim()) {
    return resolveProfileGatewayConfig(process.env);
  }
  const clean = normalizeProfileId(profileId);
  const runtimes = listAllProfileRuntimes();
  const match = runtimes.find((r) => r.id === clean);
  if (match) {
    return {
      baseUrl: match.baseUrl,
      profile: match.id,
      apiKey: match.apiKey,
      routePrefix: match.routePrefix,
    };
  }
  return resolveProfileGatewayConfig({
    ...process.env,
    HERMES_PROFILE: clean,
  });
}

// ---------------------------------------------------------------------------
// Live Hermes Agent Gateway state (zero simulated channels/tasks/cards)
// ---------------------------------------------------------------------------
interface HermesCard {
  type: "approval" | "clarify";
  title?: string;
  body?: string;
  status: "pending" | "approved" | "declined";
  draft?: string;
  action?: string;
  destination?: string;
  requestId?: string;
  executionGeneration?: number;
  choices?: string[];
  command?: string;
}

interface HermesItem {
  id: string;
  kind: "user" | "assistant" | "card" | "activity" | "system";
  created_at: number;
  updated_at?: number;
  channel_id?: string;
  text?: string;
  streaming?: boolean;
  run_id?: string | null;
  error_code?: string;
  terminal_outcome?: TerminalTurnOutcome;
  card?: HermesCard;
  activity?: {
    run_id: string;
    status: string;
    kind?: "reasoning" | "commentary" | "tool" | "subagent" | "status";
    summary?: string;
    detail?: string;
    error?: string;
    steps?: { name: string; label?: string; status: string }[];
  };
}

interface HermesTask {
  id: string;
  title: string;
  status: string;
  error_code?: string;
  kind?: string;
  background?: boolean;
  handover_id?: string;
  session_id?: string;
  profile?: string;
  run_id?: string;
  progress?: string;
  steps?: { text: string; done?: boolean; active?: boolean }[];
  result?: string;
  channel_id?: string;
  agent_done_at?: number;
  confirmed_at?: number;
  created_at: number;
  updated_at?: number;
}

interface HermesChannel {
  id: string;
  name: string;
  session_id: string;
  session_key: string;
  profile?: string | null;
  topic?: string | null;
  persona?: string | null;
  source?: string | null;
  model?: string | null;
  origin?: HermesSessionOrigin;
  message_count?: number | null;
  last_message?: string | null;
  archived?: boolean;
  last_at?: number | null;
}

type SessionRuntimeStatus = "idle" | "thinking" | "speaking" | "running";

const channels: HermesChannel[] = [];
const pendingCards: HermesItem[] = [];
const tasks: HermesTask[] = [];
const items: HermesItem[] = [];

const sessionStatusMap = new Map<string, SessionRuntimeStatus>();
const activeRunAborts = new Map<string, AbortController>();
const activeGatewayRunIds = new Map<string, string>();
const runProfileMap = new Map<string, string>();
const workspaceSessionIds = new Set<string>();
const workspaceChannelIds = new Set<string>();

const customProfileDefs = new Map<string, HermesProfileDefinition>(
  customProfilesStore.readProfiles().map((def) => [def.id, def])
);

const MAX_STORED_ITEMS = 2000;
const MAX_STORED_TASKS = 300;

function pruneServerMemory(): void {
  if (items.length > MAX_STORED_ITEMS) {
    const excess = items.length - MAX_STORED_ITEMS;
    items.splice(0, excess);
  }
  if (tasks.length > MAX_STORED_TASKS) {
    for (let i = 0; i < tasks.length && tasks.length > MAX_STORED_TASKS; ) {
      const st = tasks[i].status;
      if (st === "done" || st === "cancelled" || st === "failed" || st === "error") {
        tasks.splice(i, 1);
      } else {
        i += 1;
      }
    }
  }
}
const cachedCapabilitiesByProfile = new Map<string, HermesCapabilities | null>();
const cachedGatewayStatusByProfile = new Map<string, HermesGatewayStatus>();

const PROFILE_MARKER_FILES = [
  "config.yaml",
  "profile.yaml",
  ".env",
  "SOUL.md",
  "auth.json",
  "state.db",
];

function discoverLocalHermesProfiles(): HermesProfileDefinition[] {
  const out: HermesProfileDefinition[] = [];
  try {
    const hermesHomeRoot = process.env.HERMES_HOME_ROOT || path.join(os.homedir(), ".hermes");
    const profilesDir = path.join(hermesHomeRoot, "profiles");
    if (!fs.existsSync(profilesDir)) return out;
    const entries = fs.readdirSync(profilesDir, { withFileTypes: true });
    for (const ent of entries) {
      if (!ent.isDirectory()) continue;
      const slug = normalizeProfileId(ent.name);
      if (!slug || slug === "default") continue;
      const dirPath = path.join(profilesDir, ent.name);
      const hasMarker = PROFILE_MARKER_FILES.some((f) => fs.existsSync(path.join(dirPath, f)));
      if (!hasMarker) continue;
      out.push({
        id: slug,
        label: ent.name,
        mode: "multiplexed",
        source: "discovered",
        description: `~/.hermes/profiles/${ent.name}`,
      });
    }
  } catch {
    // ignore inaccessible home directory in sandboxed containers
  }
  return out;
}

function listAllProfileRuntimes(): HermesProfileRuntime[] {
  return buildProfileCatalog({
    env: process.env,
    discoveredProfiles: discoverLocalHermesProfiles(),
    customProfiles: Array.from(customProfileDefs.values()),
  }).runtimes;
}

function normalizeChannelKey(raw?: string | null): string {
  return String(raw ?? "")
    .replace(/^(chan|hermes|duet)-/i, "")
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9-_]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function defaultSessionKeyForChannel(channelId: string): string {
  return sanitizeSessionKeyHeader(`voxcell-${channelId}`) || `voxcell-session`;
}

function resolveChannelOrigin(opts: {
  sessionId?: string | null;
  sessionKey?: string | null;
  channelId?: string | null;
  source?: string | null;
  existingOrigin?: HermesSessionOrigin;
  explicitOrigin?: HermesSessionOrigin;
}): HermesSessionOrigin {
  if (opts.explicitOrigin) return opts.explicitOrigin;
  const createdInWorkspace =
    (opts.sessionId ? workspaceSessionIds.has(opts.sessionId) : false) ||
    (opts.channelId ? workspaceChannelIds.has(opts.channelId) : false);
  if (createdInWorkspace) return "workspace";
  if (opts.existingOrigin) return opts.existingOrigin;
  return classifyGatewaySessionOrigin({
    sessionId: opts.sessionId,
    sessionKey: opts.sessionKey,
    channelId: opts.channelId,
    source: opts.source,
    createdInWorkspace: false,
  });
}

function upsertLocalChannel(opts: {
  channelId?: string;
  name?: string;
  sessionId: string;
  sessionKey?: string;
  profile?: string | null;
  topic?: string | null;
  persona?: string | null;
  source?: string | null;
  model?: string | null;
  origin?: HermesSessionOrigin;
  messageCount?: number | null;
  lastMessage?: string | null;
  lastAt?: number | null;
}): HermesChannel {
  const existingBySid = channels.find((c) => c.session_id === opts.sessionId);
  const cleanId =
    existingBySid?.id ||
    normalizeChannelKey(opts.channelId || opts.sessionId) ||
    "session";

  const resolvedProfile =
    opts.profile && opts.profile.trim()
      ? normalizeProfileId(opts.profile)
      : undefined;

  let existing = existingBySid || channels.find((c) => c.id === cleanId);
  if (!existing) {
    const resolvedOrigin = resolveChannelOrigin({
      sessionId: opts.sessionId,
      sessionKey: opts.sessionKey,
      channelId: cleanId,
      source: opts.source,
      explicitOrigin: opts.origin,
    });
    const resolvedKey =
      sanitizeSessionKeyHeader(opts.sessionKey) ||
      (resolvedOrigin === "workspace" ? defaultSessionKeyForChannel(cleanId) : "");
    if (resolvedOrigin === "workspace") {
      workspaceSessionIds.add(opts.sessionId);
      workspaceChannelIds.add(cleanId);
    }
    existing = {
      id: cleanId,
      name: (opts.name || opts.topic || cleanId).replace(/^#/, ""),
      session_id: opts.sessionId,
      session_key: resolvedKey,
      profile: resolvedProfile ?? null,
      topic: opts.topic ?? null,
      persona: opts.persona ?? null,
      source: opts.source ?? null,
      model: opts.model ?? null,
      origin: resolvedOrigin,
      message_count: opts.messageCount ?? null,
      last_message: opts.lastMessage ?? null,
      last_at: opts.lastAt ?? Date.now(),
    };
    channels.push(existing);
  } else {
    if (opts.name) existing.name = opts.name.replace(/^#/, "");
    if (opts.sessionId) existing.session_id = opts.sessionId;
    if (resolvedProfile) existing.profile = resolvedProfile;
    if (opts.topic !== undefined && opts.topic !== null) existing.topic = opts.topic;
    if (opts.persona !== undefined && opts.persona !== null) existing.persona = opts.persona;
    if (opts.source !== undefined) existing.source = opts.source;
    if (opts.model !== undefined) existing.model = opts.model;
    existing.origin = resolveChannelOrigin({
      sessionId: existing.session_id,
      sessionKey: opts.sessionKey ?? existing.session_key,
      channelId: existing.id,
      source: existing.source,
      existingOrigin: existing.origin,
      explicitOrigin: opts.origin,
    });
    if (opts.sessionKey) {
      existing.session_key =
        sanitizeSessionKeyHeader(opts.sessionKey) || existing.session_key;
    } else if (existing.origin === "workspace" && !existing.session_key) {
      existing.session_key = defaultSessionKeyForChannel(existing.id);
    }
    if (existing.origin === "workspace") {
      workspaceSessionIds.add(existing.session_id);
      workspaceChannelIds.add(existing.id);
    }
    if (opts.messageCount !== undefined && opts.messageCount !== null) {
      existing.message_count = opts.messageCount;
    }
    if (opts.lastMessage !== undefined && opts.lastMessage !== null) {
      existing.last_message = opts.lastMessage;
    }
    if (opts.lastAt) existing.last_at = Math.max(existing.last_at ?? 0, opts.lastAt);
  }
  return existing;
}

function buildSessionSnapshot(ch: HermesChannel) {
  const chItems = items.filter((it) => (it.channel_id || ch.id) === ch.id);
  const localTurns = chItems.filter((it) => it.kind === "user").length;
  const turnCount =
    localTurns > 0
      ? localTurns
      : typeof ch.message_count === "number" && ch.message_count > 0
      ? Math.max(1, Math.ceil(ch.message_count / 2))
      : 0;
  const lastMsg = [...chItems]
    .reverse()
    .find((it) => (it.kind === "assistant" || it.kind === "user") && it.text?.trim());
  const latestTimestamp = chItems.reduce(
    (acc, it) => Math.max(acc, it.created_at),
    ch.last_at ?? Date.now()
  );
  const hasRunningTask = tasks.some(
    (t) => t.channel_id === ch.id && (t.status === "running" || t.status === "waiting")
  );
  const explicitStatus = sessionStatusMap.get(ch.id);
  const status = explicitStatus ?? (hasRunningTask ? "running" : "idle");
  const resolvedOrigin = resolveChannelOrigin({
    sessionId: ch.session_id,
    sessionKey: ch.session_key,
    channelId: ch.id,
    source: ch.source,
    existingOrigin: ch.origin,
  });

  return {
    sessionId: ch.session_id,
    sessionKey: ch.session_key,
    channelId: ch.id,
    name: ch.name,
    persona: ch.persona || "",
    topic: ch.topic || ch.name,
    profile: ch.profile || getGatewayConfig().profile,
    status,
    turnCount,
    lastMessage: lastMsg?.text?.trim() || ch.last_message || ch.topic || "",
    updatedAtMs: latestTimestamp,
    source: ch.source ?? undefined,
    model: ch.model ?? undefined,
    origin: resolvedOrigin,
    ownedByApiServer: resolvedOrigin === "workspace",
  };
}

function buildAllSessionSnapshots() {
  return channels.filter((c) => !c.archived).map(buildSessionSnapshot);
}

const sseClients = new Set<express.Response>();

function broadcastEvent(event: Record<string, unknown>) {
  pruneServerMemory();
  const payload = `data: ${JSON.stringify(event)}\n\n`;
  for (const client of sseClients) {
    if (client.writableEnded || client.destroyed) {
      sseClients.delete(client);
      continue;
    }
    try {
      client.write(payload);
    } catch {
      sseClients.delete(client);
    }
  }
}

// ---------------------------------------------------------------------------
// Direct Hermes Agent Gateway HTTP helpers
// ---------------------------------------------------------------------------
async function fetchHermesGateway(
  pathname: string,
  init?: RequestInit & { unprefixed?: boolean },
  timeoutMs = 3000,
  externalSignal?: AbortSignal,
  profileId?: string | null
): Promise<Response> {
  const cfg = getGatewayConfig(profileId);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onExternalAbort = () => controller.abort();
  externalSignal?.addEventListener("abort", onExternalAbort, { once: true });

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    ...(init?.headers as Record<string, string> | undefined),
  };
  if (cfg.apiKey && !headers.Authorization) {
    headers.Authorization = `Bearer ${cfg.apiKey}`;
  }

  const targetUrl = buildGatewayUrl(cfg, pathname, { unprefixed: init?.unprefixed });
  try {
    return await fetch(targetUrl, {
      ...init,
      headers,
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
    externalSignal?.removeEventListener("abort", onExternalAbort);
  }
}

async function probeHermesGateway(profileId?: string | null): Promise<HermesGatewayStatus> {
  const cfg = getGatewayConfig(profileId);
  const checkedAtMs = Date.now();

  let connected = false;
  let capabilities: HermesCapabilities | null = null;
  let healthStatus: string | undefined;
  let models: string[] = [];
  let activeModel = process.env.API_SERVER_MODEL_NAME || "";
  let activeProvider: string | undefined;
  let providers: Array<{ id: string; label: string; configured?: boolean }> = [];
  let skillsCount = 0;
  let toolsets: HermesToolset[] = [];
  let errorMsg: string | undefined;

  // 1. Primary probe: GET /v1/capabilities
  try {
    const capRes = await fetchHermesGateway(
      "/v1/capabilities",
      { method: "GET" },
      1800,
      undefined,
      cfg.profile
    );
    if (capRes.ok) {
      connected = true;
      const body = await capRes.json().catch(() => null);
      capabilities = parseCapabilitiesPayload(body);
      if (capabilities) {
        cachedCapabilitiesByProfile.set(cfg.profile, capabilities);
        if (!activeModel && capabilities.model) {
          activeModel = capabilities.model;
        }
      }
    } else if (capRes.status === 401 || capRes.status === 403) {
      errorMsg =
        cfg.profile !== "default"
          ? `Gateway responded HTTP ${capRes.status} for profile "${cfg.profile}" (check HERMES_PROFILE_API_KEY)`
          : `Gateway responded HTTP ${capRes.status} (check HERMES_API_KEY)`;
    } else {
      errorMsg = `Capabilities check returned HTTP ${capRes.status}`;
    }
  } catch (err) {
    errorMsg = err instanceof Error ? err.message : String(err);
  }

  // 2. Documented liveness probe: GET /health (never /v1/health)
  try {
    const hRes = await fetchHermesGateway(
      "/health",
      { method: "GET", unprefixed: cfg.routePrefix === "" },
      1200,
      undefined,
      cfg.profile
    );
    if (hRes.ok) {
      const hJson = (await hRes.json().catch(() => null)) as { status?: string } | null;
      healthStatus = hJson?.status || "ok";
      if (!connected && !errorMsg) {
        connected = true;
      }
    } else if (!connected && cfg.routePrefix) {
      const rootHealthRes = await fetchHermesGateway(
        "/health",
        { method: "GET", unprefixed: true },
        1200,
        undefined,
        cfg.profile
      ).catch(() => null);
      if (rootHealthRes?.ok) {
        const hj = (await rootHealthRes.json().catch(() => null)) as { status?: string } | null;
        healthStatus = hj?.status || "ok";
      }
    }
  } catch {
    // ignore secondary health error when capabilities already reported status
  }

  // 3. Model picker inventory: GET /api/model/options primary, /v1/models fallback
  if (connected) {
    try {
      const optRes = await fetchHermesGateway(
        "/api/model/options",
        { method: "GET" },
        2000,
        undefined,
        cfg.profile
      );
      if (optRes.ok) {
        const parsed = extractModelOptions(await optRes.json().catch(() => null));
        models = parsed.models;
        providers = parsed.providers;
        if (!activeModel && parsed.activeModel) activeModel = parsed.activeModel;
        if (parsed.activeProvider) activeProvider = parsed.activeProvider;
      }
    } catch {
      // fall back to /v1/models
    }

    if (models.length === 0) {
      try {
        const mRes = await fetchHermesGateway(
          "/v1/models",
          { method: "GET" },
          1500,
          undefined,
          cfg.profile
        );
        if (mRes.ok) {
          const mj = (await mRes.json().catch(() => null)) as {
            data?: Array<{ id?: string }>;
            models?: Array<{ id?: string } | string>;
          } | null;
          if (Array.isArray(mj?.data)) {
            models = mj.data.map((m) => m.id).filter((id): id is string => Boolean(id));
          } else if (Array.isArray(mj?.models)) {
            models = mj.models
              .map((m) => (typeof m === "string" ? m : m.id))
              .filter((id): id is string => Boolean(id));
          }
          if (!activeModel && models[0]) activeModel = models[0];
        }
      } catch {
        // ignore
      }
    }

    // 4. Deterministic skills & toolsets discovery
    const [skillsRes, toolsetsRes] = await Promise.all([
      fetchHermesGateway("/v1/skills", { method: "GET" }, 1800, undefined, cfg.profile).catch(
        () => null
      ),
      fetchHermesGateway("/v1/toolsets", { method: "GET" }, 1800, undefined, cfg.profile).catch(
        () => null
      ),
    ]);
    if (skillsRes?.ok) {
      const mapped = mapGatewaySkills(await skillsRes.json().catch(() => null));
      skillsCount = mapped.length;
    }
    if (toolsetsRes?.ok) {
      toolsets = mapGatewayToolsets(await toolsetsRes.json().catch(() => null));
    }
  } else {
    cachedCapabilitiesByProfile.set(cfg.profile, null);
  }

  const resolvedModel = activeModel || models[0] || "hermes-agent";
  const resolvedTransport = chooseGatewayTransport("auto", capabilities);

  const status: HermesGatewayStatus = {
    connected,
    mode: connected ? "hermes-gateway" : "local-standby",
    gatewayUrl: cfg.baseUrl,
    routePrefix: cfg.routePrefix,
    profile: cfg.profile,
    activeModel: resolvedModel,
    activeProvider,
    models,
    providers,
    sessionHeader: "X-Hermes-Session-Id",
    sessionKeyHeader: capabilities?.sessionKeyHeader || "X-Hermes-Session-Key",
    skillsCount,
    toolsets,
    capabilities,
    resolvedTransport,
    healthStatus,
    checkedAtMs,
    ...(errorMsg && !connected ? { error: errorMsg } : {}),
  };

  cachedGatewayStatusByProfile.set(cfg.profile, status);
  return status;
}

async function syncSessionsFromGateway(): Promise<void> {
  const runtimes = listAllProfileRuntimes();
  const primaryProfile = getGatewayConfig().profile;
  const profilesToSync = runtimes.filter(
    (r) => r.id === primaryProfile || r.source === "custom" || r.source === "env"
  );

  const syncedIdsByProfile = new Map<string, Set<string>>();

  await Promise.all(
    profilesToSync.map(async (rt) => {
      try {
        const res = await fetchHermesGateway(
          "/api/sessions?limit=100&include_children=false",
          { method: "GET" },
          2000,
          undefined,
          rt.id
        );
        if (!res.ok) return;
        const raw = await res.json().catch(() => null);
        const gwSessions = mapGatewaySessions(raw);
        const idSet = new Set<string>(gwSessions.map((s) => s.id));
        syncedIdsByProfile.set(rt.id, idSet);

        for (const s of gwSessions) {
          upsertLocalChannel({
            sessionId: s.id,
            sessionKey: s.sessionKey,
            profile: rt.id,
            name: s.title || s.id,
            topic: s.title || s.id,
            source: s.source ?? null,
            model: s.model ?? null,
            messageCount: s.messageCount ?? null,
            lastMessage: s.lastMessage ?? null,
            lastAt: s.updatedAtMs ?? s.createdAtMs ?? null,
          });
        }
      } catch {
        // gateway offline or /api/sessions unavailable for this profile
      }
    })
  );

  // Drop stale local entries only for profiles that responded cleanly
  for (let i = channels.length - 1; i >= 0; i--) {
    const ch = channels[i];
    const chProfile = ch.profile || primaryProfile;
    const activeIds = syncedIdsByProfile.get(chProfile);
    if (activeIds && !activeIds.has(ch.session_id) && !activeRunAborts.has(ch.id)) {
      channels.splice(i, 1);
    }
  }
}

async function fetchGatewayContext(profileId?: string | null) {
  const status = await probeHermesGateway(profileId);
  if (!status.connected) {
    return {
      connected: false,
      profile: status.profile,
      skills: [],
      toolsets: [],
      cronJobs: [],
      sessionKeyHeader: status.sessionKeyHeader || "X-Hermes-Session-Key",
      error: status.error || "Gateway unreachable",
    };
  }

  const [skillsRes, toolsetsRes, jobsRes] = await Promise.all([
    fetchHermesGateway("/v1/skills", { method: "GET" }, 2000, undefined, status.profile).catch(
      () => null
    ),
    fetchHermesGateway("/v1/toolsets", { method: "GET" }, 2000, undefined, status.profile).catch(
      () => null
    ),
    fetchHermesGateway("/api/jobs", { method: "GET" }, 2000, undefined, status.profile).catch(
      () => null
    ),
  ]);

  const skills = skillsRes?.ok
    ? mapGatewaySkills(await skillsRes.json().catch(() => null))
    : [];
  const toolsets = toolsetsRes?.ok
    ? mapGatewayToolsets(await toolsetsRes.json().catch(() => null))
    : status.toolsets;
  const cronJobs = jobsRes?.ok
    ? mapGatewayJobs(await jobsRes.json().catch(() => null))
    : [];

  return {
    connected: true,
    profile: status.profile,
    skills,
    toolsets,
    cronJobs,
    sessionKeyHeader: status.sessionKeyHeader || "X-Hermes-Session-Key",
  };
}

// ---------------------------------------------------------------------------
// Gateway Turn Execution (Runs API / Chat Completions / Session Chat Stream)
// ---------------------------------------------------------------------------
interface ExecuteTurnParams {
  message: string;
  channel: HermesChannel;
  runIdLocal: string;
  turnTask: HermesTask;
  transportMode?: HermesTransportMode;
  idempotencyKey: string;
  abortSignal: AbortSignal;
  model?: string;
  provider?: string;
}

interface TurnExecutionOutcome {
  reply: string;
  reasoning: string;
  outcome: TerminalTurnOutcome;
  errorCode?: string;
  error?: string;
  gatewayRunId?: string;
}

function recordReasoningActivity(params: {
  channel: HermesChannel;
  runIdLocal: string;
  accumulatedReasoning: string;
  reasoningItemIdRef: { current: string | null };
  streaming: boolean;
}) {
  const { channel, runIdLocal, accumulatedReasoning, reasoningItemIdRef, streaming } = params;
  const trimmed = accumulatedReasoning.trim();
  if (!trimmed) return;

  if (!reasoningItemIdRef.current) {
    reasoningItemIdRef.current = `reason-${runIdLocal}`;
    const item: HermesItem = {
      id: reasoningItemIdRef.current,
      kind: "activity",
      created_at: Date.now(),
      channel_id: channel.id,
      run_id: runIdLocal,
      streaming,
      text: `Reasoning: ${trimmed}`,
      activity: {
        run_id: runIdLocal,
        status: streaming ? "thinking" : "done",
        kind: "reasoning",
        summary: "Reasoning",
        detail: trimmed,
      },
    };
    items.push(item);
    broadcastEvent({ type: "item", item });
  } else {
    const existing = items.find((it) => it.id === reasoningItemIdRef.current);
    if (existing) {
      existing.text = `Reasoning: ${trimmed}`;
      existing.streaming = streaming;
      existing.updated_at = Date.now();
      existing.activity = {
        run_id: runIdLocal,
        status: streaming ? "thinking" : "done",
        kind: "reasoning",
        summary: "Reasoning",
        detail: trimmed,
      };
      broadcastEvent({ type: "item", item: existing });
    }
  }
}

function recordToolOrSubagentActivity(params: {
  channel: HermesChannel;
  runIdLocal: string;
  turnTask: HermesTask;
  seqRef: { current: number };
  toolName: string;
  label: string;
  status: string;
  summary: string;
  kind?: "tool" | "subagent" | "commentary";
}) {
  const { channel, runIdLocal, turnTask, seqRef, toolName, label, status, summary, kind = "tool" } =
    params;
  const normalizedStatus = (status || "running").toLowerCase();
  const isGenericRunning = /^running\s+/i.test(summary.trim());
  const toolKey = toolName.trim().toLowerCase();

  const existingIdx = items.findIndex(
    (it) =>
      it.kind === "activity" &&
      it.run_id === runIdLocal &&
      it.activity?.kind === kind &&
      it.activity?.steps?.[0]?.name?.toLowerCase() === toolKey &&
      (it.activity?.steps?.[0]?.status === "running" ||
        /^running\s+/i.test((it.text ?? "").trim()))
  );

  if (existingIdx >= 0 && (!isGenericRunning || normalizedStatus !== "running")) {
    const existing = items[existingIdx];
    existing.text = summary;
    existing.updated_at = Date.now();
    existing.activity = {
      run_id: runIdLocal,
      status,
      kind,
      summary,
      steps: [{ name: toolName, label, status }],
    };
    broadcastEvent({ type: "item", item: existing });
  } else {
    seqRef.current += 1;
    const activityItem: HermesItem = {
      id: `act-${runIdLocal}-${seqRef.current}`,
      kind: "activity",
      created_at: Date.now(),
      channel_id: channel.id,
      run_id: runIdLocal,
      text: summary,
      activity: {
        run_id: runIdLocal,
        status,
        kind,
        summary,
        steps: [{ name: toolName, label, status }],
      },
    };
    items.push(activityItem);
    broadcastEvent({ type: "item", item: activityItem });
  }

  if (kind === "tool" || kind === "subagent") {
    const updatedSteps = applyToolProgressToSteps(turnTask.steps ?? [], {
      toolName,
      label,
      status,
      summary,
    });
    turnTask.steps = updatedSteps.steps;
    turnTask.progress = updatedSteps.progress;
    turnTask.updated_at = Date.now();
    if (sessionStatusMap.get(channel.id) !== "running") {
      sessionStatusMap.set(channel.id, "running");
      broadcastEvent({ type: "session", session: buildSessionSnapshot(channel) });
    }
    broadcastEvent({ type: "task", task: turnTask });
  }
}

async function readStreamWithParser(
  body: ReadableStream<Uint8Array>,
  onChunk: (text: string) => void
) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    onChunk(decoder.decode(value, { stream: true }));
  }
  const tail = decoder.decode();
  if (tail) onChunk(tail);
}

async function readGatewayErrorBody(res: Response): Promise<{ code?: string; message: string }> {
  const text = await res.text().catch(() => "");
  if (text) {
    try {
      const parsed = JSON.parse(text) as {
        error?: { code?: string; message?: string } | string;
        code?: string;
        message?: string;
        detail?: string;
      };
      const nestedErr = typeof parsed.error === "object" ? parsed.error : null;
      const code =
        nestedErr?.code ||
        parsed.code ||
        undefined;
      const message =
        nestedErr?.message ||
        (typeof parsed.error === "string" ? parsed.error : "") ||
        parsed.message ||
        parsed.detail ||
        text;
      return { code, message: String(message) };
    } catch {
      return { message: text.slice(0, 300) };
    }
  }
  return { message: `HTTP ${res.status}` };
}

async function executeGatewayTurn(
  params: ExecuteTurnParams,
  assistantId: string
): Promise<TurnExecutionOutcome> {
  const {
    message,
    channel,
    runIdLocal,
    turnTask,
    transportMode = "auto",
    idempotencyKey,
    abortSignal,
    model,
    provider,
  } = params;

  const targetProfile = channel.profile || getGatewayConfig().profile;
  if (!cachedCapabilitiesByProfile.has(targetProfile)) {
    await probeHermesGateway(targetProfile).catch(() => null);
  }
  const profileCapabilities = cachedCapabilitiesByProfile.get(targetProfile) ?? null;
  const profileStatus = cachedGatewayStatusByProfile.get(targetProfile);
  const transport = chooseGatewayTransport(transportMode, profileCapabilities);
  const cfg = getGatewayConfig(targetProfile);
  const resolvedModel =
    model ||
    profileStatus?.activeModel ||
    process.env.API_SERVER_MODEL_NAME ||
    "hermes-agent";
  const resolvedProvider = provider || profileStatus?.activeProvider;

  const reasoningItemIdRef = { current: null as string | null };
  const seqRef = { current: 0 };
  let streamedPlaceholderCreated = false;

  const getLatestActivityTimestampForRun = (): number => {
    let maxTs = 0;
    for (const it of items) {
      if (it.kind === "activity" && it.run_id === runIdLocal) {
        const ts = Math.max(it.created_at || 0, it.updated_at || 0);
        if (ts > maxTs) maxTs = ts;
      }
    }
    return maxTs;
  };

  const onContentDelta = (accumulated: string) => {
    const streamed = applyStreamingDeltaToSteps(turnTask.steps ?? []);
    if (streamed.changed) {
      turnTask.steps = streamed.steps;
      turnTask.progress = streamed.progress;
      turnTask.updated_at = Date.now();
      broadcastEvent({ type: "task", task: turnTask });
    }
    const minReplyTs = getLatestActivityTimestampForRun() + 1;
    if (!streamedPlaceholderCreated) {
      streamedPlaceholderCreated = true;
      const placeholder: HermesItem = {
        id: assistantId,
        kind: "assistant",
        created_at: Math.max(Date.now(), minReplyTs),
        channel_id: channel.id,
        streaming: true,
        run_id: runIdLocal,
        text: accumulated,
      };
      items.push(placeholder);
      sessionStatusMap.set(channel.id, "speaking");
      broadcastEvent({ type: "item", item: placeholder });
      broadcastEvent({ type: "session", session: buildSessionSnapshot(channel) });
    } else {
      const existing = items.find((it) => it.id === assistantId);
      if (existing) {
        existing.text = accumulated;
        if (existing.created_at < minReplyTs) {
          existing.created_at = Math.max(Date.now(), minReplyTs);
          broadcastEvent({ type: "item", item: existing });
          return;
        }
      }
      broadcastEvent({ type: "delta", item_id: assistantId, text: accumulated });
    }
  };

  // -------------------------------------------------------------------------
  // Transport 1: Runs API (POST /v1/runs + GET /v1/runs/{id}/events)
  // -------------------------------------------------------------------------
  if (transport === "runs") {
    const runBody: Record<string, unknown> = {
      input: message,
      session_id: channel.session_id,
      ...(channel.persona ? { instructions: channel.persona } : {}),
      ...(model ? { model } : {}),
      ...(provider ? { provider } : {}),
    };

    const createRes = await fetchWithConcurrentRetry(
      () =>
        fetchHermesGateway(
          "/v1/runs",
          {
            method: "POST",
            headers: {
              "Idempotency-Key": idempotencyKey,
              "X-Hermes-Session-Key": channel.session_key,
            },
            body: JSON.stringify(runBody),
          },
          HERMES_CHAT_TIMEOUT_MS,
          abortSignal,
          targetProfile
        ),
      { signal: abortSignal }
    );

    if (!createRes.ok) {
      const errInfo = await readGatewayErrorBody(createRes);
      return {
        reply: "",
        reasoning: "",
        outcome:
          errInfo.code === "admission_conflict" ? "admission_conflict" : "failed",
        errorCode: errInfo.code,
        error: `Gateway ${createRes.status}: ${errInfo.message}`,
      };
    }

    const createdJson = (await createRes.json().catch(() => null)) as {
      run_id?: string;
      status?: string;
    } | null;
    const gwRunId = createdJson?.run_id;
    if (!gwRunId) {
      return {
        reply: "",
        reasoning: "",
        outcome: "failed",
        error: "Gateway /v1/runs did not return a run_id",
      };
    }

    activeGatewayRunIds.set(channel.id, gwRunId);
    runProfileMap.set(gwRunId, targetProfile);
    turnTask.run_id = gwRunId;
    broadcastEvent({ type: "task", task: turnTask });

    try {
      const eventsRes = await fetchHermesGateway(
        `/v1/runs/${encodeURIComponent(gwRunId)}/events`,
        {
          method: "GET",
          headers: { Accept: "text/event-stream" },
        },
        HERMES_CHAT_TIMEOUT_MS,
        abortSignal,
        targetProfile
      );

      if (!eventsRes.ok || !eventsRes.body) {
        const errInfo = await readGatewayErrorBody(eventsRes);
        return {
          reply: "",
          reasoning: "",
          outcome: "failed",
          errorCode: errInfo.code,
          error: `Run events HTTP ${eventsRes.status}: ${errInfo.message}`,
          gatewayRunId: gwRunId,
        };
      }

      const parser = new RunsEventStreamParser();
      const callbacks = {
        onReasoningDelta: (acc: string) => {
          recordReasoningActivity({
            channel,
            runIdLocal,
            accumulatedReasoning: acc,
            reasoningItemIdRef,
            streaming: true,
          });
        },
        onInterim: (interim: { text: string; alreadyStreamed: boolean }) => {
          if (interim.alreadyStreamed) return;
          recordToolOrSubagentActivity({
            channel,
            runIdLocal,
            turnTask,
            seqRef,
            toolName: "commentary",
            label: "Commentary",
            status: "done",
            summary: interim.text,
            kind: "commentary",
          });
        },
        onToolEvent: (ev: {
          toolName: string;
          label: string;
          status: string;
          summary: string;
        }) => {
          recordToolOrSubagentActivity({
            channel,
            runIdLocal,
            turnTask,
            seqRef,
            toolName: ev.toolName,
            label: ev.label,
            status: ev.status,
            summary: ev.summary,
            kind: "tool",
          });
        },
        onSubagentStart: (info: { summary: string }) => {
          recordToolOrSubagentActivity({
            channel,
            runIdLocal,
            turnTask,
            seqRef,
            toolName: "subagent",
            label: "Subagent spawned",
            status: "running",
            summary: `Agent spawned: ${info.summary}`,
            kind: "subagent",
          });
        },
        onSubagentComplete: (info: { status: string; summary: string }) => {
          recordToolOrSubagentActivity({
            channel,
            runIdLocal,
            turnTask,
            seqRef,
            toolName: "subagent",
            label: `Subagent ${info.status}`,
            status: info.status === "failed" ? "failed" : "done",
            summary: `Subagent ${info.status}: ${info.summary}`,
            kind: "subagent",
          });
        },
        onApprovalRequest: async (req: {
          requestId: string;
          executionGeneration: number;
          kind: "approval" | "clarify";
          title: string;
          toolName?: string;
          command?: string;
          summary: string;
          destination: string;
          choices: string[];
        }) => {
          // Confirm canonical pending_controls identity via GET /v1/runs/{id} when available
          let resolvedReqId = req.requestId;
          let resolvedGen = req.executionGeneration;
          try {
            const runPoll = await fetchHermesGateway(
              `/v1/runs/${encodeURIComponent(gwRunId)}`,
              { method: "GET" },
              1500,
              undefined,
              targetProfile
            );
            if (runPoll.ok) {
              const runState = (await runPoll.json().catch(() => null)) as {
                pending_controls?: {
                  prompt_id?: string;
                  request_id?: string;
                  execution_generation?: number;
                };
              } | null;
              if (runState?.pending_controls) {
                resolvedReqId =
                  runState.pending_controls.prompt_id ||
                  runState.pending_controls.request_id ||
                  resolvedReqId;
                if (typeof runState.pending_controls.execution_generation === "number") {
                  resolvedGen = runState.pending_controls.execution_generation;
                }
              }
            }
          } catch {
            // proceed with event identity
          }

          turnTask.status = "waiting";
          turnTask.updated_at = Date.now();
          broadcastEvent({ type: "task", task: turnTask });

          const cardId = `approval-${gwRunId}-${resolvedReqId}`;
          const existingIdx = pendingCards.findIndex((c) => c.id === cardId);
          const cardItem: HermesItem = {
            id: cardId,
            kind: "card",
            created_at: Date.now(),
            channel_id: channel.id,
            run_id: gwRunId,
            card: {
              type: req.kind,
              title: req.title,
              body: req.summary,
              status: "pending",
              action: req.toolName,
              destination: req.destination,
              draft: req.command || req.summary,
              command: req.command,
              requestId: resolvedReqId,
              executionGeneration: resolvedGen,
              choices: req.choices,
            },
          };
          if (existingIdx >= 0) pendingCards[existingIdx] = cardItem;
          else pendingCards.push(cardItem);
          broadcastEvent({ type: "item", item: cardItem });
        },
        onSteered: (text: string) => {
          recordToolOrSubagentActivity({
            channel,
            runIdLocal,
            turnTask,
            seqRef,
            toolName: "steer",
            label: "Steer",
            status: "done",
            summary: `Steer: ${text}`,
            kind: "commentary",
          });
        },
        onDelta: onContentDelta,
      };

      await readStreamWithParser(eventsRes.body, (chunk) => parser.push(chunk, callbacks));
      const result = parser.finish(callbacks);

      if (result.reasoning.trim()) {
        recordReasoningActivity({
          channel,
          runIdLocal,
          accumulatedReasoning: result.reasoning,
          reasoningItemIdRef,
          streaming: false,
        });
      }

      // Clear any unsettled approval card tied to this run once settled
      for (const pc of pendingCards) {
        if (pc.run_id === gwRunId && pc.card?.status === "pending") {
          pc.card.status = result.outcome === "cancelled" ? "declined" : "approved";
          pc.updated_at = Date.now();
          broadcastEvent({ type: "item", item: pc });
        }
      }

      return {
        reply: result.output.trim(),
        reasoning: result.reasoning.trim(),
        outcome: result.outcome,
        errorCode: result.errorCode,
        error: result.error,
        gatewayRunId: gwRunId,
      };
    } finally {
      if (activeGatewayRunIds.get(channel.id) === gwRunId) {
        activeGatewayRunIds.delete(channel.id);
      }
    }
  }

  // -------------------------------------------------------------------------
  // Transport 2: Session Chat Stream (POST /api/sessions/{id}/chat/stream)
  // -------------------------------------------------------------------------
  if (transport === "session_stream") {
    const streamRes = await fetchWithConcurrentRetry(
      () =>
        fetchHermesGateway(
          `/api/sessions/${encodeURIComponent(channel.session_id)}/chat/stream`,
          {
            method: "POST",
            headers: {
              "Idempotency-Key": idempotencyKey,
              "X-Hermes-Session-Key": channel.session_key,
              Accept: "text/event-stream",
            },
            body: JSON.stringify({
              input: message,
              ...(model ? { model } : {}),
              ...(provider ? { provider } : {}),
            }),
          },
          HERMES_CHAT_TIMEOUT_MS,
          abortSignal,
          targetProfile
        ),
      { signal: abortSignal }
    );

    if (!streamRes.ok || !streamRes.body) {
      const errInfo = await readGatewayErrorBody(streamRes);
      return {
        reply: "",
        reasoning: "",
        outcome: errInfo.code === "admission_conflict" ? "admission_conflict" : "failed",
        errorCode: errInfo.code,
        error: `Gateway ${streamRes.status}: ${errInfo.message}`,
      };
    }

    const parser = new SessionChatStreamParser();
    const callbacks = {
      onCommentary: (c: { text: string; alreadyStreamed: boolean }) => {
        if (c.alreadyStreamed) return;
        recordToolOrSubagentActivity({
          channel,
          runIdLocal,
          turnTask,
          seqRef,
          toolName: "commentary",
          label: "Commentary",
          status: "done",
          summary: c.text,
          kind: "commentary",
        });
      },
      onToolEvent: (ev: {
        toolName: string;
        label: string;
        status: string;
        summary: string;
      }) => {
        recordToolOrSubagentActivity({
          channel,
          runIdLocal,
          turnTask,
          seqRef,
          toolName: ev.toolName,
          label: ev.label,
          status: ev.status,
          summary: ev.summary,
          kind: "tool",
        });
      },
      onDelta: onContentDelta,
    };

    await readStreamWithParser(streamRes.body, (chunk) => parser.push(chunk, callbacks));
    const result = parser.finish(callbacks);
    return {
      reply: result.content.trim(),
      reasoning: "",
      outcome: result.outcome,
      error: result.error,
    };
  }

  // -------------------------------------------------------------------------
  // Transport 3: Chat Completions (POST /v1/chat/completions)
  // Sends X-Hermes-Session-Id for full server-side history (no .slice(-6)!)
  // and X-Hermes-Session-Key strictly for Honcho/long-term memory scoping.
  // -------------------------------------------------------------------------
  const chatBody: Record<string, unknown> = {
    model: resolvedModel,
    ...(resolvedProvider ? { provider: resolvedProvider } : {}),
    messages: [{ role: "user", content: message }],
    user: channel.session_key,
    stream: true,
  };

  const gwRes = await fetchWithConcurrentRetry(
    () =>
      fetchHermesGateway(
        "/v1/chat/completions",
        {
          method: "POST",
          headers: {
            "Idempotency-Key": idempotencyKey,
            "X-Hermes-Session-Id": channel.session_id,
            "X-Hermes-Session-Key": channel.session_key,
            Accept: "text/event-stream, application/json",
          },
          body: JSON.stringify(chatBody),
        },
        HERMES_CHAT_TIMEOUT_MS,
        abortSignal,
        targetProfile
      ),
    { signal: abortSignal }
  );

  if (!gwRes.ok) {
    const errInfo = await readGatewayErrorBody(gwRes);
    return {
      reply: "",
      reasoning: "",
      outcome:
        errInfo.code === "admission_conflict" || gwRes.status === 409
          ? "admission_conflict"
          : "failed",
      errorCode: errInfo.code,
      error: `Gateway HTTP ${gwRes.status}: ${errInfo.message}`,
    };
  }

  const contentType = gwRes.headers.get("content-type") || "";
  if (contentType.includes("text/event-stream") && gwRes.body) {
    const parser = new ChatCompletionsStreamParser();
    const callbacks = {
      onReasoningDelta: (acc: string) => {
        recordReasoningActivity({
          channel,
          runIdLocal,
          accumulatedReasoning: acc,
          reasoningItemIdRef,
          streaming: true,
        });
      },
      onToolProgress: (ev: {
        toolName: string;
        label: string;
        status: string;
        summary: string;
      }) => {
        recordToolOrSubagentActivity({
          channel,
          runIdLocal,
          turnTask,
          seqRef,
          toolName: ev.toolName,
          label: ev.label,
          status: ev.status,
          summary: ev.summary,
          kind: "tool",
        });
      },
      onContentDelta,
    };

    await readStreamWithParser(gwRes.body, (chunk) => {
      captureUsageFromSseChunk(channel.id, chunk, resolvedModel);
      parser.push(chunk, callbacks);
    });
    const parsed = parser.finish(callbacks);

    if (parsed.reasoning.trim()) {
      recordReasoningActivity({
        channel,
        runIdLocal,
        accumulatedReasoning: parsed.reasoning,
        reasoningItemIdRef,
        streaming: false,
      });
    }

    if (parsed.sessionId && parsed.sessionId !== channel.session_id) {
      channel.session_id = parsed.sessionId;
    }

    return {
      reply: parsed.content.trim(),
      reasoning: parsed.reasoning.trim(),
      outcome: parsed.outcome,
      errorCode: parsed.errorCode,
      error: parsed.errorMessage,
    };
  }

  const rawNonStreamJson = await gwRes.json().catch(() => null);
  const directUsage = extractProviderTokenUsage(rawNonStreamJson, resolvedModel);
  if (directUsage) {
    lastUsageByChannel.set(channel.id, directUsage);
  }
  const nonStream = parseChatCompletionsJson(rawNonStreamJson);
  if (!nonStream) {
    return {
      reply: "",
      reasoning: "",
      outcome: "failed",
      error: `Invalid response payload from ${cfg.baseUrl}/v1/chat/completions`,
    };
  }
  if (nonStream.reasoning.trim()) {
    recordReasoningActivity({
      channel,
      runIdLocal,
      accumulatedReasoning: nonStream.reasoning,
      reasoningItemIdRef,
      streaming: false,
    });
  }
  return {
    reply: nonStream.content.trim(),
    reasoning: nonStream.reasoning.trim(),
    outcome: nonStream.outcome,
    errorCode: nonStream.errorCode,
    error: nonStream.errorMessage,
  };
}

async function createServer() {
  const app = express();
  app.use(express.json({ limit: "8mb" }));

  const LOCAL_IMAGE_MIME: Record<string, string> = {
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".gif": "image/gif",
    ".svg": "image/svg+xml",
    ".avif": "image/avif",
    ".bmp": "image/bmp",
    ".ico": "image/x-icon",
  };
  const MAX_LOCAL_IMAGE_BYTES = 25 * 1024 * 1024;

  app.get("/api/hermes/local-image", (req, res) => {
    const rawParam = typeof req.query.path === "string" ? req.query.path.trim() : "";
    if (!rawParam || rawParam.includes("\0")) {
      res.status(400).json({ error: "Missing or invalid image path" });
      return;
    }

    let normalized = rawParam.replace(/^file:\/\//i, "");
    if (/^\/[a-zA-Z]:[\\/]/.test(normalized)) {
      normalized = normalized.slice(1);
    }
    if (normalized.startsWith("~/") || normalized === "~") {
      normalized = path.join(os.homedir(), normalized.slice(2));
    }

    const ext = path.extname(normalized).toLowerCase();
    const mime = LOCAL_IMAGE_MIME[ext];
    if (!mime) {
      res.status(403).json({ error: "Unsupported file type; only image previews are allowed" });
      return;
    }

    const candidates = path.isAbsolute(normalized)
      ? [path.resolve(normalized)]
      : [
          path.resolve(process.cwd(), normalized),
          path.resolve(os.homedir(), ".hermes", normalized),
        ];

    let resolvedPath: string | null = null;
    let resolvedStat: fs.Stats | null = null;
    for (const candidate of candidates) {
      try {
        const st = fs.statSync(candidate);
        if (st.isFile() && st.size <= MAX_LOCAL_IMAGE_BYTES) {
          resolvedPath = candidate;
          resolvedStat = st;
          break;
        }
      } catch {
        // try next candidate
      }
    }

    if (!resolvedPath || !resolvedStat) {
      res.status(404).json({ error: "Image file not found" });
      return;
    }

    const etag = `W/"${resolvedStat.size}-${Math.trunc(resolvedStat.mtimeMs)}"`;
    res.setHeader("ETag", etag);
    res.setHeader("Cache-Control", "no-cache");
    if (req.headers["if-none-match"] === etag) {
      res.status(304).end();
      return;
    }

    res.setHeader("Content-Type", mime);
    res.setHeader("X-Content-Type-Options", "nosniff");
    if (ext === ".svg") {
      res.setHeader("Content-Security-Policy", "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'");
    }
    res.sendFile(resolvedPath);
  });

  const LOCAL_ASSET_MIME: Record<string, string> = {
    ...LOCAL_IMAGE_MIME,
    ".glb": "model/gltf-binary",
    ".gltf": "model/gltf+json",
    ".obj": "text/plain; charset=utf-8",
    ".stl": "model/stl",
    ".fbx": "application/octet-stream",
    ".ply": "application/octet-stream",
    ".mtl": "text/plain; charset=utf-8",
    ".bin": "application/octet-stream",
    ".wav": "audio/wav",
    ".mp3": "audio/mpeg",
    ".ogg": "audio/ogg",
    ".flac": "audio/flac",
    ".m4a": "audio/mp4",
    ".webm": "video/webm",
    ".mp4": "video/mp4",
    ".mov": "video/quicktime",
  };
  const MAX_LOCAL_ASSET_BYTES = 100 * 1024 * 1024;

  const classifyLocalAssetKind = (ext: string): "3d" | "image" | "audio" | "video" | null => {
    const lower = ext.toLowerCase();
    if (lower === ".glb" || lower === ".gltf" || lower === ".obj" || lower === ".stl" || lower === ".fbx" || lower === ".ply") return "3d";
    if (lower === ".wav" || lower === ".mp3" || lower === ".ogg" || lower === ".flac" || lower === ".m4a") return "audio";
    if (lower === ".mp4" || lower === ".webm" || lower === ".mov") return "video";
    if (LOCAL_IMAGE_MIME[lower]) return "image";
    return null;
  };

  const resolveLocalFilesystemPath = (rawParam: string): string => {
    let normalized = rawParam.replace(/^file:\/\//i, "");
    if (/^\/[a-zA-Z]:[\\/]/.test(normalized)) {
      normalized = normalized.slice(1);
    }
    if (normalized.startsWith("~/") || normalized === "~") {
      normalized = path.join(os.homedir(), normalized.slice(2));
    }
    return normalized;
  };

  const DRACO_ALLOWED_FILES: Record<string, string> = {
    "draco_decoder.js": "application/javascript; charset=utf-8",
    "draco_decoder.wasm": "application/wasm",
    "draco_wasm_wrapper.js": "application/javascript; charset=utf-8",
  };

  app.get("/api/hermes/draco/:file", (req, res) => {
    const file = String(req.params.file || "");
    const mime = DRACO_ALLOWED_FILES[file];
    if (!mime) {
      res.status(404).json({ error: "Unknown Draco decoder asset" });
      return;
    }
    const decoderPath = path.resolve(
      process.cwd(),
      "node_modules",
      "three",
      "examples",
      "jsm",
      "libs",
      "draco",
      "gltf",
      file
    );
    if (!fs.existsSync(decoderPath)) {
      res.status(404).json({ error: "Draco decoder not found on disk" });
      return;
    }
    res.setHeader("Content-Type", mime);
    res.setHeader("Cache-Control", "public, max-age=604800, immutable");
    res.sendFile(decoderPath);
  });

  const BASIS_ALLOWED_FILES: Record<string, string> = {
    "basis_transcoder.js": "application/javascript; charset=utf-8",
    "basis_transcoder.wasm": "application/wasm",
  };

  app.get("/api/hermes/basis/:file", (req, res) => {
    const file = String(req.params.file || "");
    const mime = BASIS_ALLOWED_FILES[file];
    if (!mime) {
      res.status(404).json({ error: "Unknown Basis transcoder asset" });
      return;
    }
    const transcoderPath = path.resolve(
      process.cwd(),
      "node_modules",
      "three",
      "examples",
      "jsm",
      "libs",
      "basis",
      file
    );
    if (!fs.existsSync(transcoderPath)) {
      res.status(404).json({ error: "Basis transcoder not found on disk" });
      return;
    }
    res.setHeader("Content-Type", mime);
    res.setHeader("Cache-Control", "public, max-age=604800, immutable");
    res.sendFile(transcoderPath);
  });

  app.get("/api/hermes/local-asset", (req, res) => {
    const rawParam = typeof req.query.path === "string" ? req.query.path.trim() : "";
    if (!rawParam || rawParam.includes("\0")) {
      res.status(400).json({ error: "Missing or invalid asset path" });
      return;
    }

    const normalized = resolveLocalFilesystemPath(rawParam);
    const ext = path.extname(normalized).toLowerCase();
    const mime = LOCAL_ASSET_MIME[ext];
    if (!mime) {
      res.status(403).json({ error: "Unsupported file type; only game-dev asset previews are allowed" });
      return;
    }

    const candidates = path.isAbsolute(normalized)
      ? [path.resolve(normalized)]
      : [
          path.resolve(process.cwd(), normalized),
          path.resolve(os.homedir(), ".hermes", normalized),
        ];

    let resolvedPath: string | null = null;
    let resolvedStat: fs.Stats | null = null;
    for (const candidate of candidates) {
      try {
        const st = fs.statSync(candidate);
        if (st.isFile() && st.size <= MAX_LOCAL_ASSET_BYTES) {
          resolvedPath = candidate;
          resolvedStat = st;
          break;
        }
      } catch {
        // try next candidate
      }
    }

    if (!resolvedPath || !resolvedStat) {
      res.status(404).json({ error: "Asset file not found" });
      return;
    }

    const etag = `W/"${resolvedStat.size}-${Math.trunc(resolvedStat.mtimeMs)}"`;
    res.setHeader("ETag", etag);
    res.setHeader("Cache-Control", "no-cache");
    if (req.headers["if-none-match"] === etag) {
      res.status(304).end();
      return;
    }

    res.setHeader("Content-Type", mime);
    res.setHeader("X-Content-Type-Options", "nosniff");
    if (ext === ".svg") {
      res.setHeader("Content-Security-Policy", "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'");
    }
    res.sendFile(resolvedPath);
  });

  app.get("/api/hermes/local-dir/:encodedDir/*", (req, res) => {
    const encodedDir = typeof req.params.encodedDir === "string" ? req.params.encodedDir : "";
    const relRaw = typeof (req.params as Record<string, string>)[0] === "string" ? (req.params as Record<string, string>)[0] : "";
    if (!encodedDir || !relRaw || relRaw.includes("\0")) {
      res.status(400).json({ error: "Missing directory or file path" });
      return;
    }

    let decodedDir = "";
    try {
      const b64 = encodedDir.replace(/-/g, "+").replace(/_/g, "/");
      const pad = b64.length % 4 === 0 ? "" : "=".repeat(4 - (b64.length % 4));
      decodedDir = Buffer.from(b64 + pad, "base64").toString("utf8");
    } catch {
      res.status(400).json({ error: "Invalid directory encoding" });
      return;
    }

    const normalizedDir = resolveLocalFilesystemPath(decodedDir);
    const baseCandidates = path.isAbsolute(normalizedDir)
      ? [path.resolve(normalizedDir)]
      : [
          path.resolve(process.cwd(), normalizedDir),
          path.resolve(os.homedir(), ".hermes", normalizedDir),
        ];

    const ext = path.extname(relRaw).toLowerCase();
    const mime = LOCAL_ASSET_MIME[ext];
    if (!mime) {
      res.status(403).json({ error: "Unsupported sibling asset file type" });
      return;
    }

    let resolvedPath: string | null = null;
    let resolvedStat: fs.Stats | null = null;
    for (const baseDir of baseCandidates) {
      const candidate = path.resolve(baseDir, relRaw);
      const baseWithSep = baseDir.endsWith(path.sep) ? baseDir : `${baseDir}${path.sep}`;
      if (candidate !== baseDir && !candidate.startsWith(baseWithSep)) {
        continue;
      }
      try {
        const st = fs.statSync(candidate);
        if (st.isFile() && st.size <= MAX_LOCAL_ASSET_BYTES) {
          resolvedPath = candidate;
          resolvedStat = st;
          break;
        }
      } catch {
        // try next candidate
      }
    }

    if (!resolvedPath || !resolvedStat) {
      res.status(404).json({ error: "Sibling asset file not found" });
      return;
    }

    const etag = `W/"${resolvedStat.size}-${Math.trunc(resolvedStat.mtimeMs)}"`;
    res.setHeader("ETag", etag);
    res.setHeader("Cache-Control", "no-cache");
    if (req.headers["if-none-match"] === etag) {
      res.status(304).end();
      return;
    }

    res.setHeader("Content-Type", mime);
    res.setHeader("X-Content-Type-Options", "nosniff");
    if (ext === ".svg") {
      res.setHeader("Content-Security-Policy", "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'");
    }
    res.sendFile(resolvedPath);
  });

  // Ref-counted fs.watch pool so multiple SSE tabs watching files in the same
  // directory share a single OS watcher and release it deterministically.
  const sharedDirWatchers = new Map<
    string,
    { watcher: fs.FSWatcher; listeners: Set<(filename: string | null) => void> }
  >();

  function subscribeSharedDirWatcher(
    dir: string,
    listener: (filename: string | null) => void
  ): () => void {
    let entry = sharedDirWatchers.get(dir);
    if (!entry) {
      try {
        const listeners = new Set<(filename: string | null) => void>();
        const watcher = fs.watch(dir, (_eventType, filename) => {
          const name = filename ? String(filename) : null;
          for (const cb of listeners) cb(name);
        });
        watcher.on("error", () => {
          // ignore transient watcher errors
        });
        entry = { watcher, listeners };
        sharedDirWatchers.set(dir, entry);
      } catch {
        return () => {};
      }
    }
    entry.listeners.add(listener);
    return () => {
      const cur = sharedDirWatchers.get(dir);
      if (!cur) return;
      cur.listeners.delete(listener);
      if (cur.listeners.size === 0) {
        sharedDirWatchers.delete(dir);
        try {
          cur.watcher.close();
        } catch {
          // ignore close errors
        }
      }
    };
  }

  app.get("/api/hermes/watch-asset", (req, res) => {
    const rawParam = typeof req.query.path === "string" ? req.query.path.trim() : "";
    if (!rawParam || rawParam.includes("\0")) {
      res.status(400).json({ error: "Missing or invalid asset path" });
      return;
    }

    const normalized = resolveLocalFilesystemPath(rawParam);
    const ext = path.extname(normalized).toLowerCase();
    if (!LOCAL_ASSET_MIME[ext]) {
      res.status(403).json({ error: "Unsupported file type for asset watch" });
      return;
    }

    const candidates = path.isAbsolute(normalized)
      ? [path.resolve(normalized)]
      : [
          path.resolve(process.cwd(), normalized),
          path.resolve(os.homedir(), ".hermes", normalized),
        ];

    let targetPath: string | null = null;
    let lastSig = "";
    for (const candidate of candidates) {
      try {
        const st = fs.statSync(candidate);
        if (st.isFile()) {
          targetPath = candidate;
          lastSig = `${st.size}-${Math.trunc(st.mtimeMs)}`;
          break;
        }
      } catch {
        // try next
      }
    }

    if (!targetPath) {
      res.status(404).json({ error: "Asset file not found" });
      return;
    }

    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache");
    res.setHeader("Connection", "keep-alive");
    res.flushHeaders?.();
    res.write(`event: ready\ndata: ${JSON.stringify({ path: targetPath })}\n\n`);

    const parentDir = path.dirname(targetPath);
    const baseLower = path.basename(targetPath).toLowerCase();
    let debounceTimer: ReturnType<typeof setTimeout> | null = null;

    const checkAndEmit = () => {
      if (!targetPath || res.writableEnded || res.destroyed) return;
      try {
        const st = fs.statSync(targetPath);
        if (!st.isFile()) return;
        const sig = `${st.size}-${Math.trunc(st.mtimeMs)}`;
        if (sig !== lastSig) {
          lastSig = sig;
          res.write(
            `event: changed\ndata: ${JSON.stringify({ mtimeMs: Math.trunc(st.mtimeMs), size: st.size })}\n\n`
          );
        }
      } catch {
        // file may be mid-write/rename; next event will catch it
      }
    };

    const onDirChange = (filename: string | null) => {
      if (filename && filename.toLowerCase() !== baseLower) return;
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(checkAndEmit, 220);
    };
    const unsubscribeDir = subscribeSharedDirWatcher(parentDir, onDirChange);

    const heartbeat = setInterval(() => {
      if (!res.writableEnded && !res.destroyed) {
        res.write(": ping\n\n");
      }
    }, 25_000);

    req.on("close", () => {
      if (debounceTimer) clearTimeout(debounceTimer);
      clearInterval(heartbeat);
      unsubscribeDir();
    });
  });

  // Lightweight OS process & server resource metrics (cached 1.5s, <1% CPU overhead)
  let lastCpuUsage = process.cpuUsage();
  let lastCpuWallMs = Date.now();
  let cachedMetricsPayload: { atMs: number; payload: Record<string, unknown> } | null = null;
  const trackedChildPids = new Set<number>();

  app.get("/api/hermes/system-metrics", async (_req, res) => {
    const now = Date.now();
    if (cachedMetricsPayload && now - cachedMetricsPayload.atMs < 1500) {
      res.json(cachedMetricsPayload.payload);
      return;
    }

    const wallDeltaMs = Math.max(1, now - lastCpuWallMs);
    const cpuDelta = process.cpuUsage(lastCpuUsage);
    lastCpuUsage = process.cpuUsage();
    lastCpuWallMs = now;
    const serverCpuPct = Math.round(((cpuDelta.user + cpuDelta.system) / 1000 / wallDeltaMs) * 1000) / 10;
    const mem = process.memoryUsage();

    const processes: Array<{ pid: number; ppid: number; cpuPercent: number; rssBytes: number; command: string }> = [];
    if (process.platform !== "win32") {
      await new Promise<void>((resolve) => {
        execFile(
          "ps",
          ["-eo", "pid=,ppid=,pcpu=,rss=,comm="],
          { timeout: 1200, maxBuffer: 512 * 1024 },
          (err, stdout) => {
            if (!err && stdout) {
              for (const line of stdout.split(/\r?\n/)) {
                const m = line.trim().match(/^(\d+)\s+(\d+)\s+([\d.]+)\s+(\d+)\s+(.+)$/);
                if (!m) continue;
                processes.push({
                  pid: Number(m[1]),
                  ppid: Number(m[2]),
                  cpuPercent: Number(m[3]),
                  rssBytes: Number(m[4]) * 1024,
                  command: m[5].trim(),
                });
              }
            }
            resolve();
          }
        );
      });
    }

    const directChildren = processes.filter((p) => p.ppid === process.pid && p.command !== "ps");
    for (const ch of directChildren) trackedChildPids.add(ch.pid);
    const taskRoots = directChildren.map((ch) => ({
      pid: ch.pid,
      label: ch.command.slice(0, 32) || `proc-${ch.pid}`,
    }));

    const payload = {
      ok: true,
      sampledAtMs: now,
      server: {
        pid: process.pid,
        cpuPercent: Math.min(100 * Math.max(1, os.cpus().length), Math.max(0, serverCpuPct)),
        rssBytes: mem.rss,
        command: "node server.ts",
        childCount: directChildren.length + 1,
      },
      processes,
      tasks: taskRoots,
      activeDirWatchers: sharedDirWatchers.size,
    };
    cachedMetricsPayload = { atMs: now, payload };
    res.json(payload);
  });

  app.post("/api/hermes/system-metrics/stop", express.json(), (req, res) => {
    const pid = Number((req.body as { pid?: unknown } | undefined)?.pid);
    if (!Number.isInteger(pid) || pid <= 1 || pid === process.pid) {
      res.status(400).json({ ok: false, error: "Invalid target PID" });
      return;
    }
    if (!trackedChildPids.has(pid)) {
      res.status(403).json({ ok: false, error: "Refusing to stop untracked process" });
      return;
    }
    try {
      process.kill(pid, "SIGTERM");
      trackedChildPids.delete(pid);
      res.json({ ok: true, pid });
    } catch (err) {
      res.status(404).json({
        ok: false,
        error: err instanceof Error ? err.message : "Process not found",
      });
    }
  });

  app.get("/api/hermes/asset-dir", (req, res) => {
    const rawDir = typeof req.query.dir === "string" ? req.query.dir.trim() : "";
    if (rawDir.includes("\0")) {
      res.status(400).json({ error: "Invalid directory path" });
      return;
    }

    const normalized = rawDir ? resolveLocalFilesystemPath(rawDir) : process.cwd();
    const targetDir = path.isAbsolute(normalized)
      ? path.resolve(normalized)
      : path.resolve(process.cwd(), normalized);

    let dirStat: fs.Stats;
    try {
      dirStat = fs.statSync(targetDir);
      if (!dirStat.isDirectory()) {
        res.status(400).json({ error: "Path is not a directory" });
        return;
      }
    } catch {
      res.status(404).json({ error: "Directory not found" });
      return;
    }

    const SKIP_DIRS = new Set([
      "node_modules",
      ".git",
      "dist",
      "build",
      "target",
      ".next",
      ".vite",
      "__pycache__",
    ]);
    const MAX_FILES = 200;
    const MAX_DEPTH = 2;
    const files: Array<{
      name: string;
      path: string;
      relativePath: string;
      ext: string;
      kind: "3d" | "image" | "audio" | "video";
      sizeBytes: number;
      mtimeMs: number;
      previewUrl: string;
    }> = [];

    const walk = (dir: string, depth: number) => {
      if (files.length >= MAX_FILES || depth > MAX_DEPTH) return;
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const ent of entries) {
        if (files.length >= MAX_FILES) break;
        if (ent.name.startsWith(".")) continue;
        const full = path.join(dir, ent.name);
        if (ent.isDirectory()) {
          if (!SKIP_DIRS.has(ent.name)) {
            walk(full, depth + 1);
          }
          continue;
        }
        if (!ent.isFile()) continue;
        const ext = path.extname(ent.name).toLowerCase();
        const kind = classifyLocalAssetKind(ext);
        if (!kind) continue;
        try {
          const st = fs.statSync(full);
          if (st.size > MAX_LOCAL_ASSET_BYTES) continue;
          const endpoint = kind === "image" ? "/api/hermes/local-image" : "/api/hermes/local-asset";
          files.push({
            name: ent.name,
            path: full,
            relativePath: path.relative(targetDir, full).replace(/\\/g, "/"),
            ext,
            kind,
            sizeBytes: st.size,
            mtimeMs: Math.trunc(st.mtimeMs),
            previewUrl: `${endpoint}?path=${encodeURIComponent(full)}`,
          });
        } catch {
          // skip unreadable file
        }
      }
    };

    walk(targetDir, 0);
    files.sort((a, b) => {
      if (a.kind === "3d" && b.kind !== "3d") return -1;
      if (a.kind !== "3d" && b.kind === "3d") return 1;
      return b.mtimeMs - a.mtimeMs;
    });

    res.json({
      ok: true,
      dir: targetDir,
      files,
      truncated: files.length >= MAX_FILES,
    });
  });

  const UPLOAD_MIME_TO_EXT: Record<string, string> = {
    "image/png": ".png",
    "image/jpeg": ".jpg",
    "image/jpg": ".jpg",
    "image/webp": ".webp",
    "image/gif": ".gif",
    "image/avif": ".avif",
    "image/bmp": ".bmp",
    "model/gltf-binary": ".glb",
    "model/gltf+json": ".gltf",
    "model/stl": ".stl",
    "application/octet-stream": ".glb",
    "audio/wav": ".wav",
    "audio/x-wav": ".wav",
    "audio/mpeg": ".mp3",
    "audio/ogg": ".ogg",
    "audio/flac": ".flac",
    "audio/mp4": ".m4a",
    "video/mp4": ".mp4",
    "video/webm": ".webm",
    "video/quicktime": ".mov",
  };
  const MAX_UPLOAD_ASSET_BYTES = 50 * 1024 * 1024;

  app.post("/api/hermes/uploads", express.json({ limit: "70mb" }), (req, res) => {
    const body = (req.body || {}) as {
      filename?: string;
      mimeType?: string;
      dataBase64?: string;
    };
    const rawData = typeof body.dataBase64 === "string" ? body.dataBase64.trim() : "";
    if (!rawData) {
      res.status(400).json({ error: "Missing asset payload" });
      return;
    }

    let mimeType = typeof body.mimeType === "string" ? body.mimeType.toLowerCase().trim() : "";
    let b64 = rawData;
    const dataUriMatch = /^data:([a-z0-9+./-]+);base64,(.+)$/i.exec(rawData);
    if (dataUriMatch) {
      mimeType = dataUriMatch[1].toLowerCase();
      b64 = dataUriMatch[2];
    }

    const rawName = typeof body.filename === "string" ? path.basename(body.filename) : "";
    const extFromName = path.extname(rawName).toLowerCase();
    const extFromMime = UPLOAD_MIME_TO_EXT[mimeType];
    const allowedFromName =
      extFromName && LOCAL_ASSET_MIME[extFromName] && extFromName !== ".svg" && extFromName !== ".bin"
        ? extFromName
        : "";
    const ext = allowedFromName || extFromMime || "";
    if (!ext) {
      res.status(415).json({ error: "Unsupported asset format" });
      return;
    }

    const buffer = Buffer.from(b64, "base64");
    if (buffer.length === 0 || buffer.length > MAX_UPLOAD_ASSET_BYTES) {
      res.status(413).json({ error: "Asset must be between 1 byte and 50 MB" });
      return;
    }

    const stem = (rawName ? rawName.slice(0, rawName.length - extFromName.length) : "asset")
      .replace(/[^a-zA-Z0-9._-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48) || "asset";
    const stamp = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const finalName = `${stem}-${stamp}${ext}`;
    const uploadsDir = path.join(os.homedir(), ".hermes", "uploads");

    try {
      fs.mkdirSync(uploadsDir, { recursive: true });
      const savedPath = path.join(uploadsDir, finalName);
      fs.writeFileSync(savedPath, buffer);
      const kind = classifyLocalAssetKind(ext) || "image";
      const endpoint = kind === "image" ? "/api/hermes/local-image" : "/api/hermes/local-asset";
      res.status(201).json({
        ok: true,
        path: savedPath,
        filename: rawName || finalName,
        kind,
        previewUrl: `${endpoint}?path=${encodeURIComponent(savedPath)}`,
      });
    } catch (err) {
      res.status(500).json({ error: (err as Error)?.message || "Failed to save asset" });
    }
  });

  app.get("/api/health", (_req, res) => {
    const cfg = getGatewayConfig();
    const hasDeepgramKey = Boolean(getConfiguredDeepgramKey());
    res.json({
      ok: true,
      bootId: BOOT_ID,
      appVersion: readPackageVersion(__dirname),
      hasDeepgramKey,
      hermesApiUrl: cfg.baseUrl,
      hermesProfile: cfg.profile,
      routePrefix: cfg.routePrefix,
      ttsProvider: hasDeepgramKey ? "deepgram" : "browser",
    });
  });

  app.get("/api/hermes/gateway", async (req, res) => {
    const profileParam = typeof req.query.profile === "string" ? req.query.profile : undefined;
    const status = await probeHermesGateway(profileParam);
    res.json(status);
  });

  app.get("/api/hermes/profiles", async (req, res) => {
    const refresh = req.query.refresh === "1" || req.query.refresh === "true";
    const runtimes = listAllProfileRuntimes();
    const defaultProfileId = getGatewayConfig().profile;

    if (refresh) {
      await Promise.all(runtimes.map((rt) => probeHermesGateway(rt.id).catch(() => null)));
    } else if (!cachedGatewayStatusByProfile.has(defaultProfileId)) {
      await probeHermesGateway(defaultProfileId).catch(() => null);
    }

    const profiles = runtimes.map((rt) =>
      toRedactedProfileSummary(rt, cachedGatewayStatusByProfile.get(rt.id))
    );
    res.json({ defaultProfileId, profiles });
  });

  app.post("/api/hermes/profiles", async (req, res) => {
    const { id: rawId, label, mode, baseUrl, apiKey, description } = (req.body ?? {}) as {
      id?: string;
      label?: string;
      mode?: HermesProfileMode;
      baseUrl?: string;
      apiKey?: string;
      description?: string;
    };

    if (!isValidCustomProfileSlug(rawId)) {
      res.status(400).json({
        error:
          'Enter a valid profile slug (lowercase letters, digits, "-" or "_", not "default" or reserved path).',
      });
      return;
    }

    const cleanId = normalizeProfileId(rawId);
    const resolvedMode: HermesProfileMode = mode === "standalone" ? "standalone" : "multiplexed";
    if (resolvedMode === "standalone" && !isValidHttpUrl(baseUrl)) {
      res.status(400).json({
        error: "Standalone profile requires a valid http:// or https:// gateway URL (e.g. http://127.0.0.1:8643).",
      });
      return;
    }

    const existing = customProfileDefs.get(cleanId);
    customProfileDefs.set(cleanId, {
      id: cleanId,
      label: label?.trim() || cleanId,
      mode: resolvedMode,
      baseUrl: resolvedMode === "standalone" ? normalizeBaseUrl(baseUrl) : undefined,
      apiKey: typeof apiKey === "string" && apiKey.trim() ? apiKey.trim() : existing?.apiKey,
      source: "custom",
      description: description?.trim() || existing?.description,
    });
    try {
      customProfilesStore.writeProfiles(Array.from(customProfileDefs.values()));
    } catch {
      // keep in-memory profile even if disk vault is read-only
    }

    const status = await probeHermesGateway(cleanId);
    const runtimes = listAllProfileRuntimes();
    const defaultProfileId = getGatewayConfig().profile;
    const profiles = runtimes.map((rt) =>
      toRedactedProfileSummary(rt, cachedGatewayStatusByProfile.get(rt.id))
    );
    const saved = profiles.find((p) => p.id === cleanId);

    res.status(200).json({
      ok: true,
      defaultProfileId,
      profile: saved,
      status,
      profiles,
    });
  });

  app.delete("/api/hermes/profiles/:profileId", (req, res) => {
    const targetId = normalizeProfileId(req.params.profileId);
    const primaryProfile = getGatewayConfig().profile;
    if (targetId === "default" || targetId === primaryProfile) {
      res.status(400).json({ error: `Cannot delete primary profile "${targetId}".` });
      return;
    }
    const existed = customProfileDefs.delete(targetId);
    if (existed) {
      try {
        customProfilesStore.writeProfiles(Array.from(customProfileDefs.values()));
      } catch {
        // non-fatal if disk vault is read-only
      }
    }
    cachedCapabilitiesByProfile.delete(targetId);
    cachedGatewayStatusByProfile.delete(targetId);

    const runtimes = listAllProfileRuntimes();
    const profiles = runtimes.map((rt) =>
      toRedactedProfileSummary(rt, cachedGatewayStatusByProfile.get(rt.id))
    );
    res.status(200).json({
      ok: true,
      removed: existed,
      defaultProfileId: primaryProfile,
      profiles,
    });
  });

  app.get("/api/hermes/context", async (req, res) => {
    const profileParam = typeof req.query.profile === "string" ? req.query.profile : undefined;
    const ctx = await fetchGatewayContext(profileParam);
    res.json(ctx);
  });

  app.get("/api/hermes/model-info", async (req, res) => {
    const profileParam = typeof req.query.profile === "string" ? req.query.profile : undefined;
    const requestedModel = typeof req.query.model === "string" ? req.query.model.trim() : "";
    const channelIdParam = typeof req.query.channelId === "string" ? req.query.channelId.trim() : "";
    const forceRefresh = req.query.refresh === "1" || req.query.refresh === "true";
    const now = Date.now();

    const localCfg = readHermesLocalModelConfig();
    const [status, liveCatalog] = await Promise.all([
      probeHermesGateway(profileParam),
      fetchLiveModelCatalog(forceRefresh),
    ]);

    const gatewaySpecs: ModelInfoSpec[] = [];
    if (status.connected) {
      const [optRes, modelsRes] = await Promise.all([
        fetchHermesGateway("/api/model/options", { method: "GET" }, 1800, undefined, status.profile).catch(
          () => null
        ),
        fetchHermesGateway("/v1/models", { method: "GET" }, 1500, undefined, status.profile).catch(
          () => null
        ),
      ]);
      if (optRes?.ok) {
        const parsed = parseExternalModelCatalog(await optRes.json().catch(() => null), "gateway", now);
        gatewaySpecs.push(...parsed);
      }
      if (modelsRes?.ok) {
        const parsed = parseExternalModelCatalog(await modelsRes.json().catch(() => null), "gateway", now);
        gatewaySpecs.push(...parsed);
      }
    }

    const effectiveModelId =
      requestedModel ||
      (status.activeModel && status.activeModel !== "hermes-agent" ? status.activeModel : "") ||
      localCfg.modelId ||
      status.activeModel ||
      "hermes-agent";

    const activeModel = resolveModelInfoSpec({
      modelId: effectiveModelId,
      providerHint: status.activeProvider,
      gatewaySpecs,
      liveCatalogSpecs: liveCatalog.specs,
      configContextWindow: localCfg.contextWindow,
      fetchedAtMs: now,
    });

    // Build a concise deduplicated list of available models (gateway models + curated popular specs resolved via live catalog)
    const candidateIds: string[] = [
      activeModel.id,
      ...status.models.slice(0, 12),
      "nousresearch/hermes-4-70b",
      "anthropic/claude-sonnet-4",
      "openai/gpt-4.1",
      "openai/gpt-4o",
      "google/gemini-2.5-pro",
      "deepseek/deepseek-r1",
    ];
    const seen = new Set<string>();
    const availableModels: ModelInfoSpec[] = [];
    for (const cid of candidateIds) {
      const key = cid.trim().toLowerCase();
      if (!key || seen.has(key)) continue;
      seen.add(key);
      availableModels.push(
        resolveModelInfoSpec({
          modelId: cid,
          gatewaySpecs,
          liveCatalogSpecs: liveCatalog.specs,
          fetchedAtMs: now,
        })
      );
      if (availableModels.length >= 10) break;
    }

    const normalizedChannel = channelIdParam ? normalizeChannelKey(channelIdParam) : "";
    const lastReportedUsage = normalizedChannel ? lastUsageByChannel.get(normalizedChannel) ?? null : null;

    const payload: ModelInfoResponse = {
      activeModel,
      availableModels:
        availableModels.length > 0
          ? availableModels
          : VERIFIED_MODEL_SPECS.slice(0, 6).map((s) => ({
              ...s,
              metadataSource: "catalog" as const,
              fetchedAtMs: now,
            })),
      gatewayConnected: status.connected,
      liveCatalogFetched: liveCatalog.liveFetched,
      compactionThresholdRatio: localCfg.compactionThresholdRatio,
      lastReportedUsage,
      fetchedAtMs: now,
    };

    res.json(payload);
  });

  app.get("/api/hermes/skills", async (req, res) => {
    const profileParam = typeof req.query.profile === "string" ? req.query.profile : undefined;
    try {
      const r = await fetchHermesGateway("/v1/skills", { method: "GET" }, 2500, undefined, profileParam);
      if (!r.ok) {
        const err = await readGatewayErrorBody(r);
        res.status(r.status).json({ error: err.message, skills: [] });
        return;
      }
      res.json({ skills: mapGatewaySkills(await r.json().catch(() => null)) });
    } catch (err) {
      res.status(503).json({
        error: err instanceof Error ? err.message : "Gateway unreachable",
        skills: [],
      });
    }
  });

  // -------------------------------------------------------------------------
  // TypeSafe AI Jev × DevvGwardo/uniichat-recall Hermes Skill & Proxy Routes
  // -------------------------------------------------------------------------
  const REPO_JEV_SKILL_PATH = path.join(
    __dirname,
    "skills",
    "hermes",
    "uniichat-recall-jev",
    "SKILL.md"
  );

  function resolveLocalHermesSkillInstallPath(): string {
    const hermesHomeRoot = process.env.HERMES_HOME_ROOT || path.join(os.homedir(), ".hermes");
    return path.join(hermesHomeRoot, "skills", "memory", "uniichat-recall-jev", "SKILL.md");
  }

  app.get("/api/hermes/jev/skill", (_req, res) => {
    try {
      const markdown = fs.existsSync(REPO_JEV_SKILL_PATH)
        ? fs.readFileSync(REPO_JEV_SKILL_PATH, "utf8")
        : "";
      const installedPath = resolveLocalHermesSkillInstallPath();
      const isInstalledLocally = fs.existsSync(installedPath);
      const liveJevConfigured = Boolean(process.env.TYPESAFE_API_KEY?.trim());
      const jevModel = process.env.TYPESAFE_JEV_MODEL?.trim() || JEV_CONTEXT_LIMITS.defaultModel;
      res.json({
        skillName: "uniichat-recall-jev",
        repoPath: "skills/hermes/uniichat-recall-jev/SKILL.md",
        installedPath,
        isInstalledLocally,
        liveJevConfigured,
        jevModel,
        endpoint: process.env.TYPESAFE_API_URL?.trim() || JEV_CONTEXT_LIMITS.endpoint,
        markdown,
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : "Failed to load Hermes skill file",
      });
    }
  });

  app.post("/api/hermes/jev/skill/install", (_req, res) => {
    try {
      if (!fs.existsSync(REPO_JEV_SKILL_PATH)) {
        res.status(404).json({ error: "Bundled uniichat-recall-jev SKILL.md not found." });
        return;
      }
      const markdown = fs.readFileSync(REPO_JEV_SKILL_PATH, "utf8");
      const targetPath = resolveLocalHermesSkillInstallPath();
      fs.mkdirSync(path.dirname(targetPath), { recursive: true });
      fs.writeFileSync(targetPath, markdown, "utf8");
      res.json({
        installed: true,
        skillName: "uniichat-recall-jev",
        installedPath: targetPath,
      });
    } catch (err) {
      res.status(500).json({
        installed: false,
        error: err instanceof Error ? err.message : "Unable to write skill into ~/.hermes/skills",
      });
    }
  });


  app.post("/api/hermes/jev/evaluate", async (req, res) => {
    const startedAt = Date.now();
    try {
      const body = (req.body && typeof req.body === "object" ? req.body : {}) as Record<string, unknown>;
      const sessionId =
        typeof body.sessionId === "string" && body.sessionId.trim()
          ? body.sessionId.trim().slice(0, 120)
          : "active-session";
      const rawMode = typeof body.mode === "string" ? body.mode : "coverage-rerank";
      const mode: UniichatRetrievalMode =
        rawMode === "coverage-rerank" ||
        rawMode === "keyword-first-pass" ||
        rawMode === "bm25-only" ||
        rawMode === "original-hermes"
          ? rawMode
          : "coverage-rerank";
      const queryExpansion = body.queryExpansion !== false;
      const resetThreshold =
        typeof body.resetThreshold === "number" && Number.isFinite(body.resetThreshold)
          ? Math.max(0.55, Math.min(0.92, body.resetThreshold))
          : 0.78;
      const simulatedTurnOffset =
        typeof body.simulatedTurnOffset === "number" && Number.isFinite(body.simulatedTurnOffset)
          ? Math.max(0, Math.min(40, Math.round(body.simulatedTurnOffset)))
          : 0;

      const rawEntries = Array.isArray(body.entries) ? body.entries : [];
      const sanitizedEntries = rawEntries.slice(-80).map((item, idx) => {
        const rec = item && typeof item === "object" ? (item as Record<string, unknown>) : {};
        const role: "user" | "hermes" | "command" | "activity" =
          rec.role === "user" || rec.role === "hermes" || rec.role === "command" || rec.role === "activity"
            ? rec.role
            : "user";
        return {
          id: typeof rec.id === "string" ? rec.id : `e-${idx}`,
          role,
          text: typeof rec.text === "string" ? rec.text.slice(0, 2400) : "",
          timestamp: typeof rec.timestamp === "string" ? rec.timestamp : "",
        };
      });

      const baseSnapshot = analyzeSessionEntries(sanitizedEntries);
      const snapshot =
        simulatedTurnOffset > 0
          ? {
              ...baseSnapshot,
              turnCount: baseSnapshot.turnCount + simulatedTurnOffset,
              estimatedTokens:
                baseSnapshot.estimatedTokens + simulatedTurnOffset * baseSnapshot.avgTokensPerTurn,
              topicDriftRatio: Math.min(0.88, Math.max(0.12, baseSnapshot.topicDriftRatio + simulatedTurnOffset * 0.016)),
            }
          : baseSnapshot;

      const apiKey = process.env.TYPESAFE_API_KEY?.trim();
      const apiUrl = process.env.TYPESAFE_API_URL?.trim() || JEV_CONTEXT_LIMITS.endpoint;
      const jevModel = process.env.TYPESAFE_JEV_MODEL?.trim() || JEV_CONTEXT_LIMITS.defaultModel;

      if (apiKey) {
        const payload = buildTypeSafeJevRequestPayload({
          sessionId,
          mode,
          queryExpansion,
          resetThreshold,
          snapshot,
          model: jevModel,
        });
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 8000);
        try {
          const upstream = await fetch(apiUrl, {
            method: "POST",
            headers: {
              Authorization: `Bearer ${apiKey}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify(payload),
            signal: controller.signal,
          });
          clearTimeout(timer);
          if (upstream.ok) {
            const json = await upstream.json().catch(() => null);
            const parsed = parseTypeSafeJevResponse(json, Date.now() - startedAt, jevModel);
            if (parsed) {
              res.json({ evaluation: parsed, liveJevConfigured: true });
              return;
            }
          }
          const errText = await upstream.text().catch(() => "");
          const fallback = buildCalibratedBaselineEvaluation({
            mode,
            queryExpansion,
            resetThreshold,
            snapshot,
          });
          fallback.note = `TypeSafe Jev API returned HTTP ${upstream.status}${errText ? ` (${errText.slice(0, 80)})` : ""} · fell back to benchmark curve`;
          res.json({ evaluation: fallback, liveJevConfigured: true });
          return;
        } catch (err) {
          clearTimeout(timer);
          const fallback = buildCalibratedBaselineEvaluation({
            mode,
            queryExpansion,
            resetThreshold,
            snapshot,
          });
          fallback.note = `TypeSafe Jev unreachable (${err instanceof Error ? err.message : "network error"}) · using benchmark curve`;
          res.json({ evaluation: fallback, liveJevConfigured: true });
          return;
        }
      }

      const evaluation = buildCalibratedBaselineEvaluation({
        mode,
        queryExpansion,
        resetThreshold,
        snapshot,
      });
      res.json({ evaluation, liveJevConfigured: false });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : "Evaluation failed",
      });
    }
  });

  app.get("/api/hermes/toolsets", async (req, res) => {
    const profileParam = typeof req.query.profile === "string" ? req.query.profile : undefined;
    try {
      const r = await fetchHermesGateway("/v1/toolsets", { method: "GET" }, 2500, undefined, profileParam);
      if (!r.ok) {
        const err = await readGatewayErrorBody(r);
        res.status(r.status).json({ error: err.message, toolsets: [] });
        return;
      }
      res.json({ toolsets: mapGatewayToolsets(await r.json().catch(() => null)) });
    } catch (err) {
      res.status(503).json({
        error: err instanceof Error ? err.message : "Gateway unreachable",
        toolsets: [],
      });
    }
  });

  // -------------------------------------------------------------------------
  // Jobs API (/api/jobs -> /api/hermes/jobs*)
  // -------------------------------------------------------------------------
  app.get("/api/hermes/jobs", async (req, res) => {
    const profileParam = typeof req.query.profile === "string" ? req.query.profile : undefined;
    try {
      const r = await fetchHermesGateway("/api/jobs", { method: "GET" }, 2500, undefined, profileParam);
      if (!r.ok) {
        const err = await readGatewayErrorBody(r);
        res.status(r.status).json({ error: err.message, jobs: [] });
        return;
      }
      res.json({ jobs: mapGatewayJobs(await r.json().catch(() => null)) });
    } catch (err) {
      res.status(503).json({
        error: err instanceof Error ? err.message : "Gateway unreachable",
        jobs: [],
      });
    }
  });

  app.post("/api/hermes/jobs", async (req, res) => {
    const profileParam = typeof req.query.profile === "string" ? req.query.profile : undefined;
    try {
      const r = await fetchHermesGateway(
        "/api/jobs",
        { method: "POST", body: JSON.stringify(req.body ?? {}) },
        4000,
        undefined,
        profileParam
      );
      const body = await r.json().catch(() => ({}));
      res.status(r.status).json(body);
    } catch (err) {
      res.status(503).json({ error: err instanceof Error ? err.message : "Gateway unreachable" });
    }
  });

  app.patch("/api/hermes/jobs/:jobId", async (req, res) => {
    const profileParam = typeof req.query.profile === "string" ? req.query.profile : undefined;
    try {
      const r = await fetchHermesGateway(
        `/api/jobs/${encodeURIComponent(req.params.jobId)}`,
        { method: "PATCH", body: JSON.stringify(req.body ?? {}) },
        4000,
        undefined,
        profileParam
      );
      const body = await r.json().catch(() => ({}));
      res.status(r.status).json(body);
    } catch (err) {
      res.status(503).json({ error: err instanceof Error ? err.message : "Gateway unreachable" });
    }
  });

  app.delete("/api/hermes/jobs/:jobId", async (req, res) => {
    const profileParam = typeof req.query.profile === "string" ? req.query.profile : undefined;
    try {
      const r = await fetchHermesGateway(
        `/api/jobs/${encodeURIComponent(req.params.jobId)}`,
        { method: "DELETE" },
        4000,
        undefined,
        profileParam
      );
      const body = await r.json().catch(() => ({ ok: r.ok }));
      res.status(r.status).json(body);
    } catch (err) {
      res.status(503).json({ error: err instanceof Error ? err.message : "Gateway unreachable" });
    }
  });

  for (const action of ["pause", "resume", "run"] as const) {
    app.post(`/api/hermes/jobs/:jobId/${action}`, async (req, res) => {
      const profileParam = typeof req.query.profile === "string" ? req.query.profile : undefined;
      try {
        const r = await fetchHermesGateway(
          `/api/jobs/${encodeURIComponent(req.params.jobId)}/${action}`,
          { method: "POST" },
          4000,
          undefined,
          profileParam
        );
        const body = await r.json().catch(() => ({ ok: r.ok }));
        res.status(r.status).json(body);
      } catch (err) {
        res.status(503).json({ error: err instanceof Error ? err.message : "Gateway unreachable" });
      }
    });
  }

  // -------------------------------------------------------------------------
  // State Snapshot & Channel History (backed by real GET /api/sessions)
  // -------------------------------------------------------------------------
  app.get("/api/hermes/state", async (_req, res) => {
    await syncSessionsFromGateway();
    res.status(200).json({
      items,
      pending: pendingCards,
      tasks,
      channels,
      sessions: buildAllSessionSnapshots(),
    });
  });

  app.get("/api/hermes/channels/:channelId/items", async (req, res) => {
    const slug = normalizeChannelKey(req.params.channelId) || "general";
    const channel = channels.find((c) => c.id === slug);
    const localItems = items.filter((it) => (it.channel_id || slug) === slug);

    if (channel && localItems.length === 0) {
      try {
        const msgRes = await fetchHermesGateway(
          `/api/sessions/${encodeURIComponent(channel.session_id)}/messages`,
          { method: "GET" },
          2500,
          undefined,
          channel.profile
        );
        if (msgRes.ok) {
          const gwMessages = mapGatewaySessionMessages(
            await msgRes.json().catch(() => null),
            channel.session_id
          );
          for (const msg of gwMessages) {
            if (msg.reasoning) {
              const reasonItem: HermesItem = {
                id: `${msg.id}-reasoning`,
                kind: "activity",
                created_at: Math.max(0, msg.createdAtMs - 1),
                channel_id: slug,
                text: `Reasoning: ${msg.reasoning}`,
                activity: {
                  run_id: msg.id,
                  status: "done",
                  kind: "reasoning",
                  summary: "Reasoning",
                  detail: msg.reasoning,
                },
              };
              if (!items.some((it) => it.id === reasonItem.id)) items.push(reasonItem);
            }
            const entryItem: HermesItem = {
              id: msg.id,
              kind: msg.role === "user" ? "user" : msg.role === "system" ? "system" : "assistant",
              created_at: msg.createdAtMs,
              channel_id: slug,
              text: msg.text,
            };
            if (!items.some((it) => it.id === entryItem.id)) items.push(entryItem);
          }
        }
      } catch {
        // gateway offline or messages unavailable
      }
    }

    const chItems = items
      .filter((it) => (it.channel_id || slug) === slug)
      .sort((a, b) => a.created_at - b.created_at);
    res.status(200).json({ items: chItems, has_more: false });
  });

  app.post("/api/hermes/channels/:channelId/seen", (_req, res) => {
    res.status(200).json({ ok: true });
  });

  // -------------------------------------------------------------------------
  // Run Submission & Turn Execution
  // -------------------------------------------------------------------------
  app.post("/api/hermes/messages", async (req, res) => {
    const {
      text,
      channel_id = "general",
      name,
      topic,
      session_id,
      session_key,
      persona,
      profile,
      transport_mode,
      idempotency_key,
      model,
      provider,
    } = (req.body ?? {}) as {
      text?: string;
      channel_id?: string;
      name?: string;
      topic?: string;
      session_id?: string;
      session_key?: string;
      persona?: string;
      profile?: string;
      transport_mode?: HermesTransportMode;
      idempotency_key?: string;
      model?: string;
      provider?: string;
    };

    if (!text || typeof text !== "string" || !text.trim()) {
      res.status(400).json({ error: "text is required" });
      return;
    }

    const cleanId = normalizeChannelKey(channel_id) || "session";
    const resolvedSessionId = session_id?.trim() || `hermes-${cleanId}`;
    workspaceSessionIds.add(resolvedSessionId);
    workspaceChannelIds.add(cleanId);
    const channel = upsertLocalChannel({
      channelId: cleanId,
      name,
      sessionId: resolvedSessionId,
      sessionKey: session_key,
      profile,
      topic,
      persona,
      origin: "workspace",
      lastAt: Date.now(),
    });

    const resolvedIdemKey =
      sanitizeSessionKeyHeader(idempotency_key || req.header("idempotency-key")) ||
      createIdempotencyKey("turn");

    const userItem: HermesItem = {
      id: `user-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      kind: "user",
      created_at: Date.now(),
      channel_id: channel.id,
      text,
    };
    items.push(userItem);
    sessionStatusMap.set(channel.id, "thinking");

    // Abort any prior local turn controller on this lane
    activeRunAborts.get(channel.id)?.abort();
    const priorGwRun = activeGatewayRunIds.get(channel.id);
    if (priorGwRun) {
      activeGatewayRunIds.delete(channel.id);
      void fetchHermesGateway(
        `/v1/runs/${encodeURIComponent(priorGwRun)}/stop`,
        { method: "POST" },
        1500,
        undefined,
        channel.profile
      ).catch(() => {});
    }

    for (const prevTask of tasks) {
      if (
        prevTask.channel_id === channel.id &&
        prevTask.id.startsWith("task-turn-") &&
        (prevTask.status === "running" || prevTask.status === "queued" || prevTask.status === "waiting")
      ) {
        const finalizedPrev = finalizeTurnTaskSteps(
          prevTask.steps ?? [],
          "cancelled",
          "Superseded by newer turn"
        );
        prevTask.steps = finalizedPrev.steps;
        prevTask.progress = finalizedPrev.progress;
        prevTask.status = "cancelled";
        prevTask.updated_at = Date.now();
        broadcastEvent({ type: "task", task: prevTask });
      }
    }

    const runController = new AbortController();
    activeRunAborts.set(channel.id, runController);

    const runIdLocal = `run-${Date.now().toString(36)}`;
    const turnStartMs = Date.now();
    const turnTask: HermesTask = {
      id: `task-turn-${runIdLocal}`,
      title: deriveTurnTaskTitle(text, `#${channel.name}`),
      status: "running",
      kind: "In chat",
      background: false,
      session_id: channel.session_id,
      profile: channel.profile || getGatewayConfig().profile,
      channel_id: channel.id,
      progress: "0/1",
      steps: [],
      created_at: turnStartMs,
      updated_at: turnStartMs,
    };
    tasks.push(turnTask);
    if (tasks.length > 200) {
      const evictIdx = tasks.findIndex(
        (t) =>
          t.id.startsWith("task-turn-") &&
          t.status !== "running" &&
          t.status !== "queued" &&
          t.status !== "waiting"
      );
      if (evictIdx >= 0) tasks.splice(evictIdx, 1);
    }

    broadcastEvent({ type: "item", item: userItem });
    broadcastEvent({ type: "task", task: turnTask });
    broadcastEvent({ type: "session", session: buildSessionSnapshot(channel) });
    res.status(200).json({
      item: userItem,
      session: buildSessionSnapshot(channel),
      task: turnTask,
      idempotencyKey: resolvedIdemKey,
    });

    const assistantId = `hermes-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

    void (async () => {
      try {
        const outcome = await executeGatewayTurn(
          {
            message: text,
            channel,
            runIdLocal,
            turnTask,
            transportMode: transport_mode,
            idempotencyKey: resolvedIdemKey,
            abortSignal: runController.signal,
            model,
            provider,
          },
          assistantId
        );

        if (runController.signal.aborted && outcome.outcome !== "cancelled") {
          return;
        }

        const settledAt = Date.now();

        if (outcome.outcome === "admission_conflict") {
          const msg =
            outcome.error || "Idempotency key admission conflict (409 admission_conflict).";
          const finalized = finalizeTurnTaskSteps(turnTask.steps ?? [], "failed", msg);
          turnTask.steps = finalized.steps;
          turnTask.progress = finalized.progress;
          turnTask.status = "failed";
          turnTask.error_code = "admission_conflict";
          turnTask.updated_at = settledAt;
          sessionStatusMap.set(channel.id, "idle");
          const errItem: HermesItem = {
            id: assistantId,
            kind: "activity",
            created_at: settledAt,
            channel_id: channel.id,
            run_id: runIdLocal,
            error_code: "admission_conflict",
            terminal_outcome: "admission_conflict",
            text: msg,
            activity: { run_id: runIdLocal, status: "error", kind: "status", error: msg },
          };
          items.push(errItem);
          broadcastEvent({ type: "task", task: turnTask });
          broadcastEvent({ type: "item", item: errItem });
          broadcastEvent({ type: "session", session: buildSessionSnapshot(channel) });
          return;
        }

        if (outcome.outcome === "cancelled" || outcome.outcome === "interrupted") {
          const label =
            outcome.outcome === "interrupted"
              ? outcome.error || "Gateway shutdown interrupted the run."
              : "Turn cancelled";
          const finalized = finalizeTurnTaskSteps(turnTask.steps ?? [], "cancelled", label);
          turnTask.steps = finalized.steps;
          turnTask.progress = finalized.progress;
          turnTask.status = "cancelled";
          turnTask.error_code = outcome.errorCode || outcome.outcome;
          turnTask.result = outcome.reply ? outcome.reply.slice(0, 200) : label;
          turnTask.updated_at = settledAt;
          sessionStatusMap.set(channel.id, "idle");

          const existing = items.find((it) => it.id === assistantId);
          if (existing) {
            existing.streaming = false;
            existing.terminal_outcome = outcome.outcome;
            existing.text = outcome.reply
              ? `${outcome.reply}\n\n[${label}]`
              : `[${label}]`;
            existing.updated_at = settledAt;
            broadcastEvent({ type: "item", item: existing });
          } else {
            const actItem: HermesItem = {
              id: assistantId,
              kind: "activity",
              created_at: settledAt,
              channel_id: channel.id,
              run_id: runIdLocal,
              terminal_outcome: outcome.outcome,
              text: label,
              activity: { run_id: runIdLocal, status: "cancelled", kind: "status", summary: label },
            };
            items.push(actItem);
            broadcastEvent({ type: "item", item: actItem });
          }
          broadcastEvent({ type: "task", task: turnTask });
          broadcastEvent({ type: "session", session: buildSessionSnapshot(channel) });
          return;
        }

        if (outcome.outcome === "failed") {
          const errText = outcome.error || "Gateway turn failed";
          const finalized = finalizeTurnTaskSteps(
            turnTask.steps ?? [],
            "failed",
            errText.slice(0, 140)
          );
          turnTask.steps = finalized.steps;
          turnTask.progress = finalized.progress;
          turnTask.status = "failed";
          turnTask.error_code = outcome.errorCode;
          turnTask.updated_at = settledAt;
          sessionStatusMap.set(channel.id, "idle");

          const existing = items.find((it) => it.id === assistantId);
          if (existing) {
            existing.streaming = false;
            existing.terminal_outcome = "failed";
            existing.updated_at = settledAt;
            broadcastEvent({ type: "item", item: existing });
          }
          const errItem: HermesItem = {
            id: `${assistantId}-err`,
            kind: "activity",
            created_at: settledAt,
            channel_id: channel.id,
            run_id: runIdLocal,
            error_code: outcome.errorCode,
            terminal_outcome: "failed",
            text: errText,
            activity: { run_id: runIdLocal, status: "error", kind: "status", error: errText },
          };
          items.push(errItem);
          broadcastEvent({ type: "task", task: turnTask });
          broadcastEvent({ type: "item", item: errItem });
          broadcastEvent({ type: "session", session: buildSessionSnapshot(channel) });
          return;
        }

        // Completed or iteration_budget_exhausted (partial usable wrap-up answer)
        const isBudgetExhausted = outcome.outcome === "iteration_budget_exhausted";
        const replyText = outcome.reply;

        if (replyText) {
          let maxRunActivityTs = 0;
          for (const it of items) {
            if (it.kind === "activity" && it.run_id === runIdLocal) {
              const ts = Math.max(it.created_at || 0, it.updated_at || 0);
              if (ts > maxRunActivityTs) maxRunActivityTs = ts;
            }
          }
          const existingPlaceholder = items.find((it) => it.id === assistantId);
          const finalAssistant: HermesItem = existingPlaceholder ?? {
            id: assistantId,
            kind: "assistant",
            created_at: Math.max(settledAt, maxRunActivityTs + 1),
            channel_id: channel.id,
            run_id: runIdLocal,
          };
          if (finalAssistant.created_at <= maxRunActivityTs) {
            finalAssistant.created_at = Math.max(settledAt, maxRunActivityTs + 1);
          }
          finalAssistant.streaming = false;
          finalAssistant.text = replyText;
          finalAssistant.error_code = outcome.errorCode;
          finalAssistant.terminal_outcome = outcome.outcome;
          finalAssistant.updated_at = settledAt;
          if (!existingPlaceholder) {
            items.push(finalAssistant);
          }
          broadcastEvent({ type: "item", item: finalAssistant });
        } else {
          const noteItem: HermesItem = {
            id: assistantId,
            kind: "activity",
            created_at: settledAt,
            channel_id: channel.id,
            run_id: runIdLocal,
            terminal_outcome: outcome.outcome,
            text: "Run completed without text output",
            activity: {
              run_id: runIdLocal,
              status: "done",
              kind: "status",
              summary: "Run completed without text output",
            },
          };
          items.push(noteItem);
          broadcastEvent({ type: "item", item: noteItem });
        }

        const finalized = finalizeTurnTaskSteps(
          turnTask.steps ?? [],
          isBudgetExhausted ? "iteration_budget_exhausted" : "done",
          isBudgetExhausted ? "Iteration budget reached" : "Completed response"
        );
        turnTask.steps = finalized.steps;
        turnTask.progress = finalized.progress;
        turnTask.status = "done";
        turnTask.error_code = isBudgetExhausted ? "iteration_budget_exhausted" : undefined;
        turnTask.result = replyText.slice(0, 200);
        turnTask.agent_done_at = settledAt;
        turnTask.updated_at = settledAt;

        sessionStatusMap.set(channel.id, "idle");
        broadcastEvent({ type: "task", task: turnTask });
        broadcastEvent({ type: "session", session: buildSessionSnapshot(channel) });
      } catch (err) {
        sessionStatusMap.set(channel.id, "idle");
        const settledAt = Date.now();
        if (runController.signal.aborted) {
          const finalized = finalizeTurnTaskSteps(
            turnTask.steps ?? [],
            "cancelled",
            "Cancelled by operator"
          );
          turnTask.steps = finalized.steps;
          turnTask.progress = finalized.progress;
          turnTask.status = "cancelled";
          turnTask.updated_at = settledAt;
          broadcastEvent({ type: "task", task: turnTask });

          const existing = items.find((it) => it.id === assistantId);
          if (existing) {
            existing.streaming = false;
            existing.terminal_outcome = "cancelled";
            existing.text = existing.text ? `${existing.text}\n\n[Turn cancelled]` : "[Turn cancelled]";
            broadcastEvent({ type: "item", item: existing });
          } else {
            const stoppedItem: HermesItem = {
              id: assistantId,
              kind: "activity",
              created_at: settledAt,
              channel_id: channel.id,
              run_id: runIdLocal,
              terminal_outcome: "cancelled",
              text: "Turn cancelled",
              activity: {
                run_id: runIdLocal,
                status: "cancelled",
                kind: "status",
                summary: "Turn cancelled",
              },
            };
            items.push(stoppedItem);
            broadcastEvent({ type: "item", item: stoppedItem });
          }
        } else {
          const cfg = getGatewayConfig(channel.profile);
          const errText = `Hermes Gateway offline (${cfg.profile}) at ${cfg.baseUrl}${cfg.routePrefix}: ${
            err instanceof Error ? err.message : String(err)
          }`;
          const finalized = finalizeTurnTaskSteps(
            turnTask.steps ?? [],
            "failed",
            "Gateway unreachable"
          );
          turnTask.steps = finalized.steps;
          turnTask.progress = finalized.progress;
          turnTask.status = "failed";
          turnTask.error_code = "gateway_offline";
          turnTask.updated_at = settledAt;
          broadcastEvent({ type: "task", task: turnTask });

          const errItem: HermesItem = {
            id: assistantId,
            kind: "activity",
            created_at: settledAt,
            channel_id: channel.id,
            run_id: runIdLocal,
            error_code: "gateway_offline",
            terminal_outcome: "failed",
            text: errText,
            activity: { run_id: runIdLocal, status: "error", kind: "status", error: errText },
          };
          items.push(errItem);
          broadcastEvent({ type: "item", item: errItem });
        }
        broadcastEvent({ type: "session", session: buildSessionSnapshot(channel) });
      } finally {
        if (activeRunAborts.get(channel.id) === runController) {
          activeRunAborts.delete(channel.id);
        }
      }
    })();
  });

  // Honest direct chat endpoint (no synthesized offline replies)
  app.post("/api/hermes/chat", async (req, res) => {
    const {
      message,
      channelId = "general",
      sessionId,
      sessionKey,
      profile,
      idempotencyKey,
    } = (req.body ?? {}) as {
      message?: string;
      channelId?: string;
      sessionId?: string;
      sessionKey?: string;
      profile?: string;
      idempotencyKey?: string;
    };
    if (!message || typeof message !== "string") {
      res.status(400).json({ error: "Message is required." });
      return;
    }

    const cfg = getGatewayConfig(profile);
    const resolvedSessionId = sessionId?.trim() || `hermes-${normalizeChannelKey(channelId) || "general"}`;
    const resolvedSessionKey =
      sanitizeSessionKeyHeader(sessionKey) ||
      defaultSessionKeyForChannel(normalizeChannelKey(channelId) || "general");
    const resolvedIdem =
      sanitizeSessionKeyHeader(idempotencyKey || req.header("idempotency-key")) ||
      createIdempotencyKey("chat");

    try {
      const profileStatus = cachedGatewayStatusByProfile.get(cfg.profile);
      const gwRes = await fetchWithConcurrentRetry(() =>
        fetchHermesGateway(
          "/v1/chat/completions",
          {
            method: "POST",
            headers: {
              "Idempotency-Key": resolvedIdem,
              "X-Hermes-Session-Id": resolvedSessionId,
              "X-Hermes-Session-Key": resolvedSessionKey,
              Accept: "application/json",
            },
            body: JSON.stringify({
              model: profileStatus?.activeModel || process.env.API_SERVER_MODEL_NAME || "hermes-agent",
              messages: [{ role: "user", content: message }],
              stream: false,
            }),
          },
          HERMES_CHAT_TIMEOUT_MS,
          undefined,
          cfg.profile
        )
      );

      if (!gwRes.ok) {
        const errInfo = await readGatewayErrorBody(gwRes);
        res.status(gwRes.status).json({
          sourceMode: "gateway-error",
          error: errInfo.message,
          errorCode: errInfo.code,
          sessionId: resolvedSessionId,
        });
        return;
      }

      const parsed = parseChatCompletionsJson(await gwRes.json().catch(() => null));
      if (!parsed || parsed.outcome === "admission_conflict") {
        res.status(parsed?.admissionConflict ? 409 : 502).json({
          sourceMode: "gateway-error",
          error: parsed?.errorMessage || "Invalid gateway response",
          errorCode: parsed?.errorCode,
          sessionId: resolvedSessionId,
        });
        return;
      }

      res.status(200).json({
        reply: parsed.content,
        reasoning: parsed.reasoning,
        outcome: parsed.outcome,
        errorCode: parsed.errorCode,
        sourceMode: "hermes-gateway",
        profile: cfg.profile,
        sessionId: parsed.sessionId || resolvedSessionId,
      });
    } catch (err) {
      res.status(503).json({
        sourceMode: "gateway-offline",
        sessionId: resolvedSessionId,
        error: `Hermes Gateway unreachable (${cfg.profile}) at ${cfg.baseUrl}${cfg.routePrefix}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      });
    }
  });

  // -------------------------------------------------------------------------
  // Run Controls: Stop, Approval, Clarify, Steer, Resolve-Unknown
  // -------------------------------------------------------------------------
  app.post("/api/hermes/sessions/:channelId/abort", async (req, res) => {
    const slug = normalizeChannelKey(req.params.channelId) || "general";
    const ch = channels.find((c) => c.id === slug);
    const gwRunId = activeGatewayRunIds.get(slug);
    let stoppedOnGateway = false;

    if (gwRunId) {
      try {
        const stopRes = await fetchHermesGateway(
          `/v1/runs/${encodeURIComponent(gwRunId)}/stop`,
          { method: "POST" },
          2500,
          undefined,
          ch?.profile || runProfileMap.get(gwRunId)
        );
        stoppedOnGateway = stopRes.ok;
      } catch {
        // fall through to local abort
      }
    }

    const controller = activeRunAborts.get(slug);
    if (controller && !stoppedOnGateway) {
      controller.abort();
      activeRunAborts.delete(slug);
      sessionStatusMap.set(slug, "idle");
      for (const task of tasks) {
        if (
          task.channel_id === slug &&
          task.id.startsWith("task-turn-") &&
          (task.status === "running" || task.status === "queued" || task.status === "waiting")
        ) {
          const finalized = finalizeTurnTaskSteps(
            task.steps ?? [],
            "cancelled",
            "Cancelled by operator"
          );
          task.steps = finalized.steps;
          task.progress = finalized.progress;
          task.status = "cancelled";
          task.updated_at = Date.now();
          broadcastEvent({ type: "task", task });
        }
      }
      const ch = channels.find((c) => c.id === slug);
      if (ch) {
        broadcastEvent({ type: "session", session: buildSessionSnapshot(ch) });
      }
    }
    res.status(200).json({
      ok: true,
      aborted: Boolean(controller || stoppedOnGateway),
      stoppedOnGateway,
      channelId: slug,
    });
  });

  app.post("/api/hermes/runs/:runId/approval", async (req, res) => {
    const { request_id, execution_generation, choice, card_id } = (req.body ?? {}) as {
      request_id?: string;
      execution_generation?: number;
      choice?: "once" | "always" | "deny";
      card_id?: string;
    };
    if (!request_id || typeof execution_generation !== "number" || !choice) {
      res.status(400).json({
        error: "request_id, execution_generation, and choice (once|always|deny) are required",
      });
      return;
    }

    try {
      const targetProfile = runProfileMap.get(req.params.runId);
      const r = await fetchHermesGateway(
        `/v1/runs/${encodeURIComponent(req.params.runId)}/approval`,
        {
          method: "POST",
          body: JSON.stringify({ request_id, execution_generation, choice }),
        },
        4000,
        undefined,
        targetProfile
      );
      const body = await r.json().catch(() => ({}));
      if (!r.ok) {
        res.status(r.status).json(body);
        return;
      }

      const card = pendingCards.find(
        (p) =>
          p.id === card_id ||
          (p.run_id === req.params.runId && p.card?.requestId === request_id)
      );
      if (card?.card) {
        card.card.status = choice === "deny" ? "declined" : "approved";
        card.updated_at = Date.now();
        broadcastEvent({ type: "item", item: card });
      }

      const relatedTask = tasks.find((t) => t.run_id === req.params.runId && t.status === "waiting");
      if (relatedTask && choice !== "deny") {
        relatedTask.status = "running";
        relatedTask.updated_at = Date.now();
        broadcastEvent({ type: "task", task: relatedTask });
      }

      res.status(200).json({ ok: true, result: body, item: card });
    } catch (err) {
      res.status(503).json({
        error: err instanceof Error ? err.message : "Gateway unreachable",
      });
    }
  });

  app.post("/api/hermes/runs/:runId/clarify", async (req, res) => {
    const { request_id, execution_generation, answer, card_id } = (req.body ?? {}) as {
      request_id?: string;
      execution_generation?: number;
      answer?: string;
      card_id?: string;
    };
    if (!request_id || typeof execution_generation !== "number" || typeof answer !== "string") {
      res.status(400).json({
        error: "request_id, execution_generation, and answer are required",
      });
      return;
    }
    try {
      const targetProfile = runProfileMap.get(req.params.runId);
      const r = await fetchHermesGateway(
        `/v1/runs/${encodeURIComponent(req.params.runId)}/clarify`,
        {
          method: "POST",
          body: JSON.stringify({ request_id, execution_generation, answer }),
        },
        4000,
        undefined,
        targetProfile
      );
      const body = await r.json().catch(() => ({}));
      if (!r.ok) {
        res.status(r.status).json(body);
        return;
      }
      const card = pendingCards.find((p) => p.id === card_id || p.run_id === req.params.runId);
      if (card?.card) {
        card.card.status = "approved";
        card.card.draft = answer;
        card.updated_at = Date.now();
        broadcastEvent({ type: "item", item: card });
      }
      res.status(200).json({ ok: true, result: body, item: card });
    } catch (err) {
      res.status(503).json({ error: err instanceof Error ? err.message : "Gateway unreachable" });
    }
  });

  app.post("/api/hermes/runs/:runId/steer", async (req, res) => {
    const { text } = (req.body ?? {}) as { text?: string };
    if (!text || !text.trim()) {
      res.status(400).json({ error: "text is required" });
      return;
    }
    try {
      const targetProfile = runProfileMap.get(req.params.runId);
      const r = await fetchHermesGateway(
        `/v1/runs/${encodeURIComponent(req.params.runId)}/steer`,
        { method: "POST", body: JSON.stringify({ text: text.trim() }) },
        3000,
        undefined,
        targetProfile
      );
      const body = await r.json().catch(() => ({}));
      res.status(r.status).json(body);
    } catch (err) {
      res.status(503).json({ error: err instanceof Error ? err.message : "Gateway unreachable" });
    }
  });

  app.post("/api/hermes/runs/:runId/stop", async (req, res) => {
    try {
      const targetProfile = runProfileMap.get(req.params.runId);
      const r = await fetchHermesGateway(
        `/v1/runs/${encodeURIComponent(req.params.runId)}/stop`,
        { method: "POST" },
        3000,
        undefined,
        targetProfile
      );
      const body = await r.json().catch(() => ({}));
      res.status(r.status).json(body);
    } catch (err) {
      res.status(503).json({ error: err instanceof Error ? err.message : "Gateway unreachable" });
    }
  });

  app.post("/api/hermes/runs/:runId/resolve-unknown", async (req, res) => {
    const { admission_id, execution_generation } = (req.body ?? {}) as {
      admission_id?: string;
      execution_generation?: number;
    };
    if (!admission_id || typeof execution_generation !== "number") {
      res.status(400).json({ error: "admission_id and execution_generation are required" });
      return;
    }
    try {
      const targetProfile = runProfileMap.get(req.params.runId);
      const r = await fetchHermesGateway(
        `/v1/runs/${encodeURIComponent(req.params.runId)}/resolve-unknown`,
        {
          method: "POST",
          body: JSON.stringify({ admission_id, execution_generation }),
        },
        3000,
        undefined,
        targetProfile
      );
      const body = await r.json().catch(() => ({}));
      res.status(r.status).json(body);
    } catch (err) {
      res.status(503).json({ error: err instanceof Error ? err.message : "Gateway unreachable" });
    }
  });

  // -------------------------------------------------------------------------
  // Sessions CRUD synced to Gateway /api/sessions*
  // -------------------------------------------------------------------------
  app.get("/api/hermes/sessions", async (_req, res) => {
    await syncSessionsFromGateway();
    res.status(200).json({ sessions: buildAllSessionSnapshots() });
  });

  app.post("/api/hermes/sessions", async (req, res) => {
    const { channelId, name, sessionId, sessionKey, topic, persona, profile, requireFresh } =
      (req.body ?? {}) as {
        channelId?: string;
        name?: string;
        sessionId?: string;
        sessionKey?: string;
        topic?: string;
        persona?: string;
        profile?: string;
        requireFresh?: boolean;
      };
    const rawKey = channelId || name;
    if (!rawKey || typeof rawKey !== "string") {
      res.status(400).json({ error: "channelId or name is required." });
      return;
    }

    const baseKey = normalizeChannelKey(rawKey) || "session";
    const resolvedKey = requireFresh
      ? (() => {
          const taken = new Set(channels.map((c) => c.id));
          if (!taken.has(baseKey)) return baseKey;
          let n = 2;
          while (taken.has(`${baseKey}-${n}`)) n++;
          return `${baseKey}-${n}`;
        })()
      : baseKey;

    const resolvedProfile =
      profile && profile.trim() ? normalizeProfileId(profile) : getGatewayConfig().profile;

    let resolvedSessionId = sessionId?.trim() || `hermes-${resolvedKey}`;
    const resolvedSessionKey =
      sanitizeSessionKeyHeader(sessionKey) || defaultSessionKeyForChannel(resolvedKey);
    try {
      const createRes = await fetchHermesGateway(
        "/api/sessions",
        {
          method: "POST",
          body: JSON.stringify({
            session_id: resolvedSessionId,
            session_key: resolvedSessionKey,
            title: topic || name || resolvedKey,
          }),
        },
        2500,
        undefined,
        resolvedProfile
      );
      if (createRes.ok) {
        const created = (await createRes.json().catch(() => null)) as {
          session_id?: string;
          id?: string;
        } | null;
        if (created?.session_id) resolvedSessionId = created.session_id;
        else if (created?.id) resolvedSessionId = created.id;
      }
    } catch {
      // keep local session identity if gateway unreachable
    }

    workspaceSessionIds.add(resolvedSessionId);
    workspaceChannelIds.add(resolvedKey);

    const hadChannel = channels.some((c) => c.id === resolvedKey);
    const channel = upsertLocalChannel({
      channelId: resolvedKey,
      name: name || resolvedKey,
      sessionId: resolvedSessionId,
      sessionKey: resolvedSessionKey,
      profile: resolvedProfile,
      topic: topic || name || resolvedKey,
      persona,
      origin: "workspace",
      lastAt: Date.now(),
    });

    const snapshot = buildSessionSnapshot(channel);
    if (!hadChannel) {
      broadcastEvent({ type: "channel", channel });
    }
    broadcastEvent({ type: "session", session: snapshot });
    res.status(200).json({
      resolvedChannelId: channel.id,
      session: snapshot,
      channel,
      item: null,
    });
  });

  app.post("/api/hermes/sessions/:channelId/reset", async (req, res) => {
    const slug = normalizeChannelKey(req.params.channelId) || "general";
    lastUsageByChannel.delete(slug);
    sseUsageLineBuffer.delete(slug);
    const existing = channels.find((c) => c.id === slug);
    const targetProfile = existing?.profile || getGatewayConfig().profile;
    activeRunAborts.get(slug)?.abort();
    const gwRun = activeGatewayRunIds.get(slug);
    if (gwRun) {
      activeGatewayRunIds.delete(slug);
      void fetchHermesGateway(
        `/v1/runs/${encodeURIComponent(gwRun)}/stop`,
        { method: "POST" },
        1500,
        undefined,
        targetProfile
      ).catch(() => {});
    }

    const oldSessionId = existing?.session_id || `hermes-${slug}`;
    let nextSessionId = `${oldSessionId}-r${Date.now().toString(36).slice(-4)}`;

    // Rotate X-Hermes-Session-Id via POST /api/sessions while keeping channel.session_key stable
    try {
      const createRes = await fetchHermesGateway(
        "/api/sessions",
        {
          method: "POST",
          body: JSON.stringify({ title: existing?.topic || existing?.name || slug }),
        },
        2500,
        undefined,
        targetProfile
      );
      if (createRes.ok) {
        const created = (await createRes.json().catch(() => null)) as {
          session_id?: string;
          id?: string;
        } | null;
        if (created?.session_id) nextSessionId = created.session_id;
        else if (created?.id) nextSessionId = created.id;
      }
    } catch {
      // keep generated rotated session ID offline
    }

    workspaceSessionIds.add(nextSessionId);
    workspaceChannelIds.add(slug);

    const ch = upsertLocalChannel({
      channelId: slug,
      name: existing?.name || slug,
      sessionId: nextSessionId,
      sessionKey: existing?.session_key || defaultSessionKeyForChannel(slug),
      profile: targetProfile,
      topic: existing?.topic,
      persona: existing?.persona,
      origin: "workspace",
    });

    for (let i = items.length - 1; i >= 0; i--) {
      if ((items[i].channel_id || "general") === ch.id) {
        items.splice(i, 1);
      }
    }
    for (let i = tasks.length - 1; i >= 0; i--) {
      if ((tasks[i].channel_id || "general") === ch.id && tasks[i].id.startsWith("task-turn-")) {
        tasks.splice(i, 1);
      }
    }
    for (let i = pendingCards.length - 1; i >= 0; i--) {
      if ((pendingCards[i].channel_id || "general") === ch.id) {
        pendingCards.splice(i, 1);
      }
    }
    sessionStatusMap.set(ch.id, "idle");
    const snapshot = buildSessionSnapshot(ch);
    broadcastEvent({
      type: "session_reset",
      channelId: ch.id,
      session: snapshot,
      item: null,
    });
    res.status(200).json({ ok: true, session: snapshot, item: null });
  });

  app.delete("/api/hermes/sessions/:channelId", async (req, res) => {
    const channelId = normalizeChannelKey(req.params.channelId);
    const idx = channels.findIndex((c) => c.id === channelId);
    const targetChannel = idx >= 0 ? channels[idx] : undefined;
    const targetProfile = targetChannel?.profile || getGatewayConfig().profile;

    activeRunAborts.get(channelId)?.abort();
    const gwRun = activeGatewayRunIds.get(channelId);
    if (gwRun) {
      activeGatewayRunIds.delete(channelId);
      void fetchHermesGateway(
        `/v1/runs/${encodeURIComponent(gwRun)}/stop`,
        { method: "POST" },
        1500,
        undefined,
        targetProfile
      ).catch(() => {});
    }

    const targetSessionId = targetChannel?.session_id;
    if (targetSessionId) {
      await fetchHermesGateway(
        `/api/sessions/${encodeURIComponent(targetSessionId)}`,
        { method: "DELETE" },
        2500,
        undefined,
        targetProfile
      ).catch(() => {});
    }

    if (idx >= 0) channels.splice(idx, 1);
    for (let i = items.length - 1; i >= 0; i--) {
      if ((items[i].channel_id || "") === channelId) {
        items.splice(i, 1);
      }
    }
    for (let i = tasks.length - 1; i >= 0; i--) {
      if ((tasks[i].channel_id || "") === channelId) {
        tasks.splice(i, 1);
      }
    }
    for (let i = pendingCards.length - 1; i >= 0; i--) {
      if ((pendingCards[i].channel_id || "") === channelId) {
        pendingCards.splice(i, 1);
      }
    }
    activeRunAborts.delete(channelId);
    lastUsageByChannel.delete(channelId);
    sseUsageLineBuffer.delete(channelId);
    workspaceChannelIds.delete(channelId);
    if (targetSessionId) {
      workspaceSessionIds.delete(targetSessionId);
    }
    sessionStatusMap.delete(channelId);
    broadcastEvent({ type: "session_deleted", channelId });
    res.status(200).json({ ok: true, channelId });
  });

  // -------------------------------------------------------------------------
  // Turn Task Confirmation / Cancellation / Steering
  // -------------------------------------------------------------------------
  app.post("/api/hermes/tasks/:taskId/confirm", (req, res) => {
    const task = tasks.find((t) => t.id === req.params.taskId);
    if (!task) {
      res.status(404).json({ error: "task not found" });
      return;
    }
    const now = Date.now();
    task.status = "done";
    task.agent_done_at = task.agent_done_at ?? now;
    task.confirmed_at = now;
    task.updated_at = now;
    broadcastEvent({ type: "task", task });
    res.status(200).json({ ok: true, task });
  });

  app.post("/api/hermes/tasks/:taskId/reopen", (req, res) => {
    const task = tasks.find((t) => t.id === req.params.taskId);
    if (!task) {
      res.status(404).json({ error: "task not found" });
      return;
    }
    delete task.confirmed_at;
    task.status = task.agent_done_at ? "done" : "waiting";
    task.updated_at = Date.now();
    broadcastEvent({ type: "task", task });
    res.status(200).json({ ok: true, task });
  });

  app.post("/api/hermes/tasks/:taskId/cancel", async (req, res) => {
    const task = tasks.find((t) => t.id === req.params.taskId);
    if (!task) {
      res.status(404).json({ error: "task not found" });
      return;
    }
    const chSlug = normalizeChannelKey(task.channel_id || "general") || "general";
    const ch = channels.find((c) => c.id === chSlug);
    const gwRunId = task.run_id || activeGatewayRunIds.get(chSlug);
    const targetProfile = task.profile || ch?.profile || (gwRunId ? runProfileMap.get(gwRunId) : undefined);
    let gatewayAcceptedStop = false;
    if (gwRunId) {
      try {
        const stopRes = await fetchHermesGateway(
          `/v1/runs/${encodeURIComponent(gwRunId)}/stop`,
          { method: "POST" },
          2500,
          undefined,
          targetProfile
        );
        gatewayAcceptedStop = stopRes.ok;
      } catch {
        gatewayAcceptedStop = false;
      }
    }

    const controller = activeRunAborts.get(chSlug);
    if (controller && !gatewayAcceptedStop) {
      controller.abort();
      activeRunAborts.delete(chSlug);
    }

    if (!gatewayAcceptedStop) {
      if (gwRunId && activeGatewayRunIds.get(chSlug) === gwRunId) {
        activeGatewayRunIds.delete(chSlug);
      }
      sessionStatusMap.set(chSlug, "idle");
      const finalized = finalizeTurnTaskSteps(
        task.steps ?? [],
        "cancelled",
        "Cancelled by operator"
      );
      task.steps = finalized.steps;
      task.progress = finalized.progress;
      task.status = "cancelled";
      task.updated_at = Date.now();
      if (ch) {
        broadcastEvent({ type: "session", session: buildSessionSnapshot(ch) });
      }
      broadcastEvent({ type: "task", task });
    }
    res.status(200).json({ ok: true, task });
  });

  app.post("/api/hermes/tasks/clear", (req, res) => {
    const { channelId } = (req.body ?? {}) as { channelId?: string };
    const chSlug = channelId ? normalizeChannelKey(channelId) : "";
    const removedIds: string[] = [];
    for (let i = tasks.length - 1; i >= 0; i--) {
      const t = tasks[i];
      if (chSlug && (t.channel_id || "") !== chSlug) continue;
      if (t.confirmed_at || t.status === "cancelled") {
        removedIds.push(t.id);
        tasks.splice(i, 1);
      }
    }
    if (removedIds.length > 0) {
      broadcastEvent({
        type: "tasks_cleared",
        ...(chSlug ? { channelId: chSlug } : {}),
        taskIds: removedIds,
      });
    }
    res.status(200).json({ ok: true, removed: removedIds.length, taskIds: removedIds });
  });

  app.post("/api/hermes/tasks/:taskId/message", async (req, res) => {
    const { text } = (req.body ?? {}) as { text?: string };
    if (!text || typeof text !== "string" || !text.trim()) {
      res.status(400).json({ error: "text is required" });
      return;
    }
    const task = tasks.find((t) => t.id === req.params.taskId);
    if (!task) {
      res.status(404).json({ error: "task not found" });
      return;
    }
    const chSlug = normalizeChannelKey(task.channel_id || "general") || "general";
    const ch = channels.find((c) => c.id === chSlug);
    const gwRunId = task.run_id || activeGatewayRunIds.get(chSlug);
    const targetProfile = task.profile || ch?.profile || (gwRunId ? runProfileMap.get(gwRunId) : undefined);
    if (gwRunId) {
      try {
        const steerRes = await fetchHermesGateway(
          `/v1/runs/${encodeURIComponent(gwRunId)}/steer`,
          { method: "POST", body: JSON.stringify({ text: text.trim() }) },
          3000,
          undefined,
          targetProfile
        );
        if (!steerRes.ok) {
          const err = await readGatewayErrorBody(steerRes);
          res.status(steerRes.status).json({ error: err.message });
          return;
        }
      } catch (err) {
        res.status(503).json({
          error: err instanceof Error ? err.message : "Gateway unreachable",
        });
        return;
      }
    }
    const clean = text.trim();
    task.steps = [...(task.steps ?? []), { text: `Steer: ${clean}`, done: false }];
    const doneCount = task.steps.filter((s) => s.done).length;
    task.progress = `${doneCount}/${task.steps.length}`;
    task.updated_at = Date.now();
    broadcastEvent({ type: "task", task });
    res.status(200).json({ ok: true, task });
  });

  // -------------------------------------------------------------------------
  // SSE Event Stream to Browser UI
  // -------------------------------------------------------------------------
  app.get("/api/hermes/events", (req, res) => {
    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
    res.flushHeaders?.();
    res.write(": hermes-agent-connected\n\n");
    sseClients.add(res);
    const keepalive = setInterval(() => {
      try {
        res.write(": ping\n\n");
      } catch {
        clearInterval(keepalive);
        sseClients.delete(res);
      }
    }, 25000);
    req.on("close", () => {
      clearInterval(keepalive);
      sseClients.delete(res);
    });
  });

  app.post("/api/hermes/tts", async (req, res) => {
    try {
      const { text, mood = "neutral" } = req.body ?? {};
      if (!text || typeof text !== "string") {
        res.status(400).json({ error: "Text is required for speech synthesis." });
        return;
      }

      const cleanText = text.replace(/[\r\n]+/g, " ").trim().slice(0, 1200);
      if (!cleanText) {
        res.status(200).json({ audioBase64: null, fallback: "speechSynthesis", provider: "browser" });
        return;
      }

      const deepgramKey = getConfiguredDeepgramKey();
      if (deepgramKey) {
        const voiceByMood: Record<string, string> = {
          happy: "aura-2-thalia-en",
          focused: "aura-2-andromeda-en",
          thinking: "aura-2-helena-en",
          alert: "aura-2-stella-en",
          neutral: "aura-2-thalia-en",
          speaking: "aura-2-thalia-en",
          listening: "aura-2-thalia-en",
        };
        const model = voiceByMood[String(mood)] || "aura-2-thalia-en";

        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 7000);
        try {
          const dgRes = await fetch(
            `https://api.deepgram.com/v1/speak?model=${encodeURIComponent(model)}&encoding=linear16&container=wav&sample_rate=24000`,
            {
              method: "POST",
              headers: {
                Authorization: `Token ${deepgramKey}`,
                "Content-Type": "application/json",
              },
              body: JSON.stringify({ text: cleanText }),
              signal: controller.signal,
            }
          );

          if (dgRes.ok) {
            const wavBuf = Buffer.from(await dgRes.arrayBuffer());
            if (wavBuf.length > 44) {
              res.json({
                audioBase64: wavBuf.toString("base64"),
                mimeType: "audio/wav",
                provider: "deepgram",
                model,
              });
              return;
            }
          }
        } catch {
          // Fall through to browser fallback cleanly
        } finally {
          clearTimeout(timer);
        }
      }

      res.status(200).json({
        audioBase64: null,
        fallback: "speechSynthesis",
        provider: "browser",
      });
    } catch {
      res.status(200).json({
        audioBase64: null,
        fallback: "speechSynthesis",
        provider: "browser",
      });
    }
  });

  // -------------------------------------------------------------------------
  // Durable Preferences Vault & Click-to-Update Engine (survives updates/ports)
  // -------------------------------------------------------------------------
  app.get("/api/preferences", (_req, res) => {
    res.json({
      ok: true,
      vault: preferencesStore.readVault(),
      backups: preferencesStore.listBackups(),
      storageLabel: preferencesStore.vaultPath.startsWith(os.homedir())
        ? "~/.voxcell/preferences-vault.json"
        : "Server preferences vault",
    });
  });

  app.put("/api/preferences", (req, res) => {
    const { snapshot: rawSnapshot, reason } = (req.body ?? {}) as {
      snapshot?: unknown;
      reason?: "sync" | "manual" | "pre-update" | "restore" | "import";
    };
    const normalized = normalizePreferencesSnapshot(
      rawSnapshot,
      readPackageVersion(__dirname)
    );
    if (!normalized) {
      res.status(400).json({ ok: false, error: "Invalid preferences snapshot payload" });
      return;
    }
    const saved = preferencesStore.writeVault(normalized, reason);
    res.json({ ok: true, vault: saved });
  });

  app.post("/api/preferences/backup", (req, res) => {
    const { snapshot: rawSnapshot, reason } = (req.body ?? {}) as {
      snapshot?: unknown;
      reason?: "manual" | "pre-update";
    };
    const candidate = rawSnapshot
      ? normalizePreferencesSnapshot(rawSnapshot, readPackageVersion(__dirname))
      : preferencesStore.readVault();
    if (!candidate) {
      res.status(400).json({ ok: false, error: "No valid preferences snapshot to back up" });
      return;
    }
    const result = preferencesStore.createBackup(
      candidate,
      reason === "pre-update" ? "pre-update" : "manual"
    );
    res.json({ ok: true, backup: result.backup, backups: result.backups });
  });

  app.post("/api/preferences/restore", (req, res) => {
    const { backupId } = (req.body ?? {}) as { backupId?: string };
    if (!backupId || typeof backupId !== "string") {
      res.status(400).json({ ok: false, error: "backupId is required" });
      return;
    }
    const restored = preferencesStore.restoreBackup(backupId);
    if (!restored) {
      res.status(404).json({ ok: false, error: "Restore point not found" });
      return;
    }
    res.json({ ok: true, snapshot: restored.snapshot, backups: restored.backups });
  });

  async function resolveUpdateStatus(forceRefresh = false) {
    const [local, upstream] = await Promise.all([
      readLocalBuildMetadata(__dirname),
      (async () => {
        const now = Date.now();
        if (
          !forceRefresh &&
          cachedUpstreamRelease &&
          now - cachedUpstreamRelease.fetchedAt < UPSTREAM_CACHE_TTL_MS
        ) {
          return cachedUpstreamRelease.info;
        }
        const info = await fetchUpstreamReleaseInfo();
        cachedUpstreamRelease = { info, fetchedAt: now };
        return info;
      })(),
    ]);
    const upstreamAncestorOfLocal =
      local.hasGitRepo && local.commit && upstream?.latestCommit
        ? await isCommitAncestorOfHead(__dirname, upstream.latestCommit)
        : null;
    return buildAppUpdateStatus({
      local,
      upstream,
      receipt: preferencesStore.readReceipt(),
      upstreamAncestorOfLocal,
    });
  }

  app.get("/api/app/update/status", async (req, res) => {
    const forceRefresh = req.query.refresh === "1" || req.query.refresh === "true";
    const status = await resolveUpdateStatus(forceRefresh);
    res.json(status);
  });

  app.post("/api/app/update/apply", async (req, res) => {
    const { snapshot: rawSnapshot } = (req.body ?? {}) as { snapshot?: unknown };
    const currentVersion = readPackageVersion(__dirname);
    const snapshot =
      normalizePreferencesSnapshot(rawSnapshot, currentVersion) ?? preferencesStore.readVault();

    if (!snapshot) {
      res.status(400).json({
        ok: false,
        steps: [],
        needsReload: false,
        restarting: false,
        error: "Unable to snapshot user preferences before update.",
      });
      return;
    }

    // 1. Lock user themes, custom backdrops, and settings into durable vault + restore point
    const steps: UpdateStepResult[] = [];
    const { backup } = preferencesStore.createBackup(snapshot, "pre-update");
    steps.push({
      id: "vault-backup",
      label: `Locked themes & settings (${backup.id})`,
      status: "ok",
    });

    const local = await readLocalBuildMetadata(__dirname);
    const preservedCategories = summarizePreservedCategories(snapshot)
      .filter((c) => c.customized)
      .map((c) => c.label);
    const effectiveCategories =
      preservedCategories.length > 0
        ? preservedCategories
        : ["Theme & Colors", "Layout & Typography", "Stage, Voice & Trace"];

    if (local.hasGitRepo) {
      if (local.dirtyWorktree) {
        steps.push({
          id: "git-check",
          label: "Checked repository cleanliness",
          status: "failed",
          detail: local.dirtyReason || "Local uncommitted modifications detected",
        });
        const status = await resolveUpdateStatus(false);
        res.status(409).json({
          ok: false,
          status,
          steps,
          needsReload: false,
          restarting: false,
          error:
            "Pre-update snapshot saved safely, but git update was paused because local files have uncommitted edits.",
        });
        return;
      }

      const gitOutcome = await applyGitPullUpdate(__dirname);
      steps.push(...gitOutcome.steps);
      if (!gitOutcome.ok) {
        const status = await resolveUpdateStatus(false);
        res.status(500).json({
          ok: false,
          status,
          steps,
          needsReload: false,
          restarting: false,
          error: gitOutcome.error || "Update failed (your themes & settings backup is intact).",
        });
        return;
      }

      const receipt = {
        updatedAt: Date.now(),
        previousVersion: local.version,
        newVersion: gitOutcome.newVersion,
        previousCommit: local.commit,
        newCommit: gitOutcome.newCommit,
        backupId: backup.id,
        mode: "git-pull" as const,
        preservedCategories: effectiveCategories,
      };
      preferencesStore.writeReceipt(receipt);
      cachedUpstreamRelease = null;
      const status = await resolveUpdateStatus(true);
      res.json({
        ok: true,
        status,
        receipt,
        steps,
        needsReload: true,
        restarting: false,
      });
      return;
    }

    // Managed runtime / non-git environment: lock durable vault, refresh upstream check, write receipt
    cachedUpstreamRelease = null;
    steps.push({
      id: "vault-verify",
      label: "Verified durable preferences vault on disk",
      status: "ok",
      detail: `${effectiveCategories.length} setting groups protected`,
    });
    const receipt = {
      updatedAt: Date.now(),
      previousVersion: local.version,
      newVersion: local.version,
      previousCommit: null,
      newCommit: null,
      backupId: backup.id,
      mode: "managed-refresh" as const,
      preservedCategories: effectiveCategories,
    };
    preferencesStore.writeReceipt(receipt);
    steps.push({
      id: "runtime-sync",
      label: "Synchronized update receipt for post-reload restore",
      status: "ok",
    });
    const status = await resolveUpdateStatus(true);
    res.json({
      ok: true,
      status,
      receipt,
      steps,
      needsReload: true,
      restarting: false,
    });
  });

  app.post("/api/app/update/ack", (_req, res) => {
    preferencesStore.clearReceipt();
    res.json({ ok: true });
  });

  const httpServer = createHttpServer(app);

  // Unknown /api/* paths must fail as JSON 404s. Without this the SPA fallback
  // (and vite's middleware chain in dev) answers them with index.html, so a
  // client bug — typo'd route, stale client against a newer server — silently
  // parses markup as data instead of failing loudly.
  app.use("/api", (_req, res) => {
    res.status(404).json({ error: "not_found", path: `/api${_req.path}` });
  });

  app.use(
    (
      err: unknown,
      req: express.Request,
      res: express.Response,
      next: express.NextFunction
    ) => {
      if (res.headersSent) {
        next(err);
        return;
      }
      const status =
        typeof (err as { status?: unknown })?.status === "number"
          ? (err as { status: number }).status
          : 500;
      const message = err instanceof Error ? err.message : "Internal server error";
      if (req.path.startsWith("/api")) {
        res.status(status).json({
          error: status === 400 ? "invalid_request" : "server_error",
          message,
        });
        return;
      }
      res.status(status).send(message);
    }
  );

  let vite: { close: () => Promise<void>; middlewares: express.RequestHandler } | null = null;
  if (process.env.NODE_ENV !== "production") {
    const { createServer: createViteServer } = await import("vite");
    const disableHmr = process.env.DISABLE_HMR === "true";
    const hmrConfig = disableHmr ? false : { server: httpServer };
    vite = await createViteServer({
      root: __dirname,
      server: {
        middlewareMode: true,
        hmr: hmrConfig,
        ...(disableHmr ? { watch: null } : {}),
      },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.join(__dirname, "dist");
    app.use(express.static(distDir));
    app.get("*", (_req, res) => {
      res.sendFile(path.join(distDir, "index.html"));
    });
  }

  httpServer.on("error", (err: NodeJS.ErrnoException) => {
    if (err.code === "EADDRINUSE") {
      console.error(
        `Port ${PORT} is already in use on this machine — another app or an old ` +
          `instance of this server owns it. Start on a free port instead: ` +
          `npm run dev -- --port 3100`
      );
      process.exit(1);
    }
    throw err;
  });

  httpServer.listen(PORT, HOST, () => {
    console.log(`Hermes Agent server running on http://${HOST}:${PORT}`);
    // Windows lets two processes bind the same port (SO_REUSEADDR), so a
    // "successful" listen can still be shadowed — e.g. Docker's loopback
    // forward owns 127.0.0.1:3000 and browsers hit it instead of us. Probe
    // the user-facing address and warn when something else answers.
    if (HOST === "0.0.0.0" || HOST === "127.0.0.1" || HOST === "localhost") {
      fetch(`http://127.0.0.1:${PORT}/api/health`)
        .then(async (res) => {
          const body = (await res.json().catch(() => null)) as { bootId?: string } | null;
          if (body?.bootId !== BOOT_ID) {
            console.warn(
              `WARNING: another process is answering on 127.0.0.1:${PORT} — NOT this ` +
                `server (a Docker forward or an old instance). Browsers opening ` +
                `http://localhost:${PORT} will hit the wrong app. Restart with ` +
                `--port 3100.`
            );
          }
        })
        .catch(() => {
          // Probe transport failed; the listen callback above already ran.
        });
    }
  });

  const shutdown = () => {
    for (const controller of activeRunAborts.values()) {
      controller.abort();
    }
    activeRunAborts.clear();
    for (const client of sseClients) {
      try {
        client.end();
      } catch {
        // ignore closed sockets
      }
    }
    sseClients.clear();
    httpServer.close(() => {
      void Promise.resolve(vite?.close()).finally(() => process.exit(0));
    });
    httpServer.closeAllConnections?.();
    setTimeout(() => process.exit(0), 1500).unref();
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}

createServer().catch((err) => {
  console.error("Server failed to start:", err);
  process.exit(1);
});
