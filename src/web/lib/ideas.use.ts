// What moves between the message box and the idea list. The rule of this file: the box is only emptied or replaced after the
// server confirmed that what it held is stored, and only when it still holds exactly that.
import { createContext, useContext, useEffect, useRef, useState } from "react";
import { words } from "../../lang/lang.ts";
import type { Idea, IdeaPictureInput } from "../../ideas/ideas.types.ts";
import { ApiWriteError } from "./api.write.ts";
import { loadDraft, type DraftImage } from "./chat.draft.ts";
import { createIdea, patchIdea, takeIdea } from "./ideas.client.ts";

/** Whose ideas the boxes inside show, when that is not the folder their files go to (Central belongs to no project). */
export const IdeasRoot = createContext<string | undefined>(undefined);

/** The idea whose text is in the box. `shas`: its stored pictures by staged id, so an expired upload never loses one. */
export interface IdeaLink {
  id: string; rev: number; shas: Record<string, string>;
  /** The idea's stored text, to tell whether he changed it. */
  text?: string;
  /** His send was refused: the link holds again only if exactly this text comes back into the box. */
  back?: string;
}

/** The box right now. `text` is what Send would send; `sig` changes with anything he changes; `why`: it cannot be saved now. */
export interface BoxNow { text: string; images: DraftImage[]; sig: string; holds: boolean; why: string | null }

export interface BoxPort {
  root: string;
  key: string;
  read(): BoxNow;
  replace(text: string, images: DraftImage[]): void;
  link(): IdeaLink | null;
  setLink(link: IdeaLink | null): void;
  /** This box left the screen (or shows another chat): nothing read from it or put into it counts any more. */
  gone?(): boolean;
}

/** How often each box was emptied or sent: an answer that arrives after that must not link whatever is in the box by then. */
const emptied = new Map<string, number>();
const emptyings = (key: string): number => emptied.get(key) ?? 0;
const wasEmptied = (key: string): void => void emptied.set(key, emptyings(key) + 1);

const SAY = words({ changing: "The text in the box kept changing." }, { changing: "Teks di kotak terus berubah." });

export interface Kept { idea: Idea; /** The stored idea had changed elsewhere: his version is a second one below it. */ both: boolean }

const LINK = "cm.idea.";
const memory = new Map<string, IdeaLink>();
export function readLink(key: string): IdeaLink | null {
  try {
    const raw = localStorage.getItem(LINK + key);
    return raw ? (JSON.parse(raw) as IdeaLink) : memory.get(key) ?? null;
  } catch { return memory.get(key) ?? null; /* storage unavailable or a broken entry */ }
}
export function writeLink(key: string, link: IdeaLink | null): void {
  if (link) memory.set(key, link);
  else memory.delete(key);
  try {
    if (link) localStorage.setItem(LINK + key, JSON.stringify(link));
    else localStorage.removeItem(LINK + key);
  } catch { /* storage unavailable: `memory` keeps it for this visit */ }
}

const status = (e: unknown): number | undefined => (e instanceof ApiWriteError ? e.status : undefined);

/** A new idea's id by what it holds, so saving the same again after a lost answer does not make a second one. */
const pending = new Map<string, { id: string; content: string }>();

async function create(slot: string, root: string, text: string, pictures: IdeaPictureInput[]): Promise<Idea> {
  const content = JSON.stringify([root, text, pictures]);
  const last = pending.get(slot);
  const id = last?.content === content ? last.id : crypto.randomUUID();
  pending.set(slot, { id, content });
  const idea = await createIdea({ id, root, text, pictures }).catch((e: unknown) => {
    if (status(e) !== 409) throw e;
    // That id holds other content by now, or was discussed or deleted.
    return createIdea({ id: crypto.randomUUID(), root, text, pictures });
  });
  pending.delete(slot);
  return idea;
}

/** Puts `idea` right after `after`. The order is a nicety: the text is stored, so a refusal here is only logged. */
const below = (idea: Idea, after: string) =>
  patchIdea(idea.id, { after }).catch((e: unknown) => { console.warn(`ideas: ${idea.id} not moved below ${after}: ${(e as Error).message}`); return idea; });

/** Stores `text` over the idea `id` of revision `rev`; when that idea cannot take it, as a new idea below it. `was`: the text it had, when nothing else changed. */
export async function keepOver(slot: string, root: string, id: string, rev: number, text: string, pictures?: IdeaPictureInput[], was?: string): Promise<Kept> {
  try {
    let idea = await patchIdea(id, { text, ...(pictures ? { pictures } : {}) }, rev);
    // Changed after it was discussed, or deleted meanwhile: what he just saved belongs in the open list.
    const reopen = !!idea.discussedAt && text.trim() !== was?.trim();
    if (reopen || idea.deletedAt) idea = await patchIdea(id, { ...(reopen ? { discussed: false } : {}), deleted: false });
    return { idea, both: false };
  } catch (e) {
    const code = status(e);
    if (code !== 409 && code !== 404 && code !== 403) throw e;
    const idea = await create(slot, root, text, pictures ?? []);
    if (code !== 404) await below(idea, id);
    return { idea, both: code === 409 };
  }
}

/** Stores what the box holds (into the idea it came from, else a new one) and links the box to it. */
async function keep(port: BoxPort, now: BoxNow): Promise<Kept> {
  const link = port.link();
  const before = emptyings(port.key);
  const pictures = now.images.map(({ id, name, thumb }) => ({ id, name, thumb, ...(link?.shas[id] ? { sha: link.shas[id] } : {}) }));
  const samePictures = !!link && now.images.length === Object.keys(link.shas).length && now.images.every((im) => link.shas[im.id]);
  const kept = link
    ? await keepOver(port.key, port.root, link.id, link.rev, now.text, pictures, samePictures ? link.text : undefined)
    : await create(port.key, port.root, now.text, pictures).then((idea) => ({ idea, both: false }));
  if (emptyings(port.key) === before) {
    const shas = Object.fromEntries(now.images.flatMap((im, i) => (kept.idea.pictures[i] ? [[im.id, kept.idea.pictures[i]!.sha]] : [])));
    port.setLink({ id: kept.idea.id, rev: kept.idea.rev, shas, text: now.text });
  }
  return kept;
}

/** "Save for later" and "Put back". He typed on while it was saving: the box stays as it is, linked to the saved idea. */
export async function saveLater(port: BoxPort): Promise<Kept | null> {
  const now = port.read();
  if (!now.holds || now.why) return null;
  const kept = await keep(port, now);
  // A box that is gone keeps its draft, now linked to the idea, so saving it again updates that one.
  if (!port.gone?.() && port.read().sig === now.sig) {
    port.replace("", []);
    port.setLink(null);
  }
  return kept;
}

/** Times the box is saved again because he typed on while an idea was loading, before giving up and leaving it alone. */
const SWAP_TRIES = 3;

/**
 * "Discuss now": saves what the box holds, then loads the idea `id`. It never sends. Any failure leaves the box as it was.
 * `previous`: the idea his text went to, when that is another one.
 */
export async function discuss(port: BoxPort, id: string): Promise<{ previous: string | null; both: boolean }> {
  let previous: string | null = null;
  let both = false;
  for (let i = 0; i < SWAP_TRIES; i++) {
    const now = port.read();
    if (now.why) throw new Error(now.why);
    if (now.holds) {
      const kept = await keep(port, now);
      previous = kept.idea.id === id ? null : kept.idea.id;
      both ||= kept.both;
    }
    if (port.gone?.()) return { previous, both };
    const taken = await takeIdea(id);
    if (port.gone?.()) return { previous, both };
    if (port.read().sig !== now.sig) continue;
    port.replace(taken.text, taken.images.map(({ sha: _, ...image }) => image));
    port.setLink({ id, rev: taken.rev, shas: Object.fromEntries(taken.images.map((im) => [im.id, im.sha])), text: taken.text });
    return { previous, both };
  }
  throw new Error(SAY().changing);
}

/** Call at Send: the box lets go of its idea; the returned function marks it discussed, or gives the link back when the send was refused. */
export function sentIdea(port: Pick<BoxPort, "key" | "read" | "link" | "setLink">): (ok: unknown) => void {
  wasEmptied(port.key);
  const link = port.link();
  if (!link) return () => {};
  const sent = port.read().text.trim();
  port.setLink(null);
  let done = false;
  return (ok) => {
    if (done) return;
    if (ok === false) return port.setLink({ ...link, back: sent });
    done = true;
    patchIdea(link.id, { discussed: true }).catch((e: unknown) => console.warn(`ideas: ${link.id} not marked discussed: ${(e as Error).message}`));
  };
}

export type IdeaNote = { kind: "swapped"; previous: string } | { kind: "both" } | { kind: "failed"; why: string } | null;

/** The box's side of the list. `port` reads the box as last drawn. */
export function useIdeaBox(draftKey: string | undefined, root: string, box: Pick<BoxPort, "read" | "replace">) {
  const key = draftKey ?? "";
  const [, draw] = useState(0);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<IdeaNote>(null);
  const latest = useRef(box);
  latest.current = box;
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const shown = useRef(key);
  shown.current = key;
  const port: BoxPort = {
    root: useContext(IdeasRoot) ?? root, key,
    gone: () => !mounted.current || shown.current !== key,
    read: () => latest.current.read(),
    replace: (text, images) => latest.current.replace(text, images),
    link: () => readLink(key),
    setLink: (link) => { writeLink(key, link); draw((n) => n + 1); },
  };
  const { holds } = box.read();
  const held = useRef(holds);
  // A link without a draft is left over (sent elsewhere, draft expired): saving into it would overwrite that idea.
  useState(() => { if (!draftKey || !loadDraft(draftKey)) writeLink(key, null); });
  useEffect(() => {
    if (held.current && !holds) {
      wasEmptied(key);
      if (port.link()?.back === undefined) port.setLink(null);
    }
    held.current = holds;
  }, [holds]);
  // A link waiting for a refused send's text: it holds when that text is back, and goes when he wrote something else.
  useEffect(() => {
    const link = port.link();
    if (link?.back === undefined) return;
    const now = latest.current.read();
    if (!now.holds) return;
    const { back, ...rest } = link;
    port.setLink(now.text.trim() === back ? rest : null);
  });

  const running = useRef(false);
  const run = (work: () => Promise<IdeaNote>) => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setNote(null);
    work().then(setNote, (e: unknown) => setNote({ kind: "failed", why: (e as Error).message })).finally(() => { running.current = false; setBusy(false); });
  };
  return {
    root: port.root, busy, note,
    dismiss: () => setNote(null),
    fromIdea: holds && port.link() !== null && port.link()!.back === undefined,
    save: () => run(async () => ((await saveLater(port))?.both ? { kind: "both" } : null)),
    discuss: (id: string, undo = false) => run(async () => {
      const r = await discuss(port, id);
      return r.both ? { kind: "both" } : r.previous && !undo ? { kind: "swapped", previous: r.previous } : null;
    }),
    sent: () => sentIdea(port),
  };
}
export type IdeaBox = ReturnType<typeof useIdeaBox>;
