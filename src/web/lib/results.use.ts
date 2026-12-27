// Looks up what was shown once, through the same checked routes the file preview uses, and keeps the answer (also over a reload).
import { useEffect, useMemo } from "react";
import { fetchServed, lookupPath, type FileInfo } from "./chat.paths.lookup.ts";
import { useHeld } from "./held.use.ts";
import { documentTitle, keptList, machineMade, mergeShown, openedName, readableName, withOpened, type Mention, type ShownResult } from "./results.shown.ts";
import { heldName } from "./workspace.dock.read.ts";
import { words } from "../../lang/lang.ts";

const SAY = words({ picture: "Picture", recording: "Recording" }, { picture: "Gambar", recording: "Rekaman" });

/** A title is read from this many bytes at the start of a document. */
const TITLE_BYTES = 8 * 1024;
/** A project's files in dot folders belong to tools, not to him. */
const HIDDEN = /(?:^|\/)\./;
const titles = new Map<string, Promise<string | null>>();
const NONE: never[] = [];

/** The document's own title, read once per file and size; null when it has none or cannot be read. */
function titleOf(info: FileInfo): Promise<string | null> {
  if (!/\.(?:md|html?)$/i.test(info.real)) return Promise.resolve(null);
  const key = `${info.real}\0${info.size}`;
  let title = titles.get(key);
  if (!title) {
    title = fetchServed(info.real, TITLE_BYTES).then(async (blob) => documentTitle(info.real, await blob.text()), (err: unknown) => {
      titles.delete(key); // asked again next time
      console.warn(`results: could not read a document's title: ${(err as Error).message}`);
      return null;
    });
    titles.set(key, title);
  }
  return title;
}

/** One mention as a row; null when there is no such file, undefined when the check failed. */
export async function resolveMention(m: Mention, root: string | undefined): Promise<ShownResult | null | undefined> {
  let info: FileInfo | null;
  try {
    info = await lookupPath(root, m.path);
  } catch {
    return undefined; // the lookup logs why
  }
  if (!info || info.dir || (info.rel !== null && HIDDEN.test(info.rel))) return null;
  const media = info.preview === "image" || info.preview === "video" || info.preview === "audio";
  const title = (media && m.caption) || (await titleOf(info))
    || (media && machineMade(info.real) ? SAY()[info.preview === "image" ? "picture" : "recording"] : readableName(info.real));
  return { path: m.path, info, title, ...(m.at ? { at: m.at } : {}) };
}

/** What this chat showed him, newest first; the held list until the lookup answered. */
export function useShownResults(chat: string | undefined, replies: readonly Mention[] = NONE, root: string | undefined): ShownResult[] {
  const opened = useHeld<Mention[]>(chat ? openedName(chat) : null);
  const held = useHeld<ShownResult[]>(chat ? heldName("ui:results.shown", chat) : null);
  const mentions = useMemo(() => withOpened(replies, keptList<Mention>(opened.data) ?? NONE), [replies, opened.data]);
  const key = mentions.map((m) => `${m.path}\t${m.at ?? ""}\t${m.caption ?? ""}`).join("\n");
  const { hold } = held;
  const before = keptList<ShownResult>(held.data) ?? NONE;
  useEffect(() => {
    if (!chat || !mentions.length) return;
    let live = true;
    void Promise.all(mentions.map(async (m) => [m.path, await resolveMention(m, root)] as const)).then((rows) => {
      if (!live) return;
      const found = new Map(rows.flatMap(([path, row]) => (row === undefined ? [] : [[path, row] as const])));
      hold(mergeShown(mentions, found, before));
    });
    return () => { live = false; };
  }, [chat, root, key, hold]);
  return before;
}
