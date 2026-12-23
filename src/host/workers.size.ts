// A worker's size label and file scope, read from the brief a manager wrote ("size S (≈60 min)", "Own: a.ts, src/b/*"),
// and the two plain warnings built from them: running past twice its size, and editing files outside its Own list.

/** Minutes a size label stands for when the brief gives no "≈N min". */
export const SIZE_MINUTES = { XS: 15, S: 60, M: 240 } as const;
export type SizeLabel = keyof typeof SIZE_MINUTES;
/** A worker is warned about once it runs past this many times its size. */
export const OVER_SIZE_FACTOR = 2;
/** Outside-brief paths kept per worker, and how many the warning names before "(+N)". */
export const OUTSIDE_KEEP = 20;
const OUTSIDE_NAMED = 2;
/** Files kept per worker with the time it last changed them. */
const EDITS_KEEP = 50;
const EDIT_TOOLS = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);

export interface Sized { size: SizeLabel; minutes: number; own: string[] }

/** "size M" with its minutes right after it: "size M (≈240 min)" or "S ≈60 min". */
const SIZE_RE = /\bsize\s+(XS|S|M)\b(?:\s*\(?\s*[≈~]\s*(\d+)\s*min)?/i;
const OWN_RE = /^[\s*_>-]*Own\**\s*:\**\s*(.*)$/im;
const BULLET_RE = /^\s*[-*•]\s+\S/;
const PATH_TOKEN = /[\w.*/@-]*\*[\w.*/@-]*|[\w.@-]+\/[\w.*/@-]*|[\w@-]+(?:\.[\w@-]+)*\.[A-Za-z0-9]{2,}/g;

/** The size, expected minutes and Own globs of a brief, or null when it names no size. */
export function sizeOf(prompt: string): Sized | null {
  const m = SIZE_RE.exec(prompt);
  const size = m?.[1]?.toUpperCase() as SizeLabel | undefined;
  if (!size) return null;
  const explicit = Number(m?.[2]);
  return { size, minutes: explicit > 0 ? explicit : SIZE_MINUTES[size], own: [...new Set(ownText(prompt).match(PATH_TOKEN) ?? [])] };
}

/** The Own line plus the bullet lines right under it, cut at "Don't touch". */
function ownText(prompt: string): string {
  const m = OWN_RE.exec(prompt);
  if (!m) return "";
  const lines = [m[1] ?? ""];
  for (const l of prompt.slice(m.index + m[0].length).split("\n").slice(1)) {
    if (!BULLET_RE.test(l)) break;
    lines.push(l.replace(/^\s*[-*•]\s+/, ""));
  }
  return lines.join("\n").split(/don'?t touch/i)[0] ?? "";
}

/** True when `path` falls under `glob` (a file, a folder, or a pattern with * and **), matched from any folder of the path. */
export function matchesOwn(glob: string, path: string): boolean {
  const g = glob.replace(/^\.\//, "").replace(/\/+$/, "");
  const re = g
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*\*\//g, "\0")
    .replace(/\*\*/g, "\x01")
    .replace(/\*/g, "[^/]*")
    .replace(/\0/g, "(?:.*/)?")
    .replace(/\x01/g, ".*");
  return new RegExp(`(?:^|/)${re}(?:/|$)`).test(path);
}

/** The file an Edit/Write-style call changes, or null for any other call. */
export function editedPath(name: string, input: unknown): string | null {
  if (!EDIT_TOOLS.has(name) || !input || typeof input !== "object") return null;
  const i = input as { file_path?: unknown; notebook_path?: unknown };
  const p = i.file_path ?? i.notebook_path;
  return typeof p === "string" && p ? p : null;
}

/** `outside` plus `path` when the brief has Own globs and none match; same list otherwise. */
export function noteEdit(sized: Sized | null, outside: string[], path: string): string[] {
  if (!sized?.own.length || outside.includes(path) || sized.own.some((g) => matchesOwn(g, path))) return outside;
  return [...outside, path].slice(-OUTSIDE_KEEP);
}

/** Records a worker's Edit/Write call on `rec`: when it changed the file (the newest EDITS_KEEP), and whether that falls outside its brief. */
export function trackEdit(rec: { sized?: Sized | null; outside?: string[]; edits?: Record<string, number> }, tool: string, input: unknown, now: number): void {
  const path = editedPath(tool, input);
  if (!path) return;
  rec.outside = noteEdit(rec.sized ?? null, rec.outside ?? [], path);
  const { [path]: _again, ...others } = rec.edits ?? {};
  rec.edits = Object.fromEntries([...Object.entries(others), [path, now]].slice(-EDITS_KEEP));
}

/** "45 min", "2 h", "2 h 5 min". */
export function duration(min: number): string {
  const m = Math.round(min);
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ""}`;
}

/** The plain warnings of one worker: over its size (only while `live`) and edits outside its brief. */
export function sizeWarnings(sized: Sized | null | undefined, outside: string[] | undefined, startedMs: number, now: number, live: boolean): string[] {
  const out: string[] = [];
  const elapsed = (now - startedMs) / 60_000;
  if (sized && live && elapsed > sized.minutes * OVER_SIZE_FACTOR) out.push(`Over its size: ${sized.size} (≈${sized.minutes} min), running ${duration(elapsed)}`);
  if (outside?.length) {
    const more = outside.length - OUTSIDE_NAMED;
    out.push(`Edited files outside its brief: ${outside.slice(0, OUTSIDE_NAMED).join(", ")}${more > 0 ? ` (+${more})` : ""}`);
  }
  return out;
}
