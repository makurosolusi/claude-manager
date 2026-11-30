import { stripCommitMessages, tokenize, type Token } from "./policy.bash.commit.ts";

// Data a shell command carries but does not run, removed before the control, secrets, push and delete scans: a heredoc
// body fed to `cat`/`tee`/`git commit`/`gh pr|issue`, the arguments of `echo`/`printf`, a `grep`/`rg` pattern, and a
// `git commit` message. Classify what a command does, not the words it carries. Hook fast path: no imports but the
// commit stripper, whose tokenizer this reuses.
// Fails closed: when what's left could run or reread that data (a pipe into anything but a text filter, a subshell or
// substitution, `xargs`, `eval`, `source`, an alias or function, a PATH change), only commit messages are stripped.

/** Longer commands are scanned as written (the tokenizer is not linear). */
const MAX_CHARS = 20_000;
const HINT_RE = /<<|echo|printf|grep|\brg\b/;
/** `<<X`, `<<-X`, `<<'X'`, `<<"X"`; the delimiter must end the word (`<<'EO'F` is not read). */
const HEAD_RE = /(?<!<)<<(?!<)(-?)[ \t]*(['"]?)([\w.-]+)\2(?=$|[\s;&|)<>])/g;
/** What makes a heredoc header line unreadable as data: a pipe, a substitution or a process substitution. */
const HEAD_UNSAFE_RE = /[|`]|\$\(|[<>]\(/;
/** An unquoted heredoc body runs these. */
const EXPANDS_RE = /`|\$\(/;
/** Pipe targets that only print what they read. Not sed/awk (they can run commands), xargs, tee or a shell. */
const SINKS = ["head", "tail", "wc", "sort", "uniq", "cut", "tr", "grep", "rg", "cat", "less", "more", "column", "nl", "fold", "jq"];
const PIPE_RE = /\|(\|?)(&?)\s*([^\s;&|()]*)/g;
const UNSAFE_RE = /[()`]|\b(?:xargs|eval|source|alias|function|enable)\b|\bpath=|(?:^|[;&|\n{]\s*)\.\s/i;
const TEXT_TOOLS = ["echo", "printf"];
/** grep/rg options whose value is the pattern, and options whose value is a file or glob (kept: it is what is read). */
const PATTERN_OPTS = ["-e", "--regexp"];
const KEEP_OPTS: Record<string, string[]> = {
  grep: ["-f", "--file", "--include", "--exclude", "--exclude-dir", "--exclude-from"],
  rg: ["-f", "--file", "-g", "--glob", "--iglob", "--ignore-file", "--pre", "--pre-glob"],
};

/** True when the heredoc on `line` (opening at `at`) feeds a command that only stores or sends its text. */
function dataReceiver(line: string, at: number): boolean {
  if (HEAD_UNSAFE_RE.test(line)) return false;
  const ws = line.slice(0, at).split(/;|&&|&/).at(-1)!.trim().split(/\s+/);
  const [w0, w1, w2] = ws;
  return w0 === "cat" || w0 === "tee" || (w0 === "git" && w1 === "commit") ||
    (w0 === "gh" && (w1 === "pr" || w1 === "issue") && ["create", "comment", "edit"].includes(w2 ?? ""));
}

/** The command with each data heredoc's body removed (header and terminator kept); other bodies are kept and skipped. */
export function stripHeredocs(cmd: string): string {
  if (!cmd.includes("<<")) return cmd;
  const lines = cmd.split("\n");
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    out.push(line);
    const heads = [...line.matchAll(HEAD_RE)];
    if (heads.length !== 1) continue; // none, or several on one line: read as commands
    const [, dash, quote, delim] = heads[0]!;
    const end = lines.findIndex((l, j) => j > i && (dash ? l.replace(/^\t+/, "") : l) === delim);
    if (end < 0) continue;
    const body = lines.slice(i + 1, end);
    // A code heredoc's body stays whole, so a heredoc inside it is not mistaken for data.
    if (dataReceiver(line, heads[0]!.index) && (quote || !body.some((l) => EXPANDS_RE.test(l)))) out.push(lines[end]!);
    else out.push(...lines.slice(i + 1, end + 1));
    i = end;
  }
  return out.join("\n");
}

/** Indexes (into `ws`, the words after the command word) of a grep/rg segment's patterns; null when it can't tell. */
function patternWords(tool: string, ws: string[]): number[] | null {
  const keep = KEEP_OPTS[tool]!;
  const hits: number[] = [];
  // Patterns given by option (`-e`, `-f`): every other word is a file. Else the first plain word is the pattern.
  // An option not listed here reads as a flag, so its value may be taken for the pattern: only ever a non-file word.
  let explicit = false;
  let positional = -1;
  for (let i = 0, opts = true; i < ws.length; i++) {
    const w = ws[i]!;
    if (opts && w === "--") opts = false;
    else if (opts && w.startsWith("--")) {
      const name = w.split("=")[0]!;
      explicit ||= PATTERN_OPTS.includes(name) || name === "--file";
      if (w.includes("=")) continue; // glued value: kept
      if (PATTERN_OPTS.includes(w)) hits.push(++i);
      else if (keep.includes(w)) i++;
    } else if (opts && w.length > 1 && w.startsWith("-")) {
      const letters = w.slice(1);
      // A value letter inside a cluster (`-epat`, `-fx`) glues its value on: not read.
      if ([...letters.slice(0, -1)].some((c) => c === "e" || keep.includes(`-${c}`))) return null;
      const last = `-${letters.at(-1)}`;
      explicit ||= PATTERN_OPTS.includes(last) || last === "-f";
      if (PATTERN_OPTS.includes(last)) hits.push(++i);
      else if (keep.includes(last)) i++;
    } else if (positional < 0) positional = i;
  }
  if (!explicit && positional >= 0) hits.push(positional);
  return hits.filter((i) => i < ws.length);
}

/** Word tokens of one segment (between separators) whose text is data. */
function dataTokens(words: Token[]): Token[] {
  const [cmd, ...rest] = words;
  if (!cmd) return [];
  if (TEXT_TOOLS.includes(cmd.value)) return rest;
  if (cmd.value !== "grep" && cmd.value !== "rg") return [];
  const idx = patternWords(cmd.value, rest.map((t) => t.value));
  return idx ? idx.map((i) => rest[i]!) : [];
}

/** The command with every data word of `echo`/`printf`/`grep`/`rg` replaced by `''`; stops where the tokenizer stops. */
function stripTextArgs(cmd: string): string {
  const tokens = tokenize(cmd);
  const data = new Set<Token>();
  let words: Token[] = [];
  for (const t of [...tokens, null]) {
    if (t?.kind === "word") words.push(t);
    else if (t?.kind !== "blank") {
      for (const d of dataTokens(words)) data.add(d);
      words = [];
    }
  }
  return tokens.map((t) => (data.has(t) ? "''" : t.raw)).join("");
}

/** True when nothing left in `out` can run or reread the stripped data. */
function safe(out: string): boolean {
  if (UNSAFE_RE.test(out)) return false;
  for (const m of out.matchAll(PIPE_RE)) {
    if (m[1]) continue; // `||`
    if (m[2] || !SINKS.includes(m[3]!.replace(/['"]/g, ""))) return false;
  }
  return true;
}

/** `cmd` without the data it carries (see the file comment); commit messages are always stripped. */
export function stripData(cmd: string): string {
  const base = stripCommitMessages(cmd);
  if (cmd.length > MAX_CHARS || !HINT_RE.test(cmd)) return base;
  const out = stripTextArgs(stripCommitMessages(stripHeredocs(cmd)));
  return safe(out) ? out : base;
}
