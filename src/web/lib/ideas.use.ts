// What moves between the message box and the idea list. The rule of this file: the box is only emptied or replaced after the
// server confirmed that what it held is stored, and only when it still holds exactly that.
import { useEffect, useRef, useState } from "react";
import type { Idea, IdeaPictureInput } from "../../ideas/ideas.types.ts";
import { ApiWriteError } from "./api.write.ts";
import { loadDraft, type DraftImage } from "./chat.draft.ts";
import { createIdea, patchIdea, takeIdea } from "./ideas.client.ts";

/** The idea whose text is in the box. `shas`: its stored pictures by staged id, so an expired upload never loses one. */
export interface IdeaLink { id: string; rev: number; shas: Record<string, string> }

/** The box right now. `text` is what Send would send; `sig` changes with anything he changes; `why`: it cannot be saved now. */
export interface BoxNow { text: string; images: DraftImage[]; sig: string; holds: boolean; why: string | null }

export interface BoxPort {
  root: string;
  key: string;
  read(): BoxNow;
  replace(text: string, images: DraftImage[]): void;
  link(): IdeaLink | null;
  setLink(link: IdeaLink | null): void;
}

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

/** Stores `text` over the idea `id` of revision `rev`; when that idea cannot take it, as a new idea below it. */
export async function keepOver(slot: string, root: string, id: string, rev: number, text: string, pictures?: IdeaPictureInput[]): Promise<Kept> {
  try {
    let idea = await patchIdea(id, { text, ...(pictures ? { pictures } : {}) }, rev);
    // Discussed or deleted meanwhile: what he just saved belongs in the open list.
    if (idea.discussedAt || idea.deletedAt) idea = await patchIdea(id, { discussed: false, deleted: false });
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
  const pictures = now.images.map(({ id, name, thumb }) => ({ id, name, thumb, ...(link?.shas[id] ? { sha: link.shas[id] } : {}) }));
  const kept = link ? await keepOver(port.key, port.root, link.id, link.rev, now.text, pictures) : await create(port.key, port.root, now.text, pictures).then((idea) => ({ idea, both: false }));
  port.setLink({ id: kept.idea.id, rev: kept.idea.rev, shas: Object.fromEntries(now.images.flatMap((im, i) => (kept.idea.pictures[i] ? [[im.id, kept.idea.pictures[i]!.sha]] : []))) });
  return kept;
}

/** "Save for later" and "Put back". He typed on while it was saving: the box stays as it is, linked to the saved idea. */
export async function saveLater(port: BoxPort): Promise<Kept | null> {
  const now = port.read();
  if (!now.holds || now.why) return null;
  const kept = await keep(port, now);
  if (port.read().sig === now.sig) {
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
    const taken = await takeIdea(id);
    if (port.read().sig !== now.sig) continue;
    port.replace(taken.text, taken.images.map(({ sha: _, ...image }) => image));
    port.setLink({ id, rev: taken.rev, shas: Object.fromEntries(taken.images.map((im) => [im.id, im.sha])) });
    return { previous, both };
  }
  throw new Error("the text in the box kept changing");
}

/** Call at Send: the box lets go of its idea; the returned function marks it discussed unless the send was refused. */
export function sentIdea(port: Pick<BoxPort, "link" | "setLink">): (ok: unknown) => void {
  const link = port.link();
  if (!link) return () => {};
  port.setLink(null);
  let done = false;
  return (ok) => {
    if (ok === false || done) return;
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
  const port: BoxPort = {
    root, key,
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
    if (held.current && !holds) port.setLink(null);
    held.current = holds;
  }, [holds]);

  const running = useRef(false);
  const run = (work: () => Promise<IdeaNote>) => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setNote(null);
    work().then(setNote, (e: unknown) => setNote({ kind: "failed", why: (e as Error).message })).finally(() => { running.current = false; setBusy(false); });
  };
  return {
    root, busy, note,
    dismiss: () => setNote(null),
    fromIdea: holds && port.link() !== null,
    save: () => run(async () => ((await saveLater(port))?.both ? { kind: "both" } : null)),
    discuss: (id: string, undo = false) => run(async () => {
      const r = await discuss(port, id);
      return r.both ? { kind: "both" } : r.previous && !undo ? { kind: "swapped", previous: r.previous } : null;
    }),
    sent: () => sentIdea(port),
  };
}
export type IdeaBox = ReturnType<typeof useIdeaBox>;
