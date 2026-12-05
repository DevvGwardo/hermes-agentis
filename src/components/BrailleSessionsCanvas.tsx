import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUp,
  ArrowUpRight,
  Mic,
  MicOff,
  Plus,
  RotateCcw,
  Search,
  Smile,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import type {
  ApprovalCard,
  ChannelId,
  ExpressionMood,
  HermesAgentSession,
  HermesProfileSummary,
  MouthViseme,
  TerminalEntry,
  VoiceState,
} from '../types/hermes';
import { amplitudeToViseme } from '../utils/asciiCharacter';
import type { BrailleDotProfile } from '../utils/brailleCanvasRaster';
import type { BrailleHorizonStyle } from '../utils/brailleFieldEngine';
import {
  BRAILLE_SHAPE_CATALOG,
  BRAILLE_TINT_PALETTE,
  type BrailleShapeKind,
  type BrailleShapeMeta,
} from '../utils/brailleShapesEngine';
import {
  formatCanvasDotLabel,
  type CanvasFormationPreset,
  type CanvasPin,
  type CanvasSession,
} from '../utils/canvasSessions';
import { AddSessionShapeModal, type CreateDotSessionPayload } from './AddSessionShapeModal';
import { BrailleShapeCanvas } from './BrailleShapeCanvas';
import { StatusPulse } from './ui';

interface BrailleSessionsCanvasProps {
  sessions: CanvasSession[];
  pins: CanvasPin[];
  hermesSessions: HermesAgentSession[];
  approvals: ApprovalCard[];
  thinkingByChannel: Record<string, boolean>;
  speakingChannel: ChannelId | null;
  activeChannel: ChannelId;
  entries: TerminalEntry[];
  voiceState: VoiceState;
  viseme: MouthViseme;
  dotProfile?: BrailleDotProfile;
  bloom?: number;
  horizonStyle?: BrailleHorizonStyle;
  speedScale?: number;
  reducedMotionOverride?: boolean;
  profiles?: HermesProfileSummary[];
  defaultProfile?: string;
  onSelectSession: (session: CanvasSession) => void;
  onMoveSession: (id: string, xPct: number, yPct: number) => void;
  onAddSession: (payload: CreateDotSessionPayload) => void;
  onUpdateDotConfig?: (
    id: string,
    patch: Partial<
      Pick<CanvasSession, 'autonomyMode' | 'scheduleLabel' | 'autonomyPaused' | 'skills' | 'profile'>
    >
  ) => void;
  onAddPin: (pin: Omit<CanvasPin, 'id'>) => void;
  onMovePin: (id: string, xPct: number, yPct: number) => void;
  onRemovePin: (id: string) => void;
  onSubmitSessionMessage: (
    channelId: ChannelId,
    text: string,
    source: 'voice' | 'cli'
  ) => void;
  onToggleListening: () => void;
  onArrangeFormation: (formation: CanvasFormationPreset) => void;
  onCycleSessionMood: (id: string) => void;
  onResetSession: (channelId: ChannelId) => void;
  onRemoveSession: (id: string) => void;
  onOpenSessionThread: (session: CanvasSession) => void;
}

const AUDITION_STATES: ReadonlyArray<{
  id: 'happy' | 'speak' | 'think' | 'calm';
  label: string;
  mood: ExpressionMood;
}> = [
  { id: 'happy', label: 'Happy', mood: 'happy' },
  { id: 'speak', label: 'Speak', mood: 'speaking' },
  { id: 'think', label: 'Think', mood: 'thinking' },
  { id: 'calm', label: 'Calm', mood: 'neutral' },
];

function findLatestSessionMessage(
  entries: readonly TerminalEntry[],
  channelId: ChannelId
): TerminalEntry | null {
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i];
    if (
      e.channelId === channelId &&
      (e.role === 'hermes' || e.role === 'user') &&
      e.text.trim().length > 0
    ) {
      return e;
    }
  }
  return null;
}

export function BrailleSessionsCanvas({
  sessions,
  hermesSessions,
  thinkingByChannel,
  speakingChannel,
  activeChannel,
  entries,
  voiceState,
  viseme,
  dotProfile = 'balanced',
  bloom = 0.75,
  speedScale = 1,
  reducedMotionOverride = false,
  profiles = [],
  defaultProfile = 'default',
  onSelectSession,
  onAddSession,
  onSubmitSessionMessage,
  onToggleListening,
  onCycleSessionMood,
  onResetSession,
  onRemoveSession,
  onOpenSessionThread,
}: BrailleSessionsCanvasProps) {
  const studioRef = useRef<HTMLDivElement | null>(null);
  const gazeRef = useRef<{ clientX: number; clientY: number } | null>(null);

  const [addModalOpen, setAddModalOpen] = useState(false);
  const [showCastDrawer, setShowCastDrawer] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [draftsByChannel, setDraftsByChannel] = useState<Record<string, string>>({});

  // Interactive Spotlight audition state for the 9-character Braille Cast Showcase
  const [spotlightKind, setSpotlightKind] = useState<BrailleShapeKind>('heart'); // Kitsune default highlight
  const [auditionState, setAuditionState] = useState<'happy' | 'speak' | 'think' | 'calm'>('happy');
  const [auditionTick, setAuditionTick] = useState(0);

  const showGallery = sessions.length === 0 || showCastDrawer;

  useEffect(() => {
    if (!showGallery || auditionState !== 'speak') {
      setAuditionTick(0);
      return;
    }
    const id = window.setInterval(() => {
      setAuditionTick((t) => (t + 1) % 10000);
    }, 52);
    return () => window.clearInterval(id);
  }, [showGallery, auditionState]);

  const spotlightMeta: BrailleShapeMeta = useMemo(
    () =>
      BRAILLE_SHAPE_CATALOG.find((m) => m.kind === spotlightKind) ?? BRAILLE_SHAPE_CATALOG[0],
    [spotlightKind]
  );
  const spotlightPalette = BRAILLE_TINT_PALETTE[spotlightMeta.defaultTint];

  const auditionConfig =
    AUDITION_STATES.find((a) => a.id === auditionState) ?? AUDITION_STATES[0];
  const auditionEnergy =
    auditionState === 'speak'
      ? Math.max(
          0.2,
          Math.min(
            0.94,
            0.56 +
              Math.sin(auditionTick * 0.52) * 0.24 +
              Math.sin(auditionTick * 1.18 + 0.7) * 0.14
          )
        )
      : auditionState === 'think'
      ? 0.28
      : 0.1;

  const auditionViseme: MouthViseme =
    auditionState === 'speak'
      ? amplitudeToViseme(
          auditionEnergy,
          'speaking',
          auditionTick,
          true,
          undefined,
          `Hi! I'm ${spotlightMeta.label}, ready to collaborate in your Braille Companion Studio.`
        )
      : auditionState === 'happy'
      ? 'smile'
      : 'closed';

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    gazeRef.current = { clientX: e.clientX, clientY: e.clientY };
  };

  const handlePointerLeave = () => {
    gazeRef.current = null;
  };

  const handleQuickAddFromCast = (meta: BrailleShapeMeta) => {
    onAddSession({
      name: meta.label,
      topic: meta.tagline,
      persona: meta.defaultAgentPersona,
      shape: meta.kind,
      tint: meta.defaultTint,
      eyeStyle: meta.defaultEyeStyle,
      autonomyMode: 'manual',
      scheduleLabel: 'On-demand',
      sandboxEnv: 'cloud-sandbox',
      skills: ['browser', 'files'],
      profile: defaultProfile,
    });
    setShowCastDrawer(false);
  };

  const handleCardDraftSubmit = (session: CanvasSession) => {
    const text = (draftsByChannel[session.channelId] ?? '').trim();
    if (!text) return;
    setDraftsByChannel((prev) => ({ ...prev, [session.channelId]: '' }));
    onSelectSession(session);
    onSubmitSessionMessage(session.channelId, text, text.startsWith('/') ? 'cli' : 'voice');
  };

  const filteredSessions = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return sessions;
    return sessions.filter((s) => {
      const meta = BRAILLE_SHAPE_CATALOG.find((m) => m.kind === s.shape);
      return (
        s.name.toLowerCase().includes(q) ||
        s.topic.toLowerCase().includes(q) ||
        (meta?.label.toLowerCase().includes(q) ?? false)
      );
    });
  }, [sessions, searchQuery]);

  const showSearch = sessions.length >= 4 || searchQuery.trim().length > 0;

  return (
    <div
      ref={studioRef}
      data-testid="braille-sessions-canvas"
      onPointerMove={handlePointerMove}
      onPointerLeave={handlePointerLeave}
      className="relative flex-1 min-h-0 flex flex-col overflow-hidden select-none"
    >
      {/* Clean Studio Header */}
      <header className="shrink-0 px-4 sm:px-6 lg:px-8 pt-4 pb-3 border-b border-white/[0.07] flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-baseline gap-2.5 flex-wrap">
            <h1 className="text-base sm:text-[17px] font-semibold tracking-tight text-white">
              Companion Studio
            </h1>
            <span className="font-mono text-[11px] text-zinc-400 tabular-nums">
              {sessions.length === 0
                ? '9 Braille companions ready'
                : `${sessions.length} ${sessions.length === 1 ? 'companion' : 'companions'}`}
            </span>
          </div>
          <p className="text-xs text-zinc-400 mt-0.5 truncate">
            {sessions.length === 0
              ? 'Audition any live Braille character below and add it to your workspace in one click.'
              : 'Click a companion portrait to change its mood, message inline, or open its full thread.'}
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {showSearch && (
            <div className="relative w-44 sm:w-52">
              <Search
                aria-hidden="true"
                className="w-3.5 h-3.5 text-zinc-500 pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2"
              />
              <input
                type="text"
                role="searchbox"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Filter companions…"
                aria-label="Filter companions"
                className="w-full h-8 rounded-lg bg-white/[0.04] border border-white/10 focus:border-[var(--ui-accent)] focus:outline-none pl-8 pr-7 text-xs text-white placeholder:text-zinc-500"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  aria-label="Clear companion filter"
                  className="absolute right-1.5 top-1/2 -translate-y-1/2 p-1 text-zinc-400 hover:text-white cursor-pointer"
                >
                  <X className="w-3 h-3" />
                </button>
              )}
            </div>
          )}

          {sessions.length > 0 && (
            <button
              type="button"
              data-testid="studio-browse-cast-btn"
              onClick={() => setShowCastDrawer((v) => !v)}
              aria-pressed={showCastDrawer}
              className={`ui-tactile h-8 px-3 rounded-lg border text-xs font-medium inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                showCastDrawer
                  ? 'border-[rgba(var(--ui-accent-rgb),0.55)] bg-[rgba(var(--ui-accent-rgb),0.18)] text-white'
                  : 'border-white/10 bg-white/[0.03] text-zinc-200 hover:text-white hover:border-white/25'
              }`}
            >
              <Sparkles className="w-3.5 h-3.5 text-[var(--ui-accent-soft)] shrink-0" />
              <span>{showCastDrawer ? 'Back to Studio' : 'Browse Cast'}</span>
            </button>
          )}

          <button
            type="button"
            data-testid="canvas-add-session-btn"
            onClick={() => setAddModalOpen(true)}
            className="ui-accent-btn ui-tactile h-8 px-3 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 hover:opacity-90 transition-opacity whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5 shrink-0" />
            <span>Custom Companion</span>
          </button>
        </div>
      </header>

      {/* Main Scrollable Studio Stage */}
      <div className="flex-1 min-h-0 overflow-y-auto cyber-scroll px-4 sm:px-6 lg:px-8 py-5 sm:py-6">
        <div className="max-w-[1160px] mx-auto w-full space-y-6">
          {/* Interactive Braille Cast Showcase (Shown when Studio is empty OR when Browse Cast is toggled) */}
          {showGallery && (
            <section
              aria-label="Braille Companion Showcase"
              data-testid="studio-cast-showcase"
              className="grid grid-cols-1 lg:grid-cols-[340px_minmax(0,1fr)] gap-5 items-stretch"
            >
              {/* Spotlight Audition Stage */}
              <div className="rounded-2xl border border-white/[0.1] bg-[#0D1017]/90 p-5 flex flex-col items-center justify-between gap-4">
                <div className="w-full flex items-center justify-between text-xs">
                  <span className="font-semibold text-white">{spotlightMeta.label}</span>
                  <span className="font-mono text-[11px] text-zinc-400">
                    {spotlightMeta.animeTitle}
                  </span>
                </div>

                {/* Live Animated Braille Spotlight */}
                <button
                  type="button"
                  onClick={() => {
                    const idx = AUDITION_STATES.findIndex((s) => s.id === auditionState);
                    setAuditionState(AUDITION_STATES[(idx + 1) % AUDITION_STATES.length].id);
                  }}
                  aria-label={`Cycle ${spotlightMeta.label} expression`}
                  title="Click to cycle live expression"
                  className="relative py-2 flex items-center justify-center cursor-pointer group focus:outline-none"
                >
                  <div
                    aria-hidden="true"
                    className="pointer-events-none absolute -inset-6 rounded-full opacity-80 transition-opacity duration-300 group-hover:opacity-100"
                    style={{
                      background: `radial-gradient(circle, ${spotlightPalette.glow} 0%, transparent 70%)`,
                    }}
                  />
                  <div className="relative z-10">
                    <BrailleShapeCanvas
                      variant="creature"
                      shape={spotlightMeta.kind}
                      tint={spotlightMeta.defaultTint}
                      mood={auditionConfig.mood}
                      eyeStyle={spotlightMeta.defaultEyeStyle}
                      isSpeaking={auditionState === 'speak'}
                      isThinking={auditionState === 'think'}
                      viseme={auditionViseme}
                      energy={auditionEnergy}
                      gazeRef={gazeRef}
                      dotProfile={dotProfile}
                      bloom={bloom}
                      speedScale={speedScale}
                      reducedMotionOverride={reducedMotionOverride}
                    />
                  </div>
                </button>

                <div className="w-full space-y-3 text-center">
                  <p className="text-xs text-zinc-300 leading-relaxed max-w-[30ch] mx-auto">
                    {spotlightMeta.defaultAgentPersona}
                  </p>

                  {/* Live State Audition Switcher */}
                  <div
                    role="group"
                    aria-label="Preview companion expression"
                    className="grid grid-cols-4 gap-1 p-1 rounded-xl bg-white/[0.04] border border-white/[0.08]"
                  >
                    {AUDITION_STATES.map((st) => {
                      const active = auditionState === st.id;
                      return (
                        <button
                          key={st.id}
                          type="button"
                          onClick={() => setAuditionState(st.id)}
                          aria-pressed={active}
                          className={`py-1.5 rounded-lg text-[11px] font-medium transition-colors cursor-pointer whitespace-nowrap ${
                            active
                              ? 'ui-accent-btn font-semibold'
                              : 'text-zinc-400 hover:text-white'
                          }`}
                        >
                          {st.label}
                        </button>
                      );
                    })}
                  </div>

                  {/* Primary 1-Click Add Action */}
                  <button
                    type="button"
                    data-testid="studio-quick-add-spotlight"
                    onClick={() => handleQuickAddFromCast(spotlightMeta)}
                    className="ui-accent-btn ui-tactile w-full h-10 rounded-xl text-xs font-semibold inline-flex items-center justify-center gap-2 hover:opacity-92 transition-opacity cursor-pointer"
                  >
                    <Plus className="w-4 h-4 shrink-0" />
                    <span>Add {spotlightMeta.label} to Studio</span>
                  </button>
                </div>
              </div>

              {/* 9-Character Live Braille Cast Grid */}
              <div className="flex flex-col justify-between gap-3">
                <div className="flex items-center justify-between">
                  <h2 className="text-xs font-medium text-zinc-300">
                    Choose a Braille companion
                  </h2>
                  <span className="font-mono text-[11px] text-zinc-500">
                    Click to audition · Add in one click
                  </span>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 flex-1">
                  {BRAILLE_SHAPE_CATALOG.map((meta) => {
                    const selected = meta.kind === spotlightKind;
                    const pal = BRAILLE_TINT_PALETTE[meta.defaultTint];
                    const alreadyAdded = sessions.some((s) => s.shape === meta.kind);
                    return (
                      <div
                        key={meta.kind}
                        className={`relative rounded-xl border transition-colors duration-150 flex flex-col justify-between p-2.5 ${
                          selected
                            ? 'border-[rgba(var(--ui-accent-rgb),0.55)] bg-[rgba(var(--ui-accent-rgb),0.10)]'
                            : 'border-white/[0.08] bg-[#10131A]/75 hover:border-white/20 hover:bg-[#141822]/85'
                        }`}
                      >
                        <button
                          type="button"
                          data-testid={`studio-cast-${meta.kind}`}
                          onClick={() => setSpotlightKind(meta.kind)}
                          aria-pressed={selected}
                          className="w-full flex flex-col items-center gap-1 text-center cursor-pointer focus:outline-none"
                        >
                          <div className="relative py-0.5 flex items-center justify-center">
                            <div
                              aria-hidden="true"
                              className="pointer-events-none absolute -inset-2 rounded-full opacity-45"
                              style={{
                                background: `radial-gradient(circle, ${pal.glow} 0%, transparent 72%)`,
                              }}
                            />
                            <BrailleShapeCanvas
                              variant="preview"
                              shape={meta.kind}
                              tint={meta.defaultTint}
                              mood={selected ? auditionConfig.mood : 'happy'}
                              eyeStyle={meta.defaultEyeStyle}
                              dotProfile={dotProfile}
                              bloom={bloom}
                              speedScale={speedScale}
                              reducedMotionOverride={reducedMotionOverride || !selected}
                            />
                          </div>
                          <div className="w-full min-w-0">
                            <div className="text-xs font-semibold text-white truncate">
                              {meta.label}
                            </div>
                            <div className="text-[11px] text-zinc-400 truncate">
                              {meta.tagline}
                            </div>
                          </div>
                        </button>

                        <div className="mt-2 pt-2 border-t border-white/[0.06] flex items-center justify-between gap-1">
                          <span className="font-mono text-[10px] text-zinc-500 truncate">
                            {alreadyAdded ? 'In studio' : pal.label}
                          </span>
                          <button
                            type="button"
                            data-testid={`studio-cast-add-${meta.kind}`}
                            onClick={() => handleQuickAddFromCast(meta)}
                            aria-label={`Add ${meta.label} to Studio`}
                            className="h-6 px-2 rounded-md border border-white/12 bg-white/[0.05] hover:bg-white/[0.12] hover:border-white/25 text-[11px] font-medium text-zinc-100 inline-flex items-center gap-1 transition-colors cursor-pointer shrink-0 whitespace-nowrap"
                          >
                            <Plus className="w-3 h-3" />
                            <span>Add</span>
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </section>
          )}

          {/* Active Companion Studio Grid */}
          {sessions.length > 0 && !showCastDrawer && (
            <section aria-label="Active Companions" className="space-y-4">
              {filteredSessions.length === 0 ? (
                <div className="rounded-2xl border border-white/[0.08] bg-[#10131A]/75 px-6 py-12 text-center space-y-2">
                  <p className="text-sm font-medium text-white">
                    No companions match &ldquo;{searchQuery}&rdquo;
                  </p>
                  <button
                    type="button"
                    onClick={() => setSearchQuery('')}
                    className="text-xs text-[var(--ui-accent-soft)] hover:text-white underline underline-offset-4 cursor-pointer"
                  >
                    Clear filter
                  </button>
                </div>
              ) : (
                <div
                  data-testid="studio-companion-grid"
                  className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4"
                >
                  {filteredSessions.map((session) => {
                    const isActive = session.channelId === activeChannel;
                    const hermesSess = hermesSessions.find(
                      (hs) => hs.channelId === session.channelId
                    );
                    const isThinking =
                      Boolean(thinkingByChannel[session.channelId]) ||
                      hermesSess?.status === 'thinking' ||
                      hermesSess?.status === 'running';
                    const isSpeaking =
                      voiceState.isSpeaking && speakingChannel === session.channelId;
                    const isListening = isActive && voiceState.isListening;
                    const palette = BRAILLE_TINT_PALETTE[session.tint];
                    const shapeMeta = BRAILLE_SHAPE_CATALOG.find(
                      (m) => m.kind === session.shape
                    );
                    const labelInfo = formatCanvasDotLabel(session, hermesSess, 0);
                    const latestMsg = findLatestSessionMessage(entries, session.channelId);
                    const draft = draftsByChannel[session.channelId] ?? '';

                    const liveMood: ExpressionMood = isThinking
                      ? 'thinking'
                      : isListening && !isSpeaking
                      ? 'listening'
                      : session.mood;
                    const liveEnergy = isSpeaking
                      ? voiceState.outputLevel
                      : isListening
                      ? Math.max(0.24, voiceState.inputLevel)
                      : isThinking
                      ? 0.28
                      : 0.1;

                    const statusText = isThinking
                      ? 'Thinking…'
                      : isSpeaking
                      ? 'Speaking'
                      : isListening
                      ? 'Listening'
                      : `Ready · ${session.mood}`;
                    const pulseState = isThinking
                      ? 'thinking'
                      : isSpeaking
                      ? 'speaking'
                      : isListening
                      ? 'listening'
                      : isActive
                      ? 'live'
                      : 'idle';

                    return (
                      <article
                        key={session.id}
                        data-testid={`studio-card-${session.channelId}`}
                        className={`rounded-2xl border transition-colors duration-150 flex flex-col justify-between overflow-hidden ${
                          isActive
                            ? 'border-[rgba(var(--ui-accent-rgb),0.48)] bg-[#121620]/95'
                            : 'border-white/[0.09] bg-[#0F1219]/88 hover:border-white/20'
                        }`}
                      >
                        {/* Top Character Stage */}
                        <div className="relative px-4 pt-3.5 pb-2 flex flex-col items-center">
                          {/* Quiet Top-Row Controls */}
                          <div className="w-full flex items-center justify-between gap-2 mb-1">
                            <span className="inline-flex items-center gap-1.5 font-mono text-[10.5px] text-zinc-400 min-w-0 truncate">
                              <StatusPulse state={pulseState} size="sm" />
                              <span className="truncate">{statusText}</span>
                            </span>

                            <div className="flex items-center gap-0.5 shrink-0">
                              <button
                                type="button"
                                onClick={() => onCycleSessionMood(session.id)}
                                aria-label={`Change ${labelInfo.primaryLabel} mood`}
                                title="Change mood"
                                className="w-7 h-7 rounded-lg text-zinc-400 hover:text-white hover:bg-white/[0.07] flex items-center justify-center transition-colors cursor-pointer"
                              >
                                <Smile className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => onResetSession(session.channelId)}
                                aria-label={`Reset ${labelInfo.primaryLabel} conversation`}
                                title="Reset conversation"
                                className="w-7 h-7 rounded-lg text-zinc-400 hover:text-white hover:bg-white/[0.07] flex items-center justify-center transition-colors cursor-pointer"
                              >
                                <RotateCcw className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                data-testid={`studio-remove-${session.channelId}`}
                                onClick={() => onRemoveSession(session.id)}
                                aria-label={`Remove ${labelInfo.primaryLabel}`}
                                title="Remove companion"
                                className="w-7 h-7 rounded-lg text-zinc-400 hover:text-rose-300 hover:bg-rose-500/12 flex items-center justify-center transition-colors cursor-pointer"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </div>

                          {/* Live Braille Character Portrait */}
                          <button
                            type="button"
                            onClick={() => {
                              onSelectSession(session);
                              onCycleSessionMood(session.id);
                            }}
                            aria-label={`Interact with ${labelInfo.primaryLabel}`}
                            title="Click to select and cycle expression"
                            className="relative py-1 flex items-center justify-center cursor-pointer group focus:outline-none"
                          >
                            <div
                              aria-hidden="true"
                              className="pointer-events-none absolute -inset-4 rounded-full opacity-65 group-hover:opacity-95 transition-opacity duration-200"
                              style={{
                                background: `radial-gradient(circle, ${palette.glow} 0%, transparent 72%)`,
                              }}
                            />
                            <div className="relative z-10">
                              <BrailleShapeCanvas
                                variant="creature"
                                shape={session.shape}
                                tint={session.tint}
                                mood={liveMood}
                                eyeStyle={session.eyeStyle}
                                isSpeaking={isSpeaking}
                                isThinking={isThinking}
                                viseme={isSpeaking ? viseme : liveMood === 'happy' ? 'smile' : 'closed'}
                                energy={liveEnergy}
                                gazeRef={gazeRef}
                                dotProfile={dotProfile}
                                bloom={bloom}
                                speedScale={speedScale}
                                reducedMotionOverride={reducedMotionOverride}
                              />
                            </div>
                          </button>
                        </div>

                        {/* Identity, Latest Excerpt & Effortless Quick Chat */}
                        <div className="px-4 pb-4 pt-1 flex flex-col gap-3">
                          <div className="flex items-start justify-between gap-2 min-w-0">
                            <div className="min-w-0 flex-1">
                              {(() => {
                                const rawName = (session.name || labelInfo.primaryLabel).trim();
                                const heading =
                                  rawName && rawName === rawName.toLowerCase()
                                    ? rawName
                                        .replace(/[-_]+/g, ' ')
                                        .replace(/\b\w/g, (c) => c.toUpperCase())
                                    : rawName;
                                const charLabel = shapeMeta?.label ?? 'Companion';
                                const roleText = (session.topic || shapeMeta?.tagline || '').trim();
                                const subtitle =
                                  heading.toLowerCase() === charLabel.toLowerCase()
                                    ? roleText || shapeMeta?.animeTitle || 'Braille companion'
                                    : !roleText || roleText.toLowerCase() === heading.toLowerCase()
                                    ? charLabel
                                    : `${charLabel} · ${roleText}`;
                                return (
                                  <>
                                    <h2 className="text-sm font-semibold text-white truncate">
                                      {heading}
                                    </h2>
                                    <p className="text-xs text-zinc-400 truncate mt-0.5">
                                      {subtitle}
                                    </p>
                                  </>
                                );
                              })()}
                            </div>
                            <button
                              type="button"
                              data-testid={`studio-open-thread-${session.channelId}`}
                              onClick={() => onOpenSessionThread(session)}
                              className="ui-tactile h-7 px-2.5 rounded-lg border border-white/12 bg-white/[0.04] hover:bg-white/[0.1] hover:border-white/25 text-[11.5px] font-medium text-zinc-100 inline-flex items-center gap-1 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                            >
                              <span>Open Chat</span>
                              <ArrowUpRight className="w-3 h-3 text-[var(--ui-accent-soft)]" />
                            </button>
                          </div>

                          {latestMsg && (
                            <p className="text-xs text-zinc-300/90 leading-relaxed line-clamp-2 min-h-[2.25rem]">
                              {latestMsg.text}
                            </p>
                          )}

                          {/* Direct Quick-Message Input */}
                          <form
                            onSubmit={(e) => {
                              e.preventDefault();
                              handleCardDraftSubmit(session);
                            }}
                            className="flex items-center gap-1.5 rounded-xl border border-white/10 bg-[#0A0C12]/90 px-2.5 py-1.5 focus-within:border-[var(--ui-accent)] transition-colors"
                          >
                            <label
                              htmlFor={`studio-msg-${session.channelId}`}
                              className="sr-only"
                            >
                              Message {labelInfo.primaryLabel}
                            </label>
                            <input
                              id={`studio-msg-${session.channelId}`}
                              type="text"
                              value={draft}
                              onFocus={() => onSelectSession(session)}
                              onChange={(e) =>
                                setDraftsByChannel((prev) => ({
                                  ...prev,
                                  [session.channelId]: e.target.value,
                                }))
                              }
                              placeholder={`Message ${labelInfo.primaryLabel}…`}
                              className="flex-1 min-w-0 bg-transparent text-xs text-white placeholder:text-zinc-500 focus:outline-none py-0.5"
                            />
                            <button
                              type="button"
                              onClick={() => {
                                onSelectSession(session);
                                onToggleListening();
                              }}
                              aria-label={
                                isListening
                                  ? `Stop voice input for ${labelInfo.primaryLabel}`
                                  : `Speak to ${labelInfo.primaryLabel}`
                              }
                              className={`w-7 h-7 rounded-lg flex items-center justify-center transition-colors shrink-0 cursor-pointer ${
                                isListening
                                  ? 'bg-[rgba(var(--ui-accent-rgb),0.22)] text-[var(--ui-accent-bright)]'
                                  : 'text-zinc-400 hover:text-white hover:bg-white/[0.06]'
                              }`}
                            >
                              {isListening ? (
                                <Mic className="w-3.5 h-3.5" />
                              ) : (
                                <MicOff className="w-3.5 h-3.5" />
                              )}
                            </button>
                            <button
                              type="submit"
                              disabled={!draft.trim()}
                              aria-label={`Send message to ${labelInfo.primaryLabel}`}
                              className={`w-7 h-7 rounded-lg flex items-center justify-center transition-colors shrink-0 ${
                                draft.trim()
                                  ? 'ui-accent-btn hover:opacity-90 cursor-pointer'
                                  : 'bg-white/[0.04] text-zinc-600 cursor-not-allowed'
                              }`}
                            >
                              <ArrowUp className="w-3.5 h-3.5" />
                            </button>
                          </form>
                        </div>
                      </article>
                    );
                  })}

                  {/* Clean Studio Slot Card to Add Another Companion */}
                  <button
                    type="button"
                    data-testid="studio-add-card-slot"
                    onClick={() => setShowCastDrawer(true)}
                    className="rounded-2xl border border-dashed border-white/[0.14] bg-white/[0.015] hover:border-white/30 hover:bg-white/[0.035] p-6 flex flex-col items-center justify-center text-center gap-2.5 min-h-[260px] transition-colors cursor-pointer group"
                  >
                    <span className="w-10 h-10 rounded-xl border border-white/12 bg-white/[0.04] group-hover:border-white/25 flex items-center justify-center text-zinc-300 group-hover:text-white transition-colors">
                      <Plus className="w-5 h-5" />
                    </span>
                    <div className="space-y-0.5">
                      <div className="text-sm font-medium text-white">Add another companion</div>
                      <div className="text-xs text-zinc-400">
                        Browse the 9 Braille characters or build a custom one
                      </div>
                    </div>
                  </button>
                </div>
              )}
            </section>
          )}
        </div>
      </div>

      {/* Custom Companion Builder Modal */}
      <AddSessionShapeModal
        open={addModalOpen}
        dotProfile={dotProfile}
        bloom={bloom}
        profiles={profiles}
        defaultProfile={defaultProfile}
        onClose={() => setAddModalOpen(false)}
        onCreate={(payload) => {
          onAddSession(payload);
          setShowCastDrawer(false);
        }}
      />
    </div>
  );
}
