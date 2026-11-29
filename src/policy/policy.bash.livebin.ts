import { join } from "node:path";
import { appDir } from "../app.paths.ts";
import { realPathCached } from "./policy.bash.claudecfg.ts";

// The installed binary (`<appDir>/bin/claude-manager`) is the one command agents can always run (v2.1.1), but its path
// holds `.claude-manager`, which the control scan reads as the app dir. This masks the words that are provably harmless.
// Hook fast path: light imports only.

const CLI = "claude-manager";
const BIN_SUFFIX = `/.${CLI}/bin/${CLI}`;
/** Segment delimiters; a segment after `<` or `>` is a redirect target, never a command. */
const SPLIT_RE = /([;&|()<>`])/;
const MASK = "livebin";

/** Lowercased spellings of the live binary: the absolute path, its realpath, and `$HOME`/`${HOME}`/`~` when appDir is the default. */
function liveWords(): Set<string> {
  const abs = join(appDir(), "bin", CLI);
  const words = new Set([abs, realPathCached(abs)].map((w) => w.toLowerCase()));
  if (abs.endsWith(BIN_SUFFIX) && !process.env.CLAUDE_MANAGER_HOME) for (const h of ["$home", "${home}", "~"]) words.add(h + BIN_SUFFIX);
  return words;
}

/**
 * `flat` (lowercased, unquoted) with every harmless use of the live binary replaced by a neutral word: a call at the
 * command position whose arguments are read-only (`isReadOnly`), or `ls`/`stat` of exactly that path. Any other use
 * (an argument of `cat`/`rm`/`cp`, a redirect target, an unread launcher) is left in place and counts as control.
 */
export function maskLiveBinary(flat: string, isReadOnly: (args: string) => boolean): string {
  if (!flat.includes(`/bin/${CLI}`)) return flat;
  const live = liveWords();
  const parts = flat.split(SPLIT_RE);
  return parts.map((seg, i) => {
    if (parts[i - 1] === "<" || parts[i - 1] === ">") return seg;
    return seg.split("\n").map((line) => {
      const [first, ...rest] = line.trim().split(/\s+/);
      if (first && live.has(first)) return isReadOnly(rest.join(" ")) ? line.replace(first, MASK) : line;
      if (first !== "ls" && first !== "stat") return line;
      const files = rest.filter((w) => !w.startsWith("-"));
      return files.length && files.every((w) => live.has(w)) ? rest.reduce((l, w) => (live.has(w) ? l.replace(w, MASK) : l), line) : line;
    }).join("\n");
  }).join("");
}
