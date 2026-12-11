import type { BrailleShapeKind, BrailleShapeTint } from './brailleShapesEngine';
import type { DotAutonomyMode, DotSandboxEnv, DotStarterTemplate } from './canvasSessions';

export interface GameStudioLaneBlueprint {
  roleId: 'architect' | 'gameplay' | 'art-audio' | 'qa-playtest';
  name: string;
  topic: string;
  persona: string;
  shape: BrailleShapeKind;
  tint: BrailleShapeTint;
  eyeStyle: 'open' | 'sleepy';
  autonomyMode: DotAutonomyMode;
  scheduleLabel: string;
  sandboxEnv: DotSandboxEnv;
  skills: string[];
  profile?: string;
}

export const GAME_STUDIO_TEMPLATES: readonly DotStarterTemplate[] = [
  {
    id: 'game-architect',
    label: 'Game Architect',
    subtitle: 'Core loop, GDD, state machine & architecture',
    shape: 'pebble',
    tint: 'periwinkle',
    autonomyMode: 'manual',
    scheduleLabel: 'On-demand',
    sandboxEnv: 'local-repo',
    skills: ['files', 'shell', 'research'],
    persona:
      'Lead game architect owning the game design document, core loop, scene/state machines, module boundaries, and vertical-slice milestones.',
  },
  {
    id: 'gameplay-physics',
    label: 'Gameplay & Physics',
    subtitle: 'Controls, fixed-timestep loop, collision & juice',
    shape: 'star',
    tint: 'lime',
    autonomyMode: 'manual',
    scheduleLabel: 'On-demand',
    sandboxEnv: 'local-repo',
    skills: ['files', 'shell', 'browser'],
    persona:
      'Gameplay programmer focused on crisp input handling, clamped fixed-timestep simulation, deterministic collision, enemy AI, hitstop, and camera feel.',
  },
  {
    id: 'art-shaders-audio',
    label: 'Art, Shaders & Audio',
    subtitle: 'Procedural sprites, shaders & Web Audio SFX',
    shape: 'ghost',
    tint: 'pink',
    autonomyMode: 'manual',
    scheduleLabel: 'On-demand',
    sandboxEnv: 'local-repo',
    skills: ['files', 'browser'],
    persona:
      'Technical artist and sound designer crafting cohesive color palettes, procedural Canvas/WebGL shaders, particle systems, and zero-dependency Web Audio synth SFX.',
  },
  {
    id: 'qa-playtester',
    label: 'Playtester & QA',
    subtitle: 'Edge cases, balance math, 60fps perf & regressions',
    shape: 'trapezoid',
    tint: 'amber',
    autonomyMode: 'watch',
    scheduleLabel: 'Continuous watch',
    sandboxEnv: 'browser-worker',
    skills: ['browser', 'shell', 'files'],
    persona:
      'Ruthless game QA engineer and playtester auditing frame pacing, collision tunneling, softlocks, difficulty curves, keyboard/touch controls, and restart state hygiene.',
  },
];

/**
 * Generates a 4-lane parallel Game Dev Studio formation scoped to a game title.
 */
export function buildGameStudioLanes(
  rawTitle: string,
  profile = 'default'
): GameStudioLaneBlueprint[] {
  const title = rawTitle.trim().replace(/\s+/g, ' ').slice(0, 48) || 'Untitled Game';
  const shortPrefix = title.length > 18 ? title.slice(0, 18).trim() : title;

  return [
    {
      roleId: 'architect',
      name: `${shortPrefix} Architect`,
      topic: `${title} — GDD, core loop, state machine & milestone plan`,
      persona: `Lead game architect for "${title}". Own the core loop, scene/state transitions, clean separation of simulation and rendering, and file ownership across lanes.`,
      shape: 'pebble',
      tint: 'periwinkle',
      eyeStyle: 'open',
      autonomyMode: 'manual',
      scheduleLabel: 'On-demand',
      sandboxEnv: 'local-repo',
      skills: ['files', 'shell', 'research'],
      profile,
    },
    {
      roleId: 'gameplay',
      name: `${shortPrefix} Gameplay`,
      topic: `${title} — Controls, physics, collision & game feel`,
      persona: `Gameplay and physics engineer for "${title}". Build responsive input, clamped fixed-timestep updates, tight hitboxes, screen shake/hitstop, and clean restart logic.`,
      shape: 'star',
      tint: 'lime',
      eyeStyle: 'open',
      autonomyMode: 'manual',
      scheduleLabel: 'On-demand',
      sandboxEnv: 'local-repo',
      skills: ['files', 'shell', 'browser'],
      profile,
    },
    {
      roleId: 'art-audio',
      name: `${shortPrefix} Art & SFX`,
      topic: `${title} — Visuals, shaders, particles & Web Audio SFX`,
      persona: `Technical artist and audio engineer for "${title}". Create cohesive procedural Canvas/WebGL visuals, HUD readability, particles, and synthesized Web Audio sound effects with zero broken external URLs.`,
      shape: 'ghost',
      tint: 'pink',
      eyeStyle: 'open',
      autonomyMode: 'manual',
      scheduleLabel: 'On-demand',
      sandboxEnv: 'local-repo',
      skills: ['files', 'browser'],
      profile,
    },
    {
      roleId: 'qa-playtest',
      name: `${shortPrefix} QA`,
      topic: `${title} — Playtest audit, balance, 60fps perf & edge cases`,
      persona: `Playtester and QA engineer for "${title}". Find collision bugs, softlocks, frame drops, unreadable HUD states, and balance spikes; propose concrete fixes.`,
      shape: 'trapezoid',
      tint: 'amber',
      eyeStyle: 'open',
      autonomyMode: 'watch',
      scheduleLabel: 'Continuous watch',
      sandboxEnv: 'browser-worker',
      skills: ['browser', 'shell', 'files'],
      profile,
    },
  ];
}

/**
 * Builds a high-signal vertical-slice kickoff prompt that produces an immediately
 * playable HTML5 prototype inside Voxcell's inline previewer.
 */
export function buildGameKickoffPrompt(rawConcept: string): string {
  const concept = rawConcept.trim();
  const target = concept || 'a fast-paced neon arcade survival game with dash and combo scoring';
  return [
    `Design and build a playable vertical slice for: ${target}.`,
    '',
    'Deliver in two concise parts:',
    '1. **Core Loop & Architecture**: 1-paragraph pitch, controls, win/loss loop, and key state entities.',
    '2. **Playable Prototype (`html` code block)**: A complete, self-contained single-file HTML5 Canvas game (no external image/audio URLs) that runs immediately when I click Play in Voxcell:',
    '   - Clamped `dt` fixed-timestep update loop + smooth 60fps rendering',
    '   - Responsive keyboard/mouse controls with instant focus and `R` to restart',
    '   - Procedural visuals, crisp HUD (score/health/state), subtle juice (particles/hitstop/shake), and optional Web Audio API synth SFX unlocked on first input',
    '   - Clean title/playing/game-over states with zero console errors.',
  ].join('\n');
}

/**
 * Builds a structured playtest & game-feel iteration prompt for Hermes Agent.
 */
export function buildGamePlaytestPrompt(rawNotes: string): string {
  const notes = rawNotes.trim();
  return [
    'Run a focused game-feel and playtest audit on our current game build.',
    notes ? `Operator playtest notes: ${notes}` : 'Focus on responsiveness, collision fairness, difficulty curve, and 60fps stability.',
    '',
    'Return:',
    '1. Top 3 concrete gameplay/feel/bug issues ranked by player impact (with exact root causes).',
    '2. Targeted tuning changes (physics constants, hitbox forgiveness, coyote time / input buffering, pacing, HUD clarity).',
    '3. Updated playable code or exact patch ready to test immediately.',
  ].join('\n');
}
