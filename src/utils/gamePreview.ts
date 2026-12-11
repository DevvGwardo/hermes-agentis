export interface PlayableDetection {
  playable: boolean;
  kind: 'html' | 'svg' | 'canvas-js' | 'none';
  label: string;
}

const EXTENSION_BY_LANG: Record<string, string> = {
  html: 'html',
  htm: 'html',
  svg: 'svg',
  js: 'js',
  javascript: 'js',
  mjs: 'mjs',
  ts: 'ts',
  typescript: 'ts',
  tsx: 'tsx',
  jsx: 'jsx',
  css: 'css',
  json: 'json',
  glsl: 'glsl',
  wgsl: 'wgsl',
  vert: 'vert',
  frag: 'frag',
  gd: 'gd',
  gdscript: 'gd',
  cs: 'cs',
  csharp: 'cs',
  cpp: 'cpp',
  c: 'c',
  rs: 'rs',
  rust: 'rs',
  py: 'py',
  python: 'py',
  lua: 'lua',
  sh: 'sh',
  bash: 'sh',
  yaml: 'yaml',
  yml: 'yml',
  toml: 'toml',
  md: 'md',
};

const ERROR_OVERLAY_SCRIPT = `<script>
(function(){
  function showErr(msg){
    var el = document.getElementById('__voxcell_err');
    if(!el){
      el = document.createElement('pre');
      el.id = '__voxcell_err';
      el.style.cssText = 'position:fixed;left:8px;right:8px;bottom:8px;margin:0;padding:8px 10px;background:rgba(127,29,29,0.92);color:#fecaca;border:1px solid rgba(248,113,113,0.45);border-radius:8px;font:11px/1.4 monospace;white-space:pre-wrap;z-index:99999;max-height:40vh;overflow:auto;';
      document.body && document.body.appendChild(el);
    }
    el.textContent = (el.textContent ? el.textContent + '\\n' : '') + msg;
  }
  window.addEventListener('error', function(e){
    showErr('RuntimeError: ' + (e.message || 'Unknown error') + (e.lineno ? ' (line ' + e.lineno + ')' : ''));
  });
  window.addEventListener('unhandledrejection', function(e){
    var reason = e.reason && e.reason.message ? e.reason.message : String(e.reason || 'Unhandled rejection');
    showErr('PromiseError: ' + reason);
  });
})();
</script>`;

/**
 * Detects whether a fenced code block can be executed safely inside Voxcell's
 * inline sandboxed game preview iframe.
 */
export function detectPlayableCodeBlock(language: string, code: string): PlayableDetection {
  const lang = language.trim().toLowerCase();
  const trimmed = code.trim();
  if (!trimmed || trimmed.length < 24) {
    return { playable: false, kind: 'none', label: '' };
  }

  if (lang === 'html' || lang === 'htm') {
    const looksInteractive =
      /<canvas\b/i.test(trimmed) ||
      /<script\b/i.test(trimmed) ||
      /<svg\b/i.test(trimmed) ||
      /<!doctype\s+html/i.test(trimmed) ||
      /<html\b/i.test(trimmed);
    if (looksInteractive) {
      return { playable: true, kind: 'html', label: 'HTML5 Preview' };
    }
  }

  if (lang === 'svg' && /<svg\b/i.test(trimmed)) {
    return { playable: true, kind: 'svg', label: 'SVG Preview' };
  }

  if (lang === 'js' || lang === 'javascript') {
    const looksLikeCanvasGame =
      /\brequestAnimationFrame\s*\(/.test(trimmed) &&
      (/\bgetContext\s*\(/.test(trimmed) ||
        /\bctx\s*\./.test(trimmed) ||
        /\bcanvas\s*\./.test(trimmed));
    if (looksLikeCanvasGame) {
      return { playable: true, kind: 'canvas-js', label: 'Canvas Sandbox' };
    }
  }

  return { playable: false, kind: 'none', label: '' };
}

/**
 * Wraps a playable HTML, SVG, or standalone Canvas JS snippet into a complete
 * dark-themed HTML5 document with a non-intrusive runtime error overlay.
 */
export function buildPlayableHtmlDocument(language: string, code: string): string {
  const detection = detectPlayableCodeBlock(language, code);
  const trimmed = code.trim();

  if (detection.kind === 'html') {
    if (/<head\b[^>]*>/i.test(trimmed)) {
      return trimmed.replace(/<head\b[^>]*>/i, (match) => `${match}\n${ERROR_OVERLAY_SCRIPT}`);
    }
    if (/<body\b[^>]*>/i.test(trimmed)) {
      return trimmed.replace(/<body\b[^>]*>/i, (match) => `${match}\n${ERROR_OVERLAY_SCRIPT}`);
    }
    return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<style>html,body{margin:0;padding:0;width:100%;height:100%;background:#090b10;color:#e4e4e7;overflow:hidden;font-family:system-ui,sans-serif;}</style>
${ERROR_OVERLAY_SCRIPT}
</head>
<body>
${trimmed}
</body>
</html>`;
  }

  if (detection.kind === 'svg') {
    return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<style>html,body{margin:0;width:100%;height:100%;background:#090b10;display:flex;align-items:center;justify-content:center;overflow:hidden;}svg{max-width:96vw;max-height:94vh;}</style>
</head>
<body>${trimmed}</body>
</html>`;
  }

  // Standalone Canvas JS harness: provides a responsive #game canvas + 2D ctx
  const safeCode = trimmed.replace(/<\/script>/gi, '<\\/script>');
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<style>
  html,body{margin:0;padding:0;width:100%;height:100%;background:#090b10;overflow:hidden;}
  canvas{display:block;width:100vw;height:100vh;outline:none;}
</style>
${ERROR_OVERLAY_SCRIPT}
</head>
<body>
<canvas id="game" tabindex="0"></canvas>
<script>
const canvas = document.getElementById('game');
const ctx = canvas.getContext('2d');
function __resize(){
  canvas.width = Math.max(320, window.innerWidth);
  canvas.height = Math.max(240, window.innerHeight);
}
__resize();
window.addEventListener('resize', __resize);
canvas.focus();
canvas.addEventListener('pointerdown', () => canvas.focus());
${safeCode}
</script>
</body>
</html>`;
}

/**
 * Infers a clean download filename for a fenced code block based on its
 * language tag and optional filename comment on line 1 (e.g. `// player.ts`).
 */
export function inferDownloadFilename(language: string, code: string): string {
  const firstLine = code.trim().split(/\r?\n/, 1)[0]?.trim() ?? '';
  const commentFile = firstLine.match(
    /^(?:\/\/|#|<!--|\/\*)\s*(?:file:\s*)?([a-zA-Z0-9._/-]+\.[a-zA-Z0-9]{1,8})\b/
  );
  if (commentFile?.[1]) {
    const base = commentFile[1].split('/').pop() ?? '';
    if (base && /^[a-zA-Z0-9._-]+$/.test(base)) {
      return base;
    }
  }

  const lang = language.trim().toLowerCase();
  const ext = EXTENSION_BY_LANG[lang] ?? 'txt';
  const detection = detectPlayableCodeBlock(language, code);
  if (detection.kind === 'html') return 'game-prototype.html';
  if (detection.kind === 'canvas-js') return 'game-canvas.js';
  if (ext === 'glsl' || ext === 'wgsl' || ext === 'frag' || ext === 'vert') {
    return `shader.${ext}`;
  }
  return `snippet.${ext}`;
}
