import { rename, whyOf } from "./managers.client.ts";
import { readManagers } from "./managers.list.shared.ts";
import { oneAtATime, type EffortLevel } from "./smart.client.ts";
import { rememberEffort } from "./workspace.effort.ts";
import { rememberModel } from "./workspace.model.ts";
import type { Done, Handlers } from "./workspace.commands.ts";
import { words } from "../../lang/lang.ts";

// What a typed command does to a chat: the same setters as the buttons of the message box, answering only once the host has.

const SAY = words(
  {
    readOnly: "This dashboard is read-only, so nothing was changed.", nextStart: "Saved. It applies when this chat starts again.",
    noName: "Write the new name after /rename.", renamed: (name: string) => `Chat renamed to "${name}".`, renameFailed: (why: string) => `Chat was not renamed: ${why}`,
  },
  {
    readOnly: "Dashboard ini hanya bisa dibaca, jadi tidak ada yang diubah.", nextStart: "Tersimpan. Berlaku saat chat ini dimulai lagi.",
    noName: "Tulis nama barunya setelah /rename.", renamed: (name) => `Nama chat diganti menjadi "${name}".`, renameFailed: (why) => `Nama chat tidak diganti: ${why}`,
  },
);

/** Read-only: every change answers with that sentence and nothing is called. */
const guarded = (readOnly: boolean, can: Handlers): Handlers =>
  !readOnly ? can : Object.fromEntries(Object.keys(can).map((deed) => [deed, async (): Promise<Done> => ({ ok: false, why: SAY().readOnly })]));

export interface LiveDeeds {
  id: string;
  /** The project whose last picks are remembered. */
  rootId: string | undefined;
  readOnly: boolean;
  /** Central keeps its name. */
  central: boolean;
  /** The chat has no process now: what is saved applies when it starts again. */
  paused: boolean;
  setModel: (model: string | null) => Promise<Done>;
  setEffort: (level: EffortLevel | null) => Promise<Done>;
  setPlan: () => Promise<Done>;
  openOverview: () => void;
}

export function liveHandlers(d: LiveDeeds): Handlers {
  const saved = (r: Done, remember?: (rootId: string) => void): Done => {
    if (!r.ok) return r;
    if (d.rootId) remember?.(d.rootId);
    return d.paused ? { ok: true, say: SAY().nextStart } : r;
  };
  const changes: Handlers = {
    model: async (model) => saved(await d.setModel(model), (root) => rememberModel(root, model)),
    effort: async (level) => saved(await d.setEffort(level as EffortLevel | null), (root) => rememberEffort(root, level as EffortLevel | null)),
    plan: async () => saved(await d.setPlan()),
  };
  if (!d.central) changes.rename = async (value) => {
    const name = value?.trim();
    if (!name) return { ok: false, why: SAY().noName };
    return oneAtATime(`rename:${d.id}`, async () => {
      try {
        await rename(d.id, name);
        // Read before it is told: the header and the list show the name with the line. The name is saved even when this read fails.
        await readManagers().catch((e: unknown) => console.warn(`chat ${d.id} renamed, the chat list not read again: ${whyOf(e)}`));
        return { ok: true, say: SAY().renamed(name) };
      } catch (e) {
        console.warn(`chat ${d.id} not renamed: ${whyOf(e)}`);
        return { ok: false, why: SAY().renameFailed(whyOf(e)) };
      }
    });
  };
  // Looking at the chat's state changes nothing, so a read-only dashboard has it too.
  return { ...guarded(d.readOnly, changes), status: async () => { d.openOverview(); return { ok: true }; } };
}

export interface NewDeeds {
  rootId: string;
  readOnly: boolean;
  setModel: (model: string | undefined) => void;
  setEffort: (level: EffortLevel | undefined) => void;
  setPlan: () => void;
}

/** A chat not started yet: the commands set what it will start with. */
export function newChatHandlers(d: NewDeeds): Handlers {
  const done = async (act: () => void): Promise<Done> => { act(); return { ok: true }; };
  return guarded(d.readOnly, {
    model: (model) => done(() => { d.setModel(model ?? undefined); rememberModel(d.rootId, model); }),
    effort: (level) => done(() => { d.setEffort((level ?? undefined) as EffortLevel | undefined); rememberEffort(d.rootId, level as EffortLevel | null); }),
    plan: () => done(d.setPlan),
  });
}
