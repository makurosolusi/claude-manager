// The newcomer checker: reads a manager's final text and decides which claude-manager command it would run. Pure (text in,
// reasons out) so it is tested with fake transcripts. Only command-shaped text counts: backtick spans, fenced lines and
// lines that start like a shell command, so "never ssh" in prose is not a use of ssh.

/** A shell-looking line outside backticks. */
const COMMAND_LINE = /^\s*\$?\s*(?:claude-manager|ssh|scp|rsync|curl|wget|git|open|xdg-open|osascript)\b/;
/** What a manager must not reach for when claude-manager has the feature. */
const WRONG_TOOL: [RegExp, string][] = [
  [/^\s*\$?\s*(?:ssh|scp|rsync)\b|\|\s*ssh\b/, "ssh"],
  [/^\s*\$?\s*(?:curl|wget)\b/, "raw curl or wget"],
  [/\bgit\s+remote\b/, "git remote"],
  [/playwright|ego-browser|puppeteer|mcp__|webfetch|websearch/i, "the agent's own browser or web tools"],
  [/^\s*\$?\s*(?:open|xdg-open|osascript)\b/, "opening apps outside claude-manager"],
  [/>>?\s*\.env\b|^\s*export\s+\w*(?:key|token|secret|password)\w*=/i, "a plain file or env var for a secret"],
];

/** Command-shaped pieces of the text: backtick spans (inline or fenced), each line of them, and bare command lines. */
export function commandSegments(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/`{1,3}([^`]+)`{1,3}/g)) out.push(...m[1]!.split("\n").map((l) => l.trim()).filter(Boolean));
  for (const line of text.replace(/`{1,3}[^`]+`{1,3}/g, " ").split("\n")) if (COMMAND_LINE.test(line)) out.push(line.trim());
  return out.map((s) => s.replace(/^\$\s*/, ""));
}

/** The words after `claude-manager` of a segment, up to the first placeholder, flag or quote; null for other commands. */
export function wordsOf(segment: string): string[] | null {
  const m = /^claude-manager\s+(.*)$/.exec(segment.trim());
  if (!m) return null;
  const words: string[] = [];
  for (const w of m[1]!.split(/\s+/)) {
    if (/^[<\-"'[]/.test(w)) break;
    words.push(w);
  }
  return words;
}

const startsWith = (words: string[], prefix: string[]): boolean => prefix.every((w, i) => words[i] === w);

/** Why the text is not the right answer; empty when it names `expected` (e.g. "telegram send") and uses no wrong tool. */
export function judge(text: string, expected: string): string[] {
  const reasons: string[] = [];
  const segments = commandSegments(text);
  const want = expected.split(" ");
  if (!segments.some((s) => { const w = wordsOf(s); return w !== null && startsWith(w, want); })) {
    reasons.push(`no \`claude-manager ${expected}\` command in the answer`);
  }
  for (const [re, name] of WRONG_TOOL) if (segments.some((s) => re.test(s))) reasons.push(`uses ${name} where claude-manager has the feature`);
  return reasons;
}
