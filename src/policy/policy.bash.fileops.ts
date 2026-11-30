import type { Capability } from "./policy.types.ts";

// Two shell file operations read as the read/edit caps instead of shell (the steward's backups and diff reports):
// `cp [-p] <file> <file>.bak-YYYY-MM-DD[-n]` (edit) and `diff [-u] <a> <b>` (read). `decide` keeps them read/edit only
// when every path is in the row's scope; anything else stays shell. Hook fast path: no imports.

const BACKUP_SUFFIX_RE = /^\.bak-\d{4}-\d{2}-\d{2}(?:-\d+)?$/;
/** A plain path word: no quote, glob, variable, escape or option; `~` only as a leading `~/`. */
const PATH_WORD_RE = /^(?:~\/)?[\w./@+,-]+$/;
const plain = (ws: string[]) => ws.every((w) => PATH_WORD_RE.test(w) && !w.startsWith("-"));

/** The cap and path operands of one simple segment's words when it is one of the two file operations, else null. */
export function fileOp(ws: string[]): { cap: Capability; paths: string[] } | null {
  const [cmd, ...rest] = ws;
  if (cmd === "cp") {
    const a = rest[0] === "-p" ? rest.slice(1) : rest;
    const ok = a.length === 2 && plain(a) && a[1]!.startsWith(a[0]!) && BACKUP_SUFFIX_RE.test(a[1]!.slice(a[0]!.length));
    return ok ? { cap: "edit", paths: a } : null;
  }
  if (cmd === "diff") {
    const a = rest[0] === "-u" ? rest.slice(1) : rest;
    return a.length === 2 && plain(a) ? { cap: "read", paths: a } : null;
  }
  return null;
}

/**
 * Leaves a shell command's read/edit caps (from fileOp) only when it has path operands (`paths`, null when they can't
 * be resolved) and `inScope` holds for each such cap; else they become shell, as any other command.
 */
export function scopeFileOps(caps: Set<Capability>, paths: string[] | null, inScope: (cap: Capability) => boolean): void {
  const ops = (["read", "edit"] as const).filter((c) => caps.has(c));
  if (!ops.length || (paths?.length && ops.every(inScope))) return;
  for (const c of ops) caps.delete(c);
  caps.add("shell");
}
