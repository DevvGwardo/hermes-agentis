export interface ShaderPreset {
  id: string;
  label: string;
  description: string;
  paramLabels: [string, string, string];
  defaultParams: [number, number, number];
  fragmentSource: string;
}

export const DEFAULT_VERTEX_SHADER = `attribute vec2 a_pos;
varying vec2 v_uv;
void main() {
  v_uv = a_pos * 0.5 + 0.5;
  gl_Position = vec4(a_pos, 0.0, 1.0);
}`;

export const GAME_SHADER_PRESETS: ReadonlyArray<ShaderPreset> = [
  {
    id: 'water-caustics',
    label: 'Water',
    description: 'Stylized ocean waves and animated caustic shimmer',
    paramLabels: ['Speed', 'Scale', 'Foam'],
    defaultParams: [0.55, 0.5, 0.45],
    fragmentSource: `precision highp float;
uniform float u_time;
uniform vec2 u_resolution;
uniform vec2 u_mouse;
uniform float u_param1;
uniform float u_param2;
uniform float u_param3;
varying vec2 v_uv;

float wave(vec2 p, float t) {
  float a = sin(p.x * 3.1 + t) * cos(p.y * 2.7 - t * 0.8);
  float b = sin((p.x + p.y) * 4.3 - t * 1.3);
  float c = cos((p.x - p.y) * 5.2 + t * 0.9);
  return (a + b + c) / 3.0;
}

void main() {
  vec2 uv = v_uv;
  float scale = mix(3.0, 14.0, u_param2);
  float t = u_time * mix(0.3, 2.5, u_param1);
  vec2 p = uv * scale + (u_mouse - 0.5) * 2.0;

  float w1 = wave(p, t);
  float w2 = wave(p * 1.65 + vec2(w1 * 0.8, -w1 * 0.6), -t * 1.1);
  float caustic = pow(clamp(1.0 - abs(w1 - w2), 0.0, 1.0), 4.0);

  vec3 deep = vec3(0.02, 0.14, 0.28);
  vec3 shallow = vec3(0.04, 0.46, 0.62);
  vec3 col = mix(deep, shallow, clamp(w1 * 0.5 + 0.5, 0.0, 1.0));
  col += vec3(0.55, 0.92, 1.0) * caustic * mix(0.25, 1.35, u_param3);

  gl_FragColor = vec4(col, 1.0);
}`,
  },
  {
    id: 'hologram-scan',
    label: 'Holo',
    description: 'Sci-fi scanline hologram with radial Fresnel glow',
    paramLabels: ['Scanlines', 'Glitch', 'Pulse'],
    defaultParams: [0.5, 0.3, 0.6],
    fragmentSource: `precision highp float;
uniform float u_time;
uniform vec2 u_resolution;
uniform vec2 u_mouse;
uniform float u_param1;
uniform float u_param2;
uniform float u_param3;
varying vec2 v_uv;

float hash(float n) { return fract(sin(n) * 43758.5453); }

void main() {
  vec2 uv = v_uv;
  vec2 p = (uv - 0.5) * vec2(u_resolution.x / max(u_resolution.y, 1.0), 1.0);
  float r = length(p);

  float row = floor(uv.y * 40.0);
  float jitter = (hash(row + floor(u_time * 12.0)) - 0.5) * 0.06 * u_param2;
  float ring = smoothstep(0.42, 0.36, abs(r - 0.28 + jitter * 0.5));
  float core = smoothstep(0.34, 0.05, r);
  float fresnel = pow(clamp(r * 2.1, 0.0, 1.0), 2.5) * smoothstep(0.52, 0.35, r);

  float density = mix(30.0, 140.0, u_param1);
  float scan = 0.65 + 0.35 * sin(uv.y * density - u_time * 6.0);
  float pulse = 0.75 + 0.25 * sin(u_time * mix(1.0, 8.0, u_param3));

  vec3 cyan = vec3(0.12, 0.85, 1.0);
  vec3 violet = vec3(0.45, 0.35, 1.0);
  vec3 col = mix(cyan, violet, uv.y) * (core * 0.65 + fresnel * 1.4 + ring * 0.5) * scan * pulse;
  col += vec3(0.01, 0.03, 0.06);

  gl_FragColor = vec4(col, 1.0);
}`,
  },
  {
    id: 'toon-fire',
    label: 'Fire',
    description: 'Cel-shaded procedural flame VFX',
    paramLabels: ['Intensity', 'Turbulence', 'Steps'],
    defaultParams: [0.65, 0.55, 0.4],
    fragmentSource: `precision highp float;
uniform float u_time;
uniform vec2 u_resolution;
uniform vec2 u_mouse;
uniform float u_param1;
uniform float u_param2;
uniform float u_param3;
varying vec2 v_uv;

float hash(vec2 p) {
  return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
}

float noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x),
    mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x),
    u.y
  );
}

float fbm(vec2 p) {
  float v = 0.0;
  float a = 0.5;
  for (int i = 0; i < 4; i++) {
    v += a * noise(p);
    p *= 2.05;
    a *= 0.5;
  }
  return v;
}

void main() {
  vec2 uv = v_uv;
  float turb = mix(2.0, 7.0, u_param2);
  float n = fbm(vec2(uv.x * turb, uv.y * turb - u_time * 3.2));
  float center = 1.0 - abs(uv.x - 0.5) * 2.2;
  float heat = (1.0 - uv.y) * mix(0.7, 1.4, u_param1) + (n - 0.45) * 0.85 + center * 0.35 - 0.35;

  float bands = mix(3.0, 8.0, u_param3);
  float q = floor(clamp(heat, 0.0, 1.0) * bands) / bands;

  vec3 bg = vec3(0.04, 0.03, 0.06);
  vec3 red = vec3(0.88, 0.18, 0.08);
  vec3 orange = vec3(1.0, 0.55, 0.08);
  vec3 yellow = vec3(1.0, 0.94, 0.55);

  vec3 col = bg;
  if (q > 0.18) col = red;
  if (q > 0.45) col = orange;
  if (q > 0.72) col = yellow;

  gl_FragColor = vec4(col, 1.0);
}`,
  },
  {
    id: 'dissolve-burn',
    label: 'Dissolve',
    description: 'Noise dissolve threshold with glowing ember edge',
    paramLabels: ['Threshold', 'Edge Width', 'Noise Scale'],
    defaultParams: [0.48, 0.35, 0.5],
    fragmentSource: `precision highp float;
uniform float u_time;
uniform vec2 u_resolution;
uniform vec2 u_mouse;
uniform float u_param1;
uniform float u_param2;
uniform float u_param3;
varying vec2 v_uv;

float hash(vec2 p) { return fract(sin(dot(p, vec2(41.1, 289.7))) * 43758.5453); }

float noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x),
    mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x),
    u.y
  );
}

void main() {
  vec2 uv = v_uv;
  float sc = mix(4.0, 18.0, u_param3);
  float n = noise(uv * sc) * 0.65 + noise(uv * sc * 2.1 + 3.7) * 0.35;
  float cut = clamp(u_param1 + sin(u_time * 0.9) * 0.18, 0.05, 0.95);
  float edgeW = mix(0.02, 0.14, u_param2);

  vec3 surface = mix(vec3(0.14, 0.18, 0.28), vec3(0.26, 0.36, 0.52), uv.y);
  vec3 ember = vec3(1.0, 0.42, 0.08);
  vec3 voidCol = vec3(0.03, 0.04, 0.06);

  float alive = smoothstep(cut - 0.01, cut + 0.01, n);
  float edge = smoothstep(cut - edgeW, cut, n) * (1.0 - smoothstep(cut, cut + edgeW, n));

  vec3 col = mix(voidCol, surface, alive) + ember * edge * 2.4;
  gl_FragColor = vec4(col, 1.0);
}`,
  },
];

/**
 * Formats a raw WebGL shader info log into a compact single-line or multi-line error summary.
 */
export function formatGlslCompileError(rawLog: string): string {
  const cleaned = rawLog
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(0, 3)
    .join(' · ');
  return cleaned || 'Shader compilation failed';
}

const GLSL_LANG_RE = /^(glsl|frag|fragment|fs|shader|webgl)$/i;

/**
 * Detects whether a fenced code block in chat is a runnable GLSL fragment shader
 * suitable for one-click loading into the right-side GLSL Shader Playground.
 */
export function isGlslFragmentBlock(language: string, code: string): boolean {
  const trimmed = code.trim();
  if (!trimmed || trimmed.length > 64_000) return false;
  const langMatch = GLSL_LANG_RE.test(language.trim());
  const hasMain = /void\s+main\s*\(/.test(trimmed);
  const hasFragOut = /\bgl_FragColor\b/.test(trimmed);
  if (langMatch && hasMain && hasFragOut) return true;
  if (!language.trim() && hasMain && hasFragOut && /\bprecision\s+(lowp|mediump|highp)\s+float\b/.test(trimmed)) {
    return true;
  }
  return false;
}
