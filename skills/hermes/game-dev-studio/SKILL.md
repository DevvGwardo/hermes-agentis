---
name: game-dev-studio
description: Build, iterate, and playtest games with Hermes Agent inside Voxcell — covering vertical-slice HTML5 Canvas prototypes, fixed-timestep simulation, procedural visuals and Web Audio SFX, and multi-lane studio architecture.
---

# Game Dev Studio Skill for Hermes Agent + Voxcell

Use this workflow whenever the operator asks to design, prototype, tune, or ship a game.

## 1. Vertical Slice First
- Ship a **playable** core loop before adding menus, lore, or extra levels.
- When prototyping in chat, emit a single self-contained `html` code block (`<!doctype html>...<canvas>...</canvas><script>...</script>`) with **zero external image/audio/font URLs** so Voxcell's inline **Play** previewer runs it immediately.
- Include an on-screen control hint, crisp HUD (score/HP/wave/state), and instant restart (`R` or click/Enter on game over).

## 2. Simulation & Feel Standards
- **Fixed / Clamped Timestep**: Always clamp `dt = Math.min(0.05, (now - last) / 1000)` (or use a fixed accumulator) so tab switches or frame hiccups never cause physics explosions or wall tunneling.
- **Separate State from Render**: Keep pure simulation state (`update(dt)`) separate from drawing (`render(ctx)`) so mechanics can be tuned, reset, and unit-tested cleanly.
- **Game Feel ("Juice")**: Add subtle hitstop (30–60ms), directional screen shake (damped), particle bursts, input buffering (100–120ms), and coyote time (80–120ms for platformers) where appropriate.
- **Procedural Audio**: Synthesize SFX (jump, hit, pickup, explosion, UI click) via `AudioContext` oscillators + gain envelopes unlocked on the first user gesture, with a mute toggle (`M`).

## 3. Multi-File Game Projects
- When working inside a local repository (HTML5/TS/Vite, Three.js, Phaser, PixiJS, Godot, Unity, Bevy/Rust):
  - Keep strict module boundaries: `engine/` (loop, input, audio), `sim/` (entities, physics, collision, AI), `render/` (sprites, shaders, HUD), `content/` (levels, balance tables).
  - Never leave placeholder `TODO`s in hot gameplay loops.
  - Run the project's build/typecheck/test command after every edit and verify zero runtime errors.

## 4. Playtest & Iteration Loop
- After each playable milestone, list:
  1. What is playable right now and exact controls.
  2. Known tuning levers (speed, gravity, spawn rate, hitbox padding) exposed as top-level constants.
  3. The highest-leverage next iteration step.
