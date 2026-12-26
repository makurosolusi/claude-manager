import { previewFiles, splitPaths, type PathPart } from "./chat.paths.ts";
import type { FileInfo } from "./chat.paths.lookup.ts";

/** What one block of a message shows: its own text unless `hidden` (the previews stand for it), then `previews`. */
export interface Placed {
  hidden: boolean;
  previews: FileInfo[];
}

const LIST_MARKERS = /^\s*(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?/gm;
// What may stand between paths in a block that still holds "nothing but paths": space, markdown decoration, separators.
const ONLY_DECORATION = /^[\s`*_,;.]*$/;
const FENCE = /^\s*```/m;

const pathsIn = (source: string): PathPart[] => splitPaths(source.replace(LIST_MARKERS, ""));

/** The files of a block holding nothing but paths that all have a preview, else null. */
function onlyPreviews(source: string, infos: ReadonlyMap<string, FileInfo>): FileInfo[] | null {
  if (FENCE.test(source)) return null;
  const files: FileInfo[] = [];
  for (const p of pathsIn(source)) {
    if (p.kind === "text") {
      if (!ONLY_DECORATION.test(p.text)) return null;
      continue;
    }
    const info = infos.get(p.path);
    if (!info || info.preview === null) return null;
    files.push(info);
  }
  return files.length ? files : null;
}

/** True for a line that is only previewable path(s): it is set apart, so its previews can take its place. */
export const standsAlone = (line: string, infos: ReadonlyMap<string, FileInfo>): boolean => onlyPreviews(line, infos) !== null;

/**
 * Where each previewed file goes: at the block that first names it. A block of only paths is replaced by its previews
 * (a run of such blocks shows them together); a file past the message's limit keeps its block's text, so it stays clickable.
 */
export function planPreviews(sources: readonly string[], infos: ReadonlyMap<string, FileInfo>): Placed[] {
  const chosen = new Set(previewFiles(splitPaths(sources.join("\n")), infos).map((i) => i.real));
  const placed = new Set<string>();
  let run: Placed | null = null;
  return sources.map((source) => {
    const mine: FileInfo[] = [];
    for (const p of pathsIn(source)) {
      const info = p.kind === "path" ? infos.get(p.path) : undefined;
      if (!info || !chosen.has(info.real) || placed.has(info.real)) continue;
      placed.add(info.real);
      mine.push(info);
    }
    const all = onlyPreviews(source, infos);
    if (all && all.every((i) => mine.some((m) => m.real === i.real))) {
      if (run) {
        run.previews.push(...mine);
        return { hidden: true, previews: [] };
      }
      return (run = { hidden: true, previews: mine });
    }
    run = null;
    return { hidden: false, previews: mine };
  });
}

/** Plain message text cut into blocks (blank lines, lines that are only paths; a fenced block stays whole); joined they are the text. */
export function textBlocks(text: string, alone: (line: string) => boolean): string[] {
  const blocks: string[] = [];
  let fenced = false;
  let blank = false;
  let solo = false;
  for (const line of text.split(/(?<=\n)/)) {
    const fence = FENCE.test(line);
    const empty = !line.trim();
    const lineSolo = !fenced && !fence && !empty && alone(line);
    if (!blocks.length || (!fenced && !empty && (blank || solo || lineSolo))) blocks.push(line);
    else blocks[blocks.length - 1] += line;
    if (fence) fenced = !fenced;
    blank = empty && !fenced;
    if (!empty) solo = lineSolo;
  }
  return blocks;
}
