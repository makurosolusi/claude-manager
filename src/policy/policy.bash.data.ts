import { stripCommitMessages, tokenize, type Token } from "./policy.bash.commit.ts";
import { cliCalls } from "./policy.bash.launch.ts";

// Data a shell command carries but does not run, removed before the control, secrets, push and delete scans: a heredoc
// body fed to `cat`/`tee`/`git commit`/`gh pr|issue`, the arguments of `echo`/`printf`, a `grep`/`rg` pattern, and a
// `git commit` message. Classify what a command does, not the words it carries. Hook fast path: no imports but the
// commit stripper, whose tokenizer this reuses, and the import-free launcher scan.
// Fails closed: when what's left could run or reread that data (a pipe into anything but a text filter, a subshell or
// substitution, `xargs`, `eval`, `source`, an alias or function, a PATH change, or a file written and then run), only
// commit messages are stripped.

/** Longer commands are scanned as written (the tokenizer is not linear). */
const MAX_CHARS = 20_000;
const HINT_RE = /<<|echo|printf|grep|\brg\b/;
/** A heredoc header at the start of the text: `<<X`, `<<-X`, `<<'X'`, `<<"X"`; the delimiter must end the word (`<<'EO'F` is not read). */
const HEAD_AT_RE = /^<<(?!<)(-?)[ \t]*(['"]?)([\w.-]+)\2(?=$|[\s;&|)<>])/;
/** Another redirection operator at the start of the text (`>`, `>>`, `>|`, `2>&`, `&>`, `<`): skipped, its target is read on. */
const REDIR_AT_RE = /^(?:\d*|&)(?:>>?|>\||<(?![<(]))&?/;
/** Every redirection with its target, removed before the write-then-run check reads command words. */
const REDIR_ALL_RE = /\d*&?(?:>>?\|?|<)&?[ \t]*[^\s;&|()<>]*/g;
/** File writes: `> f`, `>> f`, `>| f`, `&> f` (not `>&2`), and `tee [opts] f...`. */
const WRITE_RE = /(?:^|[^<>&\d])\d*&?>>?\|?[ \t]*([^\s;&|()<>]+)/g;
const TEE_RE = /(?:^|[\s;&|(])tee((?:[ \t]+[^\s;&|()<>]+)*)/g;
/**
 * A command word that may run a file written earlier in the command: a path (`./s.sh`, `/x`, `~/x`), an interpreter or
 * `source`/`.`. Read through the launchers cliCalls knows (`env`, `sudo`, `nohup`, ...).
 */
const RUNNER_RE = /^(?:(?:\.{1,2}|~)?\/.*|(?:.*\/)?(?:sh|bash|zsh|dash|ksh|fish|python[\d.]*|node|bun|deno|ruby|perl|php|osascript|pwsh|source|\.))$/i;
/** Commands that may name a written file without running it (`git add notes.md`, `ls -l notes.md`). */
const NAMING_OK = ["cat", "ls", "wc", "head", "tail", "diff", "stat", "grep", "rg", "git", "echo", "printf", "tee", "mkdir", "touch"];
/** Files Git or a hook manager runs by themselves later. */
const AUTO_RUN_RE = /(?:^|\/)\.(?:git\/hooks|husky)\//;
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
  const ws = line.slice(0, at).replace(REDIR_ALL_RE, " ").split(/;|&&|&/).at(-1)!.trim().split(/\s+/);
  const [w0, w1, w2] = ws;
  return w0 === "cat" || w0 === "tee" || (w0 === "git" && w1 === "commit") ||
    (w0 === "gh" && (w1 === "pr" || w1 === "issue") && ["create", "comment", "edit"].includes(w2 ?? ""));
}

interface Head { at: number; dash: string; quote: string; delim: string }

/**
 * The heredoc headers bash reads on `line` (which starts outside any quote), found with the tokenizer: only an unquoted,
 * unescaped `<<` word outside a comment counts (`cat x "<<EOF "`, `cat x \<<EOF` and `cat x # <<EOF` have none). Null
 * when the tokenizer stops before the line's end with a `<<` in the unread part: can't tell, so nothing is stripped.
 */
function heredocHeads(line: string): Head[] | null {
  const heads: Head[] = [];
  for (let pos = 0; pos < line.length;) {
    let at = pos;
    let start = true;
    for (const t of tokenize(line.slice(pos))) {
      if (t.kind === "rest") break;
      if (t.kind === "word" && start && t.raw.startsWith("#")) return heads; // a comment: bash reads no further
      start = t.kind !== "word";
      at += t.raw.length;
    }
    const rest = line.slice(at);
    if (!rest) break;
    const head = HEAD_AT_RE.exec(rest);
    const redir = head ? null : REDIR_AT_RE.exec(rest);
    if (head) heads.push({ at, dash: head[1]!, quote: head[2]!, delim: head[3]! });
    else if (!redir?.[0]) return rest.includes("<<") ? null : heads;
    pos = at + (head ?? redir)![0].length;
  }
  return heads;
}

/**
 * The quote still open after `line` (`'`, `"` or ""), given the one open at its start; a comment ends the line.
 * ponytail: `$'...'` and quotes inside `$(...)` are not modelled; a wrong guess only ever leaves a quote open, so the
 * next lines are not read for headers and nothing is stripped.
 */
function quoteAfter(line: string, open: string): string {
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    if (open === "'") open = c === "'" ? "" : open;
    else if (c === "\\") i++;
    else if (open === '"') open = c === '"' ? "" : open;
    else if (c === "'" || c === '"') open = c;
    else if (c === "#" && (i === 0 || /[\s;&|()]/.test(line[i - 1]!))) break;
  }
  return open;
}

/**
 * The command with each data heredoc's body removed (header and terminator kept); other bodies are kept and skipped.
 * A line inside a quote opened earlier is not a header. Several headers on a line, a header that can't be read, or a
 * body with no terminator ends the stripping: the rest stays as written.
 */
export function stripHeredocs(cmd: string): string {
  if (!cmd.includes("<<")) return cmd;
  const lines = cmd.split("\n");
  const out: string[] = [];
  let open = "";
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const heads = open ? [] : heredocHeads(line);
    open = quoteAfter(line, open);
    const end = heads?.length === 1 ? lines.findIndex((l, j) => j > i && (heads[0]!.dash ? l.replace(/^\t+/, "") : l) === heads[0]!.delim) : -1;
    if (!heads || heads.length > 1 || (heads.length === 1 && end < 0)) return [...out, ...lines.slice(i)].join("\n");
    out.push(line);
    if (!heads.length) continue;
    const body = lines.slice(i + 1, end);
    // A code heredoc's body stays whole, so a heredoc inside it is not mistaken for data.
    if (dataReceiver(line, heads[0]!.at) && (heads[0]!.quote || !body.some((l) => EXPANDS_RE.test(l)))) out.push(lines[end]!);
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

/** Files `out` writes (`> f`, `tee f`), quotes and a leading `./` removed; `/dev/null` is not one. */
function writeTargets(out: string): string[] {
  const words = [...out.matchAll(WRITE_RE)].map((m) => m[1]!);
  for (const m of out.matchAll(TEE_RE)) words.push(...m[1]!.trim().split(/\s+/).filter((w) => w && !w.startsWith("-")));
  return words.map((w) => w.replace(/['"]/g, "").replace(/^\.\//, "")).filter((w) => w && w !== "/dev/null");
}

/**
 * True when `out` writes a file and may then run it: a command word that is a path, an interpreter or `source` (fails
 * closed: anywhere in the command), a command other than NAMING_OK that names a written file (`chmod +x s.sh`,
 * `make -f s.mk`), or a write into a Git or husky hooks dir.
 */
function writeThenRun(out: string): boolean {
  const targets = writeTargets(out);
  if (!targets.length) return false;
  if (targets.some((t) => AUTO_RUN_RE.test(t))) return true;
  const words = out.replace(REDIR_ALL_RE, " ");
  if (!cliCalls(words, RUNNER_RE, false, false).next().done) return true;
  return words.split(/[;&|\n()]/).some((seg) => {
    const ws = seg.trim().split(/\s+/).map((w) => w.replace(/['"]/g, "").replace(/^\.\//, ""));
    return !!ws[0] && !NAMING_OK.includes(ws[0]) && ws.some((w) => targets.includes(w));
  });
}

/** True when nothing left in `out` can run or reread the stripped data. */
function safe(out: string): boolean {
  if (UNSAFE_RE.test(out)) return false;
  for (const m of out.matchAll(PIPE_RE)) {
    if (m[1]) continue; // `||`
    if (m[2] || !SINKS.includes(m[3]!.replace(/['"]/g, ""))) return false;
  }
  return !writeThenRun(out);
}

/** `cmd` without the data it carries (see the file comment); commit messages are always stripped. */
export function stripData(cmd: string): string {
  const base = stripCommitMessages(cmd);
  if (cmd.length > MAX_CHARS || !HINT_RE.test(cmd)) return base;
  const out = stripTextArgs(stripCommitMessages(stripHeredocs(cmd)));
  return safe(out) ? out : base;
}
