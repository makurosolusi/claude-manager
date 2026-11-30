// Commit-message stripping for the owner-only and host-control scans: `git commit -m "docs: explain push"` is not a push.
// Hook fast path: no imports. Fails closed: at the first character it can't read literally (`$`, backtick, backslash,
// a redirection, an unclosed quote) it stops and keeps the rest of the command as is, so the scans still see it.

/** Start of the one message form the shell passes literally: `"$(cat <<'X'` … `X` … `)"` with a quoted delimiter. */
const HEREDOC_HEAD_RE = /^"\$\(cat <<(['"])(\w+)\1\n/;
const HEREDOC_CLOSE_RE = /^\s*\)"/;
const PART_RE = /^(?:'[^']*'|"[^"\\$`]*"|[^\s;&|()<>'"\\$`]+)/;
const PART_VALUE_RE = /^['"]|['"]$/g;
const BLANK_RE = /^[ \t]+/;
const SEPARATORS = ";&|\n()";
const MESSAGE_FLAGS = ["-m", "--message", "-am"];
const MESSAGE_EQ = "--message=";
/** `git` global options that take the next word as their value. */
const GIT_OPTS_WITH_VALUE = ["-C", "-c", "--git-dir", "--work-tree", "--namespace", "--config-env", "--super-prefix"];

type Token = { raw: string; kind: "blank" | "sep" | "word" | "rest"; value: string; single: boolean };

/** Splits into blanks, separators and words; the first unreadable character ends it with one `rest` token. */
function tokenize(cmd: string): Token[] {
  const out: Token[] = [];
  let i = 0;
  while (i < cmd.length) {
    const s = cmd.slice(i);
    const blank = BLANK_RE.exec(s);
    if (blank) {
      out.push({ raw: blank[0], kind: "blank", value: "", single: false });
    } else if (SEPARATORS.includes(s[0]!)) {
      out.push({ raw: s[0]!, kind: "sep", value: "", single: false });
    } else {
      const word = readWord(s);
      if (!word) {
        out.push({ raw: s, kind: "rest", value: "", single: false });
        break;
      }
      out.push(word);
    }
    i += out.at(-1)!.raw.length;
  }
  return out;
}

/**
 * Length of the quoted heredoc message at the start of `s`, or 0. Bash ends the heredoc at the first line equal to the
 * delimiter, so that line must be followed directly by `)"`; anything else (e.g. an early `EOF` line hiding more
 * commands before a second one) is not readable and stays in the command.
 */
function heredocLength(s: string): number {
  const head = HEREDOC_HEAD_RE.exec(s);
  if (!head) return 0;
  const body = s.slice(head[0].length);
  // `\w+` delimiter: no escaping needed. Older bash (macOS 3.2) also ends it at a `X)` line inside `$(…)`: not readable.
  const end = new RegExp(String.raw`(?:^|\n)${head[2]}(\n|\))`).exec(body);
  if (!end || end[1] === ")") return 0;
  const close = HEREDOC_CLOSE_RE.exec(body.slice(end.index + end[0].length));
  return close ? head[0].length + end.index + end[0].length + close[0].length : 0;
}

/** A shell word made of literal parts only; `single` = exactly one part (or the quoted heredoc). Null when unreadable. */
function readWord(s: string): Token | null {
  const len = heredocLength(s);
  if (len && (s.length === len || /[\s;&|)]/.test(s[len]!))) {
    return { raw: s.slice(0, len), kind: "word", value: s.slice(0, len), single: true };
  }
  let raw = "";
  let value = "";
  let parts = 0;
  for (let m = PART_RE.exec(s); m; m = PART_RE.exec(s.slice(raw.length))) {
    raw += m[0];
    value += m[0].replace(PART_VALUE_RE, "");
    parts++;
  }
  const next = s[raw.length];
  if (!parts || (next !== undefined && !/[\s;&|()]/.test(next))) return null;
  return { raw, kind: "word", value, single: parts === 1 };
}

/** More words than this before `commit` are not a commit call a person writes; its message then stays in the scan. */
const MAX_COMMIT_WORDS = 64;

/** True when the segment's words so far are `git [global opts] commit`. */
function isGitCommit(words: string[]): boolean {
  if (words[0] !== "git" || words.length > MAX_COMMIT_WORDS) return false;
  for (let i = 1; i < words.length; i++) {
    const w = words[i]!;
    if (w === "commit") return i === words.length - 1;
    if (!w.startsWith("-")) return false;
    if (GIT_OPTS_WITH_VALUE.includes(w)) i++;
  }
  return false;
}

/**
 * The command with each literal `git commit` message argument (`-m`, `--message`, `--message=`, `-am`) replaced by `''`.
 * Only one-part words count (single-quoted, bare, double-quoted without `$`/backtick/backslash, or the quoted heredoc);
 * anything else stays in place, so the owner-only and host-control scans fail closed.
 */
export function stripCommitMessages(cmd: string): string {
  if (!cmd.includes("commit")) return cmd;
  let out = "";
  let words: string[] = [];
  let inCommit = false;
  let takeNext = false;
  for (const t of tokenize(cmd)) {
    if (t.kind === "sep" || t.kind === "rest") {
      words = [];
      inCommit = takeNext = false;
    } else if (t.kind === "word") {
      if (inCommit && takeNext) {
        takeNext = false;
        if (t.single) {
          out += "''";
          continue;
        }
      } else if (inCommit && MESSAGE_FLAGS.includes(t.value)) {
        takeNext = true;
      } else if (inCommit && t.raw.startsWith(MESSAGE_EQ) && readWord(t.raw.slice(MESSAGE_EQ.length))?.single) {
        out += `${MESSAGE_EQ}''`;
        continue;
      }
      words.push(t.value);
      inCommit ||= isGitCommit(words);
    }
    out += t.raw;
  }
  return out;
}
