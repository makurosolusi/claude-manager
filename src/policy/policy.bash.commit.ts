// Commit-message stripping for the owner-only and host-control scans: `git commit -m "docs: explain push"` is not a push.
// Hook fast path: no imports. Fails closed: at the first character it can't read literally (`$`, backtick, backslash,
// a redirection, an unclosed quote) it stops and keeps the rest of the command as is, so the scans still see it.

/** One message form the shell passes literally: `"$(cat <<'X'` … `X` … `)"` with a quoted delimiter. */
const HEREDOC_RE = /^"\$\(cat <<(['"])(\w+)\1\n[\s\S]*?\n\2\n\s*\)"/;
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

/** A shell word made of literal parts only; `single` = exactly one part (or the quoted heredoc). Null when unreadable. */
function readWord(s: string): Token | null {
  const heredoc = HEREDOC_RE.exec(s);
  if (heredoc && (s.length === heredoc[0].length || /[\s;&|)]/.test(s[heredoc[0].length]!))) {
    return { raw: heredoc[0], kind: "word", value: heredoc[0], single: true };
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

/** True when the segment's words so far are `git [global opts] commit`. */
function isGitCommit(words: string[]): boolean {
  if (words[0] !== "git") return false;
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
