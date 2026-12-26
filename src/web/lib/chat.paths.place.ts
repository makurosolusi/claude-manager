import { previewFiles, splitPaths, type PathPart } from "./chat.paths.ts";
import type { FileInfo } from "./chat.paths.lookup.ts";
import { leadItems, lineCaption, replyPictures, type PictureWords, type ReplyPictures } from "./picture.words.ts";

/** What one block of a message shows: its own text unless `hidden` (the previews stand for it), then `previews`. */
export interface Placed {
  hidden: boolean;
  previews: FileInfo[];
  /** The message's words for its pictures, by the file's real path. */
  words?: ReadonlyMap<string, PictureWords>;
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

/** True for a picture, video or sound the chat previews. */
const isMedia = (info: FileInfo | undefined): boolean => info?.preview === "image" || info?.preview === "video" || info?.preview === "audio";

/**
 * True for a line that is only previewable path(s), or only words for pictures (beside one, or listing those below): it is
 * set apart, so its previews can take its place.
 */
export const standsAlone = (line: string, infos: ReadonlyMap<string, FileInfo>): boolean => {
  if (onlyPreviews(line, infos) !== null) return true;
  const own = lineCaption(line.trim());
  return own ? own.whole && isMedia(infos.get(own.path)) : leadItems(line.trim()).length > 1;
};

/** `onlyPreviews`, where a line whose words moved to the cards counts as nothing but its pictures. */
function replaced(source: string, infos: ReadonlyMap<string, FileInfo>, used: ReplyPictures["used"], chosen: ReadonlySet<string>): FileInfo[] | null {
  if (FENCE.test(source)) return null;
  const files: FileInfo[] = [];
  let listed = false;
  for (const line of source.split("\n")) {
    if (!line.trim()) continue;
    const moved = used.get(line.trim());
    if (moved) {
      const theirs = moved.paths.map((p) => infos.get(p));
      if (theirs.every((i) => isMedia(i) && chosen.has(i!.real))) {
        if (moved.lead) listed = true;
        else files.push(...(theirs as FileInfo[]));
        continue;
      }
    }
    const only = onlyPreviews(line, infos);
    if (only) files.push(...only);
    else if (!ONLY_DECORATION.test(line)) return null;
  }
  return files.length || listed ? files : null;
}

/**
 * Where each previewed file goes: at the block that first names it. A block of only paths is replaced by its previews
 * (a run of such blocks shows them together); a file past the message's limit keeps its block's text, so it stays clickable.
 */
export function planPreviews(sources: readonly string[], infos: ReadonlyMap<string, FileInfo>): Placed[] {
  const chosen = new Set(previewFiles(splitPaths(sources.join("\n")), infos).map((i) => i.real));
  const placed = new Set<string>();
  let run: Placed | null = null;
  const said = replyPictures(sources.join("\n"));
  const words = new Map<string, PictureWords>();
  for (const [path, w] of said.words) { const info = infos.get(path); if (info) words.set(info.real, w); }
  return sources.map((source) => {
    const mine: FileInfo[] = [];
    for (const p of pathsIn(source)) {
      const info = p.kind === "path" ? infos.get(p.path) : undefined;
      if (!info || !chosen.has(info.real) || placed.has(info.real)) continue;
      placed.add(info.real);
      mine.push(info);
    }
    const all = replaced(source, infos, said.used, chosen);
    if (all && all.every((i) => mine.some((m) => m.real === i.real))) {
      // A lead line alone: its words are on the cards below, and pictures before it keep their own row.
      if (!mine.length && !all.length) {
        run = null;
        return { hidden: true, previews: [] };
      }
      if (run) {
        run.previews.push(...mine);
        return { hidden: true, previews: [] };
      }
      return (run = { hidden: true, previews: mine, words });
    }
    run = null;
    return { hidden: false, previews: mine, words };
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
