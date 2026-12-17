/** One piece of message text: plain text, or something that looks like a file path (`label` is what the owner reads, `path` is what is looked up). */
export type PathPart = { kind: "text"; text: string } | { kind: "path"; label: string; path: string; line: number | null };

/** Most paths one message looks up (the server answers up to 50 in one call). */
export const MAX_PATHS = 20;
/** Most previews one message shows. */
export const MAX_PATH_PREVIEWS = 3;
// A path segment has no space, quote or bracket; a path is absolute (`/a/b`, `~/a`, `./a`, `../a`) or relative with a slash.
const SEG = String.raw`[\w.@+%-]+`;
const PATH = new RegExp(String.raw`(?<![\w/.:~@+%-])((?:~|\.{1,2})?(?:/${SEG})+|${SEG}(?:/${SEG})+)(?::(\d+)(?::\d+)?)?`, "g");
const HAS_EXTENSION = /\.[A-Za-z][A-Za-z0-9]{0,7}$/;
const TRAILING = /[.\-+%@]+$/;

/** True for a match worth looking up: a relative path must end in a file name with an extension ("and/or" is not a file); a lone `/word` (a slash command) is not a path. */
function plausible(path: string): boolean {
  const segments = path.split("/").filter(Boolean);
  if (path.startsWith("/") || path.startsWith("~") || path.startsWith(".")) return segments.length > 1 || HAS_EXTENSION.test(path);
  return HAS_EXTENSION.test(path);
}

/** Splits text into text and path parts. Anything it takes for a path may still not exist: the page asks the server before it links one. */
export function splitPaths(text: string): PathPart[] {
  const out: PathPart[] = [];
  let last = 0;
  const pushText = (to: number) => { if (to > last) out.push({ kind: "text", text: text.slice(last, to) }); };
  for (const m of text.matchAll(PATH)) {
    const path = m[1]!.replace(TRAILING, "");
    if (!path || !plausible(path)) continue;
    // The trailing punctuation that was cut stays text; a `:line` only counts when nothing was cut before it.
    const cut = path.length !== m[1]!.length;
    const line = !cut && m[2] !== undefined ? Number(m[2]) : null;
    const label = line === null ? path : m[0];
    pushText(m.index);
    out.push({ kind: "path", label, path, line });
    last = m.index + label.length;
  }
  pushText(text.length);
  return out;
}

// Media and documents come first, so a message that names many source files still shows its recording or its PDF.
const PREVIEW_ORDER = ["pdf", "audio", "video", "image", "markdown", "text"];

/** The files to preview under a message: each distinct file that has a preview, in kind order then as mentioned, at most MAX_PATH_PREVIEWS. */
export function previewFiles<T extends { real: string; preview: string | null }>(parts: readonly PathPart[], infos: ReadonlyMap<string, T>): T[] {
  const seen = new Set<string>();
  const files = parts.flatMap((p) => {
    const info = p.kind === "path" ? infos.get(p.path) : undefined;
    if (!info || info.preview === null || seen.has(info.real)) return [];
    seen.add(info.real);
    return [info];
  });
  return files.sort((a, b) => PREVIEW_ORDER.indexOf(a.preview!) - PREVIEW_ORDER.indexOf(b.preview!)).slice(0, MAX_PATH_PREVIEWS);
}

/** The distinct paths in parts, at most MAX_PATHS. */
export const candidatePaths = (parts: readonly PathPart[]): string[] => [...new Set(parts.flatMap((p) => (p.kind === "path" ? [p.path] : [])))].slice(0, MAX_PATHS);
