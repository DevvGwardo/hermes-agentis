import type { BackgroundTask, TerminalEntry } from '../types/hermes';

export interface HandoffBriefOptions {
  channelName?: string;
  topic?: string;
  entries: readonly TerminalEntry[];
  tasks?: readonly BackgroundTask[];
  focus?: string;
  maxChars?: number;
}

export interface HandoffBriefResult {
  prompt: string;
  estimatedTokens: number;
  includedTurns: number;
  referencedFiles: string[];
}

const FILE_PATH_RE =
  /(?:^|[\s`"'(])((?:[a-zA-Z0-9_-]+\/)+[a-zA-Z0-9._-]+\.[a-zA-Z0-9]{1,8})(?=$|[\s`"',):;])/g;

function stripCodeFences(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, '[code block omitted]')
    .replace(/\s+/g, ' ')
    .trim();
}

function truncateClean(text: string, limit: number): string {
  if (text.length <= limit) return text;
  return `${text.slice(0, Math.max(0, limit - 1)).trimEnd()}…`;
}

/**
 * Extracts deduplicated repository/file paths mentioned across recent session entries
 * so a fresh Hermes session knows the active working set without replaying old logs.
 */
export function extractReferencedFiles(entries: readonly TerminalEntry[], limit = 10): string[] {
  const found: string[] = [];
  const seen = new Set<string>();
  for (const item of entries) {
    const text = item.text ?? '';
    FILE_PATH_RE.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = FILE_PATH_RE.exec(text)) !== null) {
      const candidate = match[1];
      if (!candidate || candidate.startsWith('http') || seen.has(candidate)) continue;
      seen.add(candidate);
      found.push(candidate);
    }
  }
  return found.slice(-limit);
}

/**
 * Deterministically compacts a noisy session transcript into a tight, token-budgeted
 * handoff brief for a fresh Hermes Agent session — keeping Hermes's context lean and
 * high-signal without spending an extra LLM turn or bloating system prompts.
 */
export function buildCompactHandoffBrief(opts: HandoffBriefOptions): HandoffBriefResult {
  const maxChars = Math.max(600, Math.min(3600, opts.maxChars ?? 1800));
  const conversation = opts.entries.filter(
    (e) => (e.role === 'user' || e.role === 'hermes') && Boolean(e.text?.trim())
  );

  const recentUsers = conversation
    .filter((e) => e.role === 'user')
    .slice(-3)
    .map((e) => truncateClean(stripCodeFences(e.text), 200));

  const lastHermes = [...conversation]
    .reverse()
    .find((e) => e.role === 'hermes' && !e.streaming);

  const activeTasks = (opts.tasks ?? [])
    .filter((t) => t.status === 'running' || t.status === 'paused')
    .slice(-4)
    .map((t) => `${t.title} (${t.status}${t.progressLabel ? `, ${t.progressLabel}` : ''})`);

  const referencedFiles = extractReferencedFiles(conversation.slice(-16), 8);
  const focus = opts.focus?.trim();

  const lines: string[] = [
    '[Session Handoff — Fresh Context Window]',
    opts.channelName || opts.topic
      ? `Lane: ${opts.channelName || 'session'}${opts.topic ? ` — ${truncateClean(opts.topic, 120)}` : ''}`
      : '',
  ].filter(Boolean);

  if (recentUsers.length > 0) {
    lines.push('Recent objectives:');
    for (const u of recentUsers) {
      lines.push(`- ${u}`);
    }
  }

  if (lastHermes) {
    lines.push(`Last settled state: ${truncateClean(stripCodeFences(lastHermes.text), 380)}`);
  }

  if (referencedFiles.length > 0) {
    lines.push(`Active files: ${referencedFiles.join(', ')}`);
  }

  if (activeTasks.length > 0) {
    lines.push(`Open tasks: ${activeTasks.join(' | ')}`);
  }

  if (focus) {
    lines.push(`Next focus: ${truncateClean(focus, 280)}`);
  } else {
    lines.push('Continue from this clean baseline; confirm readiness or proceed with the next step.');
  }

  const prompt = truncateClean(lines.join('\n'), maxChars);
  return {
    prompt,
    estimatedTokens: Math.max(1, Math.ceil(prompt.length / 4)),
    includedTurns: conversation.length,
    referencedFiles,
  };
}
