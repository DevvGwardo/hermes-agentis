import { useEffect, useRef, useState } from 'react';
import {
  Check,
  Copy,
  MessageSquarePlus,
  Pause,
  Play,
  RotateCcw,
  Sparkles,
  Wrench,
  Download,
} from 'lucide-react';
import { buildShaderFixPrompt } from '../utils/gameStageTools';
import { resourceMonitorStore } from '../utils/resourceMonitor';
import {
  DEFAULT_VERTEX_SHADER,
  formatGlslCompileError,
  GAME_SHADER_PRESETS,
} from '../utils/shaderPresets';

interface ShaderPlaygroundProps {
  externalShader?: { code: string; nonce: number } | null;
  onSendSnapshotToChat?: (dataUri: string, filename: string) => Promise<void> | void;
  onPrefillPrompt?: (prompt: string) => void;
}

export function ShaderPlayground({
  externalShader,
  onSendSnapshotToChat,
  onPrefillPrompt,
}: ShaderPlaygroundProps) {
  const [presetId, setPresetId] = useState(GAME_SHADER_PRESETS[0].id);
  const [code, setCode] = useState(GAME_SHADER_PRESETS[0].fragmentSource);
  const [params, setParams] = useState<[number, number, number]>(
    GAME_SHADER_PRESETS[0].defaultParams
  );
  const [playing, setPlaying] = useState(true);
  const [compileError, setCompileError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [sentSnap, setSentSnap] = useState(false);
  const [perfHud, setPerfHud] = useState<{ fps: number; ms: number } | null>(null);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const glRef = useRef<WebGLRenderingContext | null>(null);
  const programRef = useRef<WebGLProgram | null>(null);
  const uniformsRef = useRef<{
    u_time: WebGLUniformLocation | null;
    u_resolution: WebGLUniformLocation | null;
    u_mouse: WebGLUniformLocation | null;
    u_param1: WebGLUniformLocation | null;
    u_param2: WebGLUniformLocation | null;
    u_param3: WebGLUniformLocation | null;
  } | null>(null);

  const playingRef = useRef(playing);
  playingRef.current = playing;
  useEffect(() => {
    const c = canvasRef.current as unknown as { __wakeShaderLoop?: () => void } | null;
    c?.__wakeShaderLoop?.();
  }, [playing, params, code]);
  const paramsRef = useRef(params);
  paramsRef.current = params;
  const mouseRef = useRef<[number, number]>([0.5, 0.5]);
  const timeRef = useRef(0);

  useEffect(() => {
    if (externalShader?.code) {
      setCode(externalShader.code);
      timeRef.current = 0;
    }
  }, [externalShader?.nonce]);

  const activePreset =
    GAME_SHADER_PRESETS.find((p) => p.id === presetId) ?? GAME_SHADER_PRESETS[0];

  // Initialize WebGL context and fullscreen quad once
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const gl = canvas.getContext('webgl', { preserveDrawingBuffer: true, antialias: true });
    if (!gl) {
      setCompileError('WebGL is unavailable in this browser context.');
      return;
    }
    glRef.current = gl;

    const quadBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, quadBuf);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]),
      gl.STATIC_DRAW
    );

    let rafId = 0;
    let disposed = false;
    let lastTs = performance.now();
    let fpsFrames = 0;
    let fpsWindowStart = lastTs;
    let workMsAcc = 0;

    const renderFrame = (now: number) => {
      if (disposed) return;
      if (typeof document !== 'undefined' && document.hidden) {
        rafId = 0;
        resourceMonitorStore.reportUiTab('shader', { activeRafCount: 0, avgFrameMs: 0 });
        return;
      }
      const frameStart = performance.now();
      const dt = Math.min((now - lastTs) / 1000, 0.1);
      lastTs = now;
      fpsFrames += 1;
      if (playingRef.current) {
        timeRef.current += dt;
      }

      const prog = programRef.current;
      const locs = uniformsRef.current;
      if (!prog || !locs) {
        if (playingRef.current) {
          rafId = window.requestAnimationFrame(renderFrame);
        } else {
          rafId = 0;
        }
        return;
      }

      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = Math.max(240, Math.round((canvas.clientWidth || 360) * dpr));
      const h = Math.max(160, Math.round((canvas.clientHeight || 220) * dpr));
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }

      gl.viewport(0, 0, w, h);
      gl.useProgram(prog);
      if (locs.u_time) gl.uniform1f(locs.u_time, timeRef.current);
      if (locs.u_resolution) gl.uniform2f(locs.u_resolution, w, h);
      if (locs.u_mouse) gl.uniform2f(locs.u_mouse, mouseRef.current[0], mouseRef.current[1]);
      if (locs.u_param1) gl.uniform1f(locs.u_param1, paramsRef.current[0]);
      if (locs.u_param2) gl.uniform1f(locs.u_param2, paramsRef.current[1]);
      if (locs.u_param3) gl.uniform1f(locs.u_param3, paramsRef.current[2]);

      gl.drawArrays(gl.TRIANGLES, 0, 6);

      const frameWork = performance.now() - frameStart;
      workMsAcc += frameWork;
      const elapsedMs = now - fpsWindowStart;
      if (elapsedMs >= 500) {
        const fps = Math.round((fpsFrames * 1000) / elapsedMs);
        const ms = Number((elapsedMs / Math.max(1, fpsFrames)).toFixed(1));
        const avgWork = Number((workMsAcc / Math.max(1, fpsFrames)).toFixed(2));
        setPerfHud({ fps, ms });
        resourceMonitorStore.reportUiTab('shader', {
          activeRafCount: playingRef.current ? 1 : 0,
          avgFrameMs: avgWork,
          gpuDrawCalls: 1,
          gpuTriangles: 2,
        });
        fpsFrames = 0;
        workMsAcc = 0;
        fpsWindowStart = now;
      }
      if (playingRef.current) {
        rafId = window.requestAnimationFrame(renderFrame);
      } else {
        rafId = 0;
        resourceMonitorStore.reportUiTab('shader', { activeRafCount: 0, avgFrameMs: 0 });
      }
    };

    const wakeLoop = () => {
      if (disposed || rafId !== 0) return;
      if (typeof document !== 'undefined' && document.hidden) return;
      lastTs = performance.now();
      fpsWindowStart = lastTs;
      fpsFrames = 0;
      workMsAcc = 0;
      rafId = window.requestAnimationFrame(renderFrame);
    };

    const onVisibility = () => {
      if (typeof document !== 'undefined' && !document.hidden && playingRef.current) {
        wakeLoop();
      }
    };
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibility);
    }
    (canvas as unknown as { __wakeShaderLoop?: () => void }).__wakeShaderLoop = wakeLoop;
    wakeLoop();

    return () => {
      disposed = true;
      window.cancelAnimationFrame(rafId);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibility);
      }
      delete (canvas as unknown as { __wakeShaderLoop?: () => void }).__wakeShaderLoop;
      resourceMonitorStore.reportUiTab('shader', {
        activeRafCount: 0,
        avgFrameMs: 0,
        gpuDrawCalls: 0,
        gpuTriangles: 0,
      });
      if (programRef.current) {
        gl.deleteProgram(programRef.current);
        programRef.current = null;
      }
      if (quadBuf) gl.deleteBuffer(quadBuf);
      glRef.current = null;
    };
  }, []);

  // Recompile fragment shader whenever code changes
  useEffect(() => {
    const gl = glRef.current;
    if (!gl) return;

    const compile = (type: number, source: string): WebGLShader | string => {
      const sh = gl.createShader(type);
      if (!sh) return 'Could not allocate WebGL shader';
      gl.shaderSource(sh, source);
      gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
        const log = gl.getShaderInfoLog(sh) || 'Shader compile error';
        gl.deleteShader(sh);
        return formatGlslCompileError(log);
      }
      return sh;
    };

    const vs = compile(gl.VERTEX_SHADER, DEFAULT_VERTEX_SHADER);
    if (typeof vs === 'string') {
      setCompileError(vs);
      return;
    }
    const fs = compile(gl.FRAGMENT_SHADER, code);
    if (typeof fs === 'string') {
      gl.deleteShader(vs);
      setCompileError(fs);
      return;
    }

    const prog = gl.createProgram();
    if (!prog) {
      gl.deleteShader(vs);
      gl.deleteShader(fs);
      setCompileError('Could not allocate WebGL program');
      return;
    }
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    gl.deleteShader(vs);
    gl.deleteShader(fs);

    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      const log = gl.getProgramInfoLog(prog) || 'Shader link error';
      gl.deleteProgram(prog);
      setCompileError(formatGlslCompileError(log));
      return;
    }

    if (programRef.current) {
      gl.deleteProgram(programRef.current);
    }
    programRef.current = prog;

    const aPos = gl.getAttribLocation(prog, 'a_pos');
    if (aPos >= 0) {
      gl.enableVertexAttribArray(aPos);
      gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);
    }

    uniformsRef.current = {
      u_time: gl.getUniformLocation(prog, 'u_time'),
      u_resolution: gl.getUniformLocation(prog, 'u_resolution'),
      u_mouse: gl.getUniformLocation(prog, 'u_mouse'),
      u_param1: gl.getUniformLocation(prog, 'u_param1'),
      u_param2: gl.getUniformLocation(prog, 'u_param2'),
      u_param3: gl.getUniformLocation(prog, 'u_param3'),
    };
    setCompileError(null);
  }, [code]);

  const selectPreset = (id: string) => {
    const preset = GAME_SHADER_PRESETS.find((p) => p.id === id);
    if (!preset) return;
    setPresetId(preset.id);
    setCode(preset.fragmentSource);
    setParams([...preset.defaultParams]);
    timeRef.current = 0;
  };

  const handleCopyCode = () => {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(code).catch(() => {});
    }
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1500);
  };

  const handleDownloadFrag = () => {
    const blob = new Blob([code], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${presetId || 'shader'}.frag`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1500);
  };

  const handleSendSnapshot = async () => {
    if (!onSendSnapshotToChat || !canvasRef.current) return;
    const dataUri = canvasRef.current.toDataURL('image/png');
    await onSendSnapshotToChat(dataUri, `${presetId}-shader.png`);
    setSentSnap(true);
    window.setTimeout(() => setSentSnap(false), 1600);
  };

  return (
    <div
      data-testid="game-shader-playground"
      className="flex-1 min-h-0 flex flex-col overflow-hidden bg-[#07090E]"
    >
      {/* Preset & Transport Header */}
      <div className="px-3 py-2 border-b border-white/[0.07] bg-[#0B0E16] flex flex-wrap items-center justify-between gap-1.5 shrink-0">
        <div className="flex flex-wrap items-center gap-1">
          {GAME_SHADER_PRESETS.map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => selectPreset(p.id)}
              title={p.description}
              className={`h-6 px-2 rounded-md border font-mono text-[10px] inline-flex items-center gap-1 cursor-pointer transition-colors ${
                presetId === p.id
                  ? 'border-[rgba(var(--ui-accent-rgb),0.55)] bg-[rgba(var(--ui-accent-rgb),0.2)] text-white'
                  : 'border-white/10 bg-white/[0.03] text-zinc-400 hover:text-white'
              }`}
            >
              <Sparkles className="w-2.5 h-2.5" />
              <span>{p.label}</span>
            </button>
          ))}
        </div>

        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setPlaying((p) => !p)}
            aria-label={playing ? 'Pause shader' : 'Play shader'}
            className="w-6 h-6 rounded-md border border-white/10 bg-white/[0.04] hover:bg-white/[0.1] text-zinc-200 inline-flex items-center justify-center cursor-pointer"
          >
            {playing ? <Pause className="w-3 h-3" /> : <Play className="w-3 h-3" />}
          </button>
          <button
            type="button"
            onClick={() => {
              timeRef.current = 0;
            }}
            title="Reset u_time to 0"
            className="w-6 h-6 rounded-md border border-white/10 bg-white/[0.04] hover:bg-white/[0.1] text-zinc-300 inline-flex items-center justify-center cursor-pointer"
          >
            <RotateCcw className="w-3 h-3" />
          </button>
          <button
            type="button"
            onClick={handleCopyCode}
            title="Copy GLSL fragment shader"
            className="h-6 px-1.5 rounded-md border border-white/10 bg-white/[0.04] hover:bg-white/[0.1] font-mono text-[10px] text-zinc-300 hover:text-white inline-flex items-center gap-1 cursor-pointer"
          >
            {copied ? <Check className="w-3 h-3 text-emerald-300" /> : <Copy className="w-3 h-3" />}
          </button>
          <button
            type="button"
            data-testid="shader-download-frag"
            onClick={handleDownloadFrag}
            title="Download GLSL fragment shader (.frag)"
            className="h-6 px-1.5 rounded-md border border-white/10 bg-white/[0.04] hover:bg-white/[0.1] font-mono text-[10px] text-zinc-300 hover:text-white inline-flex items-center gap-1 cursor-pointer"
          >
            <Download className="w-3 h-3" />
            <span>.frag</span>
          </button>
          {onSendSnapshotToChat && (
            <button
              type="button"
              onClick={() => void handleSendSnapshot()}
              title="Attach live shader frame to chat"
              className="h-6 px-2 rounded-md border border-emerald-400/35 bg-emerald-500/14 hover:bg-emerald-500/24 font-mono text-[10px] text-emerald-200 hover:text-white inline-flex items-center gap-1 cursor-pointer transition-colors"
            >
              {sentSnap ? (
                <>
                  <Check className="w-2.5 h-2.5" />
                  <span>Attached</span>
                </>
              ) : (
                <>
                  <MessageSquarePlus className="w-2.5 h-2.5" />
                  <span>Ask Hermes</span>
                </>
              )}
            </button>
          )}
        </div>
      </div>

      {/* Live WebGL Viewport */}
      <div className="relative h-[220px] w-full shrink-0 border-b border-white/[0.07] bg-black overflow-hidden">
        <canvas
          ref={canvasRef}
          aria-label="Live GLSL shader preview"
          onPointerMove={(e) => {
            const rect = e.currentTarget.getBoundingClientRect();
            if (rect.width > 0 && rect.height > 0) {
              mouseRef.current = [
                (e.clientX - rect.left) / rect.width,
                1 - (e.clientY - rect.top) / rect.height,
              ];
            }
          }}
          className="w-full h-full block cursor-crosshair"
        />
        {perfHud && (
          <span
            data-testid="shader-fps-hud"
            className="absolute top-2 left-2 px-1.5 py-0.5 rounded bg-black/75 border border-white/12 font-mono text-[10px] text-emerald-200 tabular-nums pointer-events-none"
          >
            {perfHud.fps} FPS · {perfHud.ms.toFixed(1)}ms
          </span>
        )}
        <span className="absolute bottom-1.5 right-2 font-mono text-[9.5px] text-zinc-400/80 pointer-events-none">
          u_time · u_mouse · u_param1..3
        </span>
      </div>

      {/* Uniform Sliders */}
      <div className="px-3 py-2 border-b border-white/[0.07] bg-black/30 grid grid-cols-3 gap-2 shrink-0">
        {activePreset.paramLabels.map((label, idx) => (
          <label key={`${presetId}-${label}`} className="flex flex-col gap-1">
            <div className="flex items-center justify-between font-mono text-[9.5px] text-zinc-400">
              <span className="truncate">{label}</span>
              <span className="tabular-nums text-zinc-300">{params[idx].toFixed(2)}</span>
            </div>
            <input
              type="range"
              min={0}
              max={1}
              step={0.01}
              value={params[idx]}
              onChange={(e) => {
                const v = Number(e.target.value);
                setParams((prev) => {
                  const next: [number, number, number] = [...prev];
                  next[idx] = v;
                  return next;
                });
              }}
              className="w-full accent-[var(--ui-accent)] cursor-pointer h-1.5"
            />
          </label>
        ))}
      </div>

      {/* Compile Error Banner */}
      {compileError && (
        <div
          data-testid="shader-compile-error"
          className="px-3 py-1.5 border-b border-rose-400/30 bg-rose-500/12 font-mono text-[10px] text-rose-200 shrink-0 flex items-center justify-between gap-2"
        >
          <span className="break-words min-w-0 flex-1">{compileError}</span>
          {onPrefillPrompt && (
            <button
              type="button"
              data-testid="shader-ask-hermes-fix"
              onClick={() => onPrefillPrompt(buildShaderFixPrompt(compileError, code))}
              className="h-6 px-2 rounded-md border border-rose-300/45 bg-rose-500/25 hover:bg-rose-500/38 font-mono text-[10px] text-white inline-flex items-center gap-1 shrink-0 cursor-pointer transition-colors"
            >
              <Wrench className="w-2.5 h-2.5" />
              <span>Ask Hermes to Fix</span>
            </button>
          )}
        </div>
      )}

      {/* Live GLSL Code Editor */}
      <div className="flex-1 min-h-0 flex flex-col">
        <textarea
          value={code}
          onChange={(e) => setCode(e.target.value)}
          spellCheck={false}
          aria-label="GLSL fragment shader source code"
          className="flex-1 w-full resize-none bg-[#090C13] text-zinc-200 font-mono text-[11px] leading-relaxed p-3 focus:outline-none cyber-scroll"
        />
      </div>
    </div>
  );
}
