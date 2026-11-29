// Shell-ish command splitting for the kill floor (`policy.bash.kill`): segments of words and the command of each.

/** Words that pass the command position on; a kill word anywhere after one is the command (`sudo -u x kill`, `xargs -n 1 kill`). */
const PREFIXES = new Set([
  "sudo", "doas", "env", "nohup", "command", "exec", "builtin", "xargs", "nice", "ionice", "stdbuf", "chrt", "taskset", "time", "timeout",
  "setsid", "then", "do", "else", "!", "{",
]);
/** Commands that stop processes. */
export const KILLERS = ["kill", "pkill", "killall"];
const baseName = (w: string) => w.slice(w.lastIndexOf("/") + 1);
const SEPARATORS = new Set([";", "&", "|", "(", ")", "<", ">", "`", "\n"]);
const ASSIGN_RE = /^[a-z_]\w*=/;

/** Shell-ish split of `cmd` into command segments of words; quotes group words, a quoted word with spaces is re-read as a command (`sh -c '...'`). */
export function segments(cmd: string): string[][] {
  const out: string[][] = [];
  let seg: string[] = [];
  let word = "";
  let quote: string | null = null;
  let inWord = false;
  const endWord = () => {
    if (inWord) {
      seg.push(word);
      if (/\s/.test(word)) out.push(...segments(word));
    }
    word = "";
    inWord = false;
  };
  for (let i = 0; i < cmd.length; i++) {
    const c = cmd[i]!;
    if (quote) {
      if (c === quote) quote = null;
      else word += c;
    } else if (c === "'" || c === '"') {
      quote = c;
      inWord = true;
    } else if (c === "\\" && i + 1 < cmd.length) {
      word += cmd[++i];
      inWord = true;
    } else if (SEPARATORS.has(c) || /\s/.test(c)) {
      endWord();
      if (SEPARATORS.has(c) && seg.length) (out.push(seg), (seg = []));
    } else {
      word += c;
      inWord = true;
    }
  }
  endWord();
  if (seg.length) out.push(seg);
  return out;
}

/** One command of a segment: its program name, arguments, and whether `xargs` feeds it. */
export type Call = { base: string; args: string[]; fed: boolean };

/**
 * The program name and its arguments, after env assignments and launcher words; null for an empty segment. Behind a
 * launcher word any later kill word is the command, since launcher flags may take a value (`nice -n 5 kill`, `xargs -I {}
 * kill {}`); `fed` = an `xargs` hands it its arguments. A non-kill command behind a launcher may be misread; harmless here.
 */
export function commandOf(ws: string[]): Call | null {
  const lead = ws.findIndex((w) => !ASSIGN_RE.test(w));
  if (lead >= 0 && PREFIXES.has(baseName(ws[lead]!))) {
    const k = ws.findIndex((w, j) => j > lead && (KILLERS.includes(baseName(w)) || baseName(w) === "pgrep"));
    if (k >= 0) return { base: baseName(ws[k]!), args: ws.slice(k + 1), fed: ws.slice(lead, k).some((w) => baseName(w) === "xargs") };
  }
  for (let i = 0; i < ws.length; i++) {
    const w = ws[i]!;
    const base = baseName(w);
    if (ASSIGN_RE.test(w) || w.startsWith("-") || PREFIXES.has(base) || (/^\d/.test(w) && ws[i - 1] === "timeout")) continue;
    return { base, args: ws.slice(i + 1), fed: false };
  }
  return null;
}
