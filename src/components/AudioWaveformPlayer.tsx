import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Loader2,
  Music,
  Pause,
  Play,
  Repeat,
  RotateCcw,
  Volume2,
  VolumeX,
  Download,
} from 'lucide-react';
import {
  computeWaveformPeaks,
  formatAudioTimestamp,
  semitonesToRate,
  encodePcm16Wav,
  type WaveformSummary,
} from '../utils/gameStageTools';

interface AudioWaveformPlayerProps {
  src: string;
  filename: string;
  reloadNonce?: number;
  loop: boolean;
  rate: number;
  onToggleLoop: () => void;
  onChangeRate: (rate: number) => void;
}

interface AudioMeta {
  sampleRate: number;
  channels: number;
  duration: number;
}

export function AudioWaveformPlayer({
  src,
  filename,
  reloadNonce = 0,
  loop,
  rate,
  onToggleLoop,
  onChangeRate,
}: AudioWaveformPlayerProps) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const draggingRef = useRef(false);

  const [waveform, setWaveform] = useState<WaveformSummary | null>(null);
  const [meta, setMeta] = useState<AudioMeta | null>(null);
  const [decoding, setDecoding] = useState(true);
  const [decodeFailed, setDecodeFailed] = useState(false);

  const [playing, setPlaying] = useState(false);
  const [muted, setMuted] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [loopA, setLoopA] = useState<number | null>(null);
  const [loopB, setLoopB] = useState<number | null>(null);
  const decodedBufferRef = useRef<AudioBuffer | null>(null);
  const [hasDecodedAudio, setHasDecodedAudio] = useState(false);
  const [semitones, setSemitones] = useState(0);

  // Sync playbackRate & muted state to the underlying <audio> element
  useEffect(() => {
    const el = audioRef.current as (HTMLAudioElement & { preservesPitch?: boolean; webkitPreservesPitch?: boolean }) | null;
    if (!el) return;
    const pitchMult = semitonesToRate(semitones);
    el.playbackRate = Number((rate * pitchMult).toFixed(4));
    if (typeof el.preservesPitch === 'boolean') {
      el.preservesPitch = semitones === 0;
    } else if (typeof el.webkitPreservesPitch === 'boolean') {
      el.webkitPreservesPitch = semitones === 0;
    }
    el.muted = muted;
  }, [rate, semitones, muted, src, reloadNonce]);

  // Decode audio buffer via Web Audio API for peak/RMS waveform visualization
  useEffect(() => {
    let cancelled = false;
    setDecoding(true);
    setDecodeFailed(false);
    setWaveform(null);
    setMeta(null);
    setPlaying(false);
    setCurrentTime(0);
    setLoopA(null);
    setLoopB(null);
    setSemitones(0);

    const AudioCtx =
      typeof window !== 'undefined'
        ? window.AudioContext ||
          (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
        : undefined;

    if (!AudioCtx || !src) {
      setDecoding(false);
      setDecodeFailed(true);
      return;
    }

    const controller = new AbortController();
    let ctx: AudioContext | null = null;

    (async () => {
      try {
        const resp = await fetch(src, { signal: controller.signal });
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        const arrayBuf = await resp.arrayBuffer();
        if (cancelled) return;

        ctx = new AudioCtx();
        const audioBuf = await ctx.decodeAudioData(arrayBuf.slice(0));
        if (cancelled) return;

        // Mix down channels to mono peak envelope for clean visualization
        const channelCount = Math.max(1, audioBuf.numberOfChannels);
        const length = audioBuf.length;
        const mixed = new Float32Array(length);
        for (let c = 0; c < channelCount; c += 1) {
          const chData = audioBuf.getChannelData(c);
          for (let i = 0; i < length; i += 1) {
            const v = chData[i];
            if (Math.abs(v) > Math.abs(mixed[i])) {
              mixed[i] = v;
            }
          }
        }

        decodedBufferRef.current = audioBuf;
        setHasDecodedAudio(true);
        const summary = computeWaveformPeaks(mixed, 128);
        setWaveform(summary);
        setMeta({
          sampleRate: audioBuf.sampleRate,
          channels: channelCount,
          duration: audioBuf.duration,
        });
        setDuration(audioBuf.duration);
        setDecoding(false);
      } catch {
        if (!cancelled) {
          setDecoding(false);
          setDecodeFailed(true);
        }
      } finally {
        if (ctx) {
          void ctx.close().catch(() => {});
        }
      }
    })();

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [src, reloadNonce]);

  // Smooth playhead animation loop while audio is playing
  useEffect(() => {
    if (!playing) return;
    let rafId = 0;
    const tick = () => {
      const el = audioRef.current;
      if (el) {
        if (loopA !== null && loopB !== null && loopB > loopA && el.currentTime >= loopB) {
          el.currentTime = loopA;
        }
        setCurrentTime(el.currentTime);
        if (Number.isFinite(el.duration) && el.duration > 0) {
          setDuration(el.duration);
        }
      }
      rafId = window.requestAnimationFrame(tick);
    };
    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, [playing, loopA, loopB]);

  const progress = duration > 0 ? Math.max(0, Math.min(1, currentTime / duration)) : 0;

  // Draw waveform canvas whenever peaks or playhead progress change
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !waveform) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const width = Math.max(240, canvas.clientWidth || 360);
    const height = Math.max(72, canvas.clientHeight || 96);
    if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
    }

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, width, height);

    const midY = height / 2;
    const maxAmp = midY - 6;

    // Subtle center axis
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.08)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, midY);
    ctx.lineTo(width, midY);
    ctx.stroke();

    const count = waveform.peaks.length;
    const step = width / count;
    const barW = Math.max(1.5, step * 0.68);
    const playX = progress * width;

    for (let i = 0; i < count; i += 1) {
      const x = i * step + (step - barW) / 2;
      const peakH = Math.max(2, waveform.peaks[i] * maxAmp);
      const rmsH = Math.max(1, waveform.rms[i] * maxAmp);
      const isPlayed = x + barW / 2 <= playX;
      const isClip = waveform.peaks[i] >= 0.99;

      // Outer peak bar
      ctx.fillStyle = isClip
        ? 'rgba(251, 113, 133, 0.78)'
        : isPlayed
        ? 'rgba(251, 191, 36, 0.62)'
        : 'rgba(148, 163, 184, 0.32)';
      ctx.fillRect(x, midY - peakH, barW, peakH * 2);

      // Inner RMS core
      ctx.fillStyle = isClip
        ? 'rgba(244, 63, 94, 0.95)'
        : isPlayed
        ? 'rgba(253, 224, 71, 0.95)'
        : 'rgba(226, 232, 240, 0.55)';
      ctx.fillRect(x, midY - rmsH, barW, rmsH * 2);
    }

    // A-B Loop Region Overlay
    if (duration > 0 && loopA !== null) {
      const ax = (loopA / duration) * width;
      const bx = loopB !== null && loopB > loopA ? (loopB / duration) * width : width;
      ctx.fillStyle = 'rgba(34, 211, 238, 0.14)';
      ctx.fillRect(ax, 0, Math.max(1, bx - ax), height);
      ctx.fillStyle = '#22d3ee';
      ctx.fillRect(ax, 0, 1.5, height);
      if (loopB !== null && loopB > loopA) {
        ctx.fillRect(Math.min(width - 1.5, bx), 0, 1.5, height);
      }
    }

    // Playhead vertical line
    if (duration > 0) {
      ctx.fillStyle = '#fbbf24';
      ctx.fillRect(Math.max(0, Math.min(width - 1.5, playX)), 0, 1.5, height);
    }

    ctx.restore();
  }, [waveform, progress, duration, loopA, loopB]);

  const seekAtClientX = useCallback(
    (clientX: number) => {
      const canvas = canvasRef.current;
      const el = audioRef.current;
      if (!canvas || !el || duration <= 0) return;
      const rect = canvas.getBoundingClientRect();
      if (rect.width <= 0) return;
      const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
      el.currentTime = ratio * duration;
      setCurrentTime(el.currentTime);
    },
    [duration]
  );


  const handleExportWav = () => {
    const buf = decodedBufferRef.current;
    if (!buf) return;
    const channels: Float32Array[] = [];
    for (let c = 0; c < buf.numberOfChannels; c += 1) {
      channels.push(buf.getChannelData(c));
    }
    const isTrimmed = loopA !== null && loopB !== null && loopB > loopA;
    const wavBytes = encodePcm16Wav(
      channels,
      buf.sampleRate,
      isTrimmed ? loopA : undefined,
      isTrimmed ? loopB : undefined,
    );
    const blob = new Blob([wavBytes.buffer as ArrayBuffer], { type: 'audio/wav' });
    const url = URL.createObjectURL(blob);
    const stem = filename.replace(/\.[^.]+$/, '') || 'audio';
    const a = document.createElement('a');
    a.href = url;
    a.download = isTrimmed ? `${stem}-trim.wav` : `${stem}.wav`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1500);
  };

  const togglePlay = () => {
    const el = audioRef.current;
    if (!el) return;
    if (el.paused) {
      void el.play().catch(() => {});
    } else {
      el.pause();
    }
  };

  const restartAudio = () => {
    const el = audioRef.current;
    if (!el) return;
    el.currentTime = 0;
    setCurrentTime(0);
    setLoopA(null);
    setLoopB(null);
    setSemitones(0);
    if (el.paused) {
      void el.play().catch(() => {});
    }
  };

  return (
    <div data-testid="game-audio-player" className="p-3.5 bg-[#07090E] space-y-2.5">
      {/* Header + Audio Telemetry Badges */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-9 h-9 rounded-xl border border-amber-400/30 bg-amber-500/12 flex items-center justify-center text-amber-200 shrink-0">
            <Music className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <div className="font-mono text-xs text-white truncate">{filename}</div>
            <div className="flex flex-wrap items-center gap-1.5 font-mono text-[9.5px] text-zinc-400 tabular-nums">
              <span>
                {formatAudioTimestamp(currentTime)} / {formatAudioTimestamp(duration)}
              </span>
              {meta && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>{(meta.sampleRate / 1000).toFixed(meta.sampleRate % 1000 === 0 ? 0 : 1)}kHz</span>
                  <span aria-hidden="true">·</span>
                  <span>{meta.channels === 1 ? 'Mono' : meta.channels === 2 ? 'Stereo' : `${meta.channels}ch`}</span>
                </>
              )}
            </div>
          </div>
        </div>

        {waveform && (
          <span
            title={
              waveform.clipping
                ? 'Peak amplitude hits 0 dBFS (possible digital clipping)'
                : 'Peak amplitude in dBFS'
            }
            className={`px-1.5 py-0.5 rounded border font-mono text-[9.5px] tabular-nums shrink-0 ${
              waveform.clipping
                ? 'border-rose-400/50 bg-rose-500/20 text-rose-200'
                : 'border-white/12 bg-white/[0.04] text-zinc-300'
            }`}
          >
            {waveform.clipping ? 'CLIP ' : ''}
            {waveform.peakDbfs.toFixed(1)} dB
          </span>
        )}
      </div>

      {/* Interactive Waveform Canvas */}
      {!decodeFailed && (
        <div
          data-testid="audio-waveform-canvas-wrap"
          className="relative h-[96px] w-full rounded-lg border border-white/[0.08] bg-[#0B0F18] overflow-hidden select-none"
        >
          {decoding ? (
            <div className="w-full h-full flex items-center justify-center gap-2 text-zinc-400">
              <Loader2 className="w-4 h-4 motion-safe-only animate-spin text-amber-300" />
              <span className="font-mono text-[10.5px]">Decoding waveform…</span>
            </div>
          ) : (
            <canvas
              ref={canvasRef}
              aria-label={`Audio waveform for ${filename}`}
              onPointerDown={(e) => {
                draggingRef.current = true;
                (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
                seekAtClientX(e.clientX);
              }}
              onPointerMove={(e) => {
                if (!draggingRef.current) return;
                seekAtClientX(e.clientX);
              }}
              onPointerUp={() => {
                draggingRef.current = false;
              }}
              className="w-full h-full block cursor-pointer"
            />
          )}
        </div>
      )}

      {/* Hidden (or fallback visible) native audio element */}
      <audio
        ref={audioRef}
        key={`${src}-${reloadNonce}`}
        src={src}
        controls={decodeFailed}
        loop={loop}
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onEnded={() => setPlaying(false)}
        onLoadedMetadata={(e) => {
          const d = e.currentTarget.duration;
          if (Number.isFinite(d) && d > 0) setDuration(d);
        }}
        onTimeUpdate={(e) => setCurrentTime(e.currentTarget.currentTime)}
        className={decodeFailed ? 'w-full h-9' : 'hidden'}
      />

      {/* Transport + Speed Controls */}
      <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
        <div className="flex items-center gap-1">
          {!decodeFailed && (
            <>
              <button
                type="button"
                onClick={togglePlay}
                aria-label={playing ? 'Pause audio' : 'Play audio'}
                className="h-6 px-2 rounded-md border border-amber-400/45 bg-amber-500/20 hover:bg-amber-500/30 text-amber-100 inline-flex items-center gap-1 font-mono text-[10px] cursor-pointer transition-colors"
              >
                {playing ? <Pause className="w-3 h-3" /> : <Play className="w-3 h-3" />}
                <span>{playing ? 'Pause' : 'Play'}</span>
              </button>
              <button
                type="button"
                onClick={restartAudio}
                title="Replay from start"
                className="w-6 h-6 rounded-md border border-white/10 bg-white/[0.03] hover:bg-white/[0.08] text-zinc-300 hover:text-white inline-flex items-center justify-center cursor-pointer transition-colors"
              >
                <RotateCcw className="w-3 h-3" />
              </button>
              <button
                type="button"
                onClick={() => setMuted((m) => !m)}
                aria-pressed={muted}
                title={muted ? 'Unmute' : 'Mute'}
                className={`w-6 h-6 rounded-md border inline-flex items-center justify-center cursor-pointer transition-colors ${
                  muted
                    ? 'border-rose-400/45 bg-rose-500/18 text-rose-200'
                    : 'border-white/10 bg-white/[0.03] text-zinc-300 hover:text-white'
                }`}
              >
                {muted ? <VolumeX className="w-3 h-3" /> : <Volume2 className="w-3 h-3" />}
              </button>
            </>
          )}
          <button
            type="button"
            onClick={onToggleLoop}
            aria-pressed={loop}
            className={`h-6 px-2 rounded-md border font-mono text-[10px] inline-flex items-center gap-1 cursor-pointer transition-colors ${
              loop
                ? 'border-amber-400/45 bg-amber-500/18 text-amber-100'
                : 'border-white/10 bg-white/[0.03] text-zinc-400 hover:text-white'
            }`}
          >
            <Repeat className="w-3 h-3" />
            <span>Loop</span>
          </button>
        </div>

        <div className="flex items-center gap-1">
          {[0.5, 1, 1.5, 2].map((r) => (
            <button
              key={r}
              type="button"
              onClick={() => onChangeRate(r)}
              className={`h-6 px-1.5 rounded-md border font-mono text-[10px] cursor-pointer transition-colors ${
                rate === r
                  ? 'border-[rgba(var(--ui-accent-rgb),0.55)] bg-[rgba(var(--ui-accent-rgb),0.18)] text-white'
                  : 'border-white/10 bg-white/[0.03] text-zinc-400 hover:text-white'
              }`}
            >
              {r}x
            </button>
          ))}
        </div>
      </div>

      {/* A-B Loop Region + Semitone Pitch Variation */}
      <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-white/[0.06]">
        <div className="flex items-center gap-1">
          <button
            type="button"
            data-testid="audio-set-loop-a"
            onClick={() => {
              const t = audioRef.current?.currentTime ?? currentTime;
              setLoopA(t);
              if (loopB !== null && loopB <= t) setLoopB(null);
            }}
            title="Set A-B loop start (A) at playhead"
            className={`h-5 px-1.5 rounded border font-mono text-[9.5px] cursor-pointer transition-colors ${
              loopA !== null
                ? 'border-cyan-400/50 bg-cyan-500/20 text-cyan-100'
                : 'border-white/10 bg-white/[0.03] text-zinc-400 hover:text-white'
            }`}
          >
            {loopA !== null ? `A ${formatAudioTimestamp(loopA)}` : 'Set A'}
          </button>
          <button
            type="button"
            data-testid="audio-set-loop-b"
            onClick={() => {
              const t = audioRef.current?.currentTime ?? currentTime;
              if (loopA === null) {
                setLoopA(0);
              }
              setLoopB(t);
            }}
            title="Set A-B loop end (B) at playhead"
            className={`h-5 px-1.5 rounded border font-mono text-[9.5px] cursor-pointer transition-colors ${
              loopB !== null
                ? 'border-cyan-400/50 bg-cyan-500/20 text-cyan-100'
                : 'border-white/10 bg-white/[0.03] text-zinc-400 hover:text-white'
            }`}
          >
            {loopB !== null ? `B ${formatAudioTimestamp(loopB)}` : 'Set B'}
          </button>
          {(loopA !== null || loopB !== null) && (
            <button
              type="button"
              onClick={() => {
                setLoopA(null);
                setLoopB(null);
              }}
              className="h-5 px-1.5 rounded border border-white/10 bg-white/[0.03] font-mono text-[9.5px] text-zinc-400 hover:text-white cursor-pointer"
            >
              Clear
            </button>
          )}
          {hasDecodedAudio && (
            <button
              type="button"
              data-testid="audio-export-wav"
              onClick={handleExportWav}
              title={
                loopA !== null && loopB !== null && loopB > loopA
                  ? `Export A-B trimmed region (${formatAudioTimestamp(loopA)}–${formatAudioTimestamp(loopB)}) as PCM16 .wav`
                  : 'Export decoded audio as PCM16 .wav'
              }
              className="h-5 px-1.5 rounded border border-emerald-400/40 bg-emerald-500/15 hover:bg-emerald-500/25 font-mono text-[9.5px] text-emerald-200 hover:text-white inline-flex items-center gap-1 cursor-pointer transition-colors"
            >
              <Download className="w-2.5 h-2.5" />
              <span>{loopA !== null && loopB !== null && loopB > loopA ? 'Export A–B' : 'WAV'}</span>
            </button>
          )}
        </div>

        <label className="flex items-center gap-1.5 font-mono text-[9.5px] text-zinc-400" title="Audition SFX pitch shift in semitones">
          <span>Pitch</span>
          <input
            type="range"
            data-testid="audio-pitch-slider"
            min={-6}
            max={6}
            step={1}
            value={semitones}
            onChange={(e) => setSemitones(Number(e.target.value))}
            className="w-16 accent-amber-400 cursor-pointer"
          />
          <button
            type="button"
            onClick={() => setSemitones(0)}
            title="Click to reset pitch to 0st"
            className="tabular-nums text-zinc-200 hover:text-white w-8 text-right cursor-pointer"
          >
            {semitones > 0 ? `+${semitones}` : semitones}st
          </button>
        </label>
      </div>
    </div>
  );
}
