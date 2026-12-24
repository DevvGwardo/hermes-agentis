/**
 * Pure on-demand WebGL render scheduler helper.
 *
 * Cuts idle GPU/battery usage to zero frames/sec when the camera is stationary,
 * no animation is playing, autoRotate is off, and no damping tail remains.
 */

export interface RenderWakeState {
  dirty: boolean;
  dampingFramesRemaining: number;
  hasActiveAnimation: boolean;
  autoRotate: boolean;
  recording: boolean;
  documentHidden: boolean;
}

export interface OnDemandRenderController {
  markDirty: (dampingFrames?: number) => void;
  shouldRenderFrame: (ctx: {
    hasActiveAnimation: boolean;
    autoRotate: boolean;
    recording: boolean;
    documentHidden: boolean;
  }) => boolean;
  consumeFrame: () => void;
  getState: () => Readonly<RenderWakeState>;
}

/**
 * Creates a deterministic on-demand render controller.
 * - `markDirty(dampingFrames)` wakes the renderer for at least 1 frame (or N damping frames).
 * - `shouldRenderFrame(...)` returns false when document is hidden (unless recording)
 *   or when no wake trigger is active, allowing the rAF loop to go completely idle.
 */
export function createOnDemandRenderController(initialDirty = true): OnDemandRenderController {
  const state: RenderWakeState = {
    dirty: initialDirty,
    dampingFramesRemaining: initialDirty ? 2 : 0,
    hasActiveAnimation: false,
    autoRotate: false,
    recording: false,
    documentHidden: false,
  };

  return {
    markDirty(dampingFrames = 1) {
      state.dirty = true;
      if (dampingFrames > state.dampingFramesRemaining) {
        state.dampingFramesRemaining = dampingFrames;
      }
    },
    shouldRenderFrame(ctx) {
      state.hasActiveAnimation = ctx.hasActiveAnimation;
      state.autoRotate = ctx.autoRotate;
      state.recording = ctx.recording;
      state.documentHidden = ctx.documentHidden;

      if (ctx.documentHidden && !ctx.recording) {
        return false;
      }
      return (
        state.dirty ||
        state.dampingFramesRemaining > 0 ||
        ctx.hasActiveAnimation ||
        ctx.autoRotate ||
        ctx.recording
      );
    },
    consumeFrame() {
      state.dirty = false;
      if (state.dampingFramesRemaining > 0) {
        state.dampingFramesRemaining -= 1;
      }
    },
    getState() {
      return { ...state };
    },
  };
}
