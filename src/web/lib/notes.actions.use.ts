// What the owner does with the open note besides writing: make a task, save a decision, summarise, promote, pin, delete, restore a version.
import { useCallback, useState } from "react";
import { hashHref } from "./hash.route.ts";
import { ANY_VERSION, decisionToBrain, itemToTask, promoteNote, restoreVersion, summariseNote, trashNote } from "./notes.client.ts";
import type { OpenNote } from "./notes.open.use.ts";
import { listManagers, ManagersApiError, whyOf } from "./managers.client.ts";
import { retryRecording } from "./rec.client.ts";
import { sendWorkspaceMessage } from "./workspace.client.ts";
import { whyFailed } from "./workspace.files.ts";
import { plural } from "./format.ts";
import type { NoteMeta } from "../../notes/notes.types.ts";
import type { ChecklistItem } from "../../tasks/tasks.docs.parse.ts";
import { taskRef } from "../../tasks/tasks.types.ts";

export interface NoteNotice { tone: "success" | "danger"; text: string; href?: string; linkText?: string }
/** The ask sent with the note: the manager reads it, summarises, and files follow-ups as requests. */
export const SUMMARISE_ASK = "Please summarise this note for me and file any follow-ups as requests (request_file). The note:";
const NO_PROJECT = "Open a project in Workspace first: tasks and plans belong to a project folder.";
const NO_CHAT = "No manager chat is running. Start one in Workspace, then try again.";

interface Opts { open: OpenNote; /** A workspace root id for tasks and plans, or undefined when no project is open. */ cwd: string | undefined; /** The chat the page was opened from (`chat=`), if any. */ chat: string | undefined; onTrashed: (n: Pick<NoteMeta, "id" | "title" | "excerpt">) => void }

/** An error from the notes API or the managers API in the owner's words (both carry the server's message). */
const whyAny = (e: unknown): string => (e instanceof ManagersApiError ? whyOf(e) : whyFailed(e));

/** The manager chat to send to: the one the page was opened from, else the first manager that is not stopped. */
export async function activeChat(chat: string | undefined, list: typeof listManagers = listManagers): Promise<string | null> {
  if (chat) return chat;
  const { managers } = await list();
  return managers.find((m) => m.status !== "exited" && m.status !== "suspended")?.id ?? null;
}

export interface AllMade { made: number; failed: { text: string; why: string }[] }
/** Makes the items one after another; one that fails does not stop the rest. */
export async function makeEach(items: readonly Pick<ChecklistItem, "key" | "text">[], make: (key: string) => Promise<unknown>, why: (e: unknown) => string = whyAny): Promise<AllMade> {
  const out: AllMade = { made: 0, failed: [] };
  for (const { key, text } of items) {
    try { await make(key); out.made++; } catch (e) { out.failed.push({ text, why: why(e) }); }
  }
  return out;
}
/** How many became tasks, and which did not and why. */
export function allNotice({ made, failed }: AllMade): NoteNotice {
  if (!failed.length) return { tone: "success", text: `Made ${plural(made, "task")}.` };
  return { tone: "danger", text: `Made ${made} of ${plural(made + failed.length, "task")}. Not made: ${failed.map((f) => `"${f.text}" (${f.why})`).join(", ")}` };
}

/** Handlers for the open note's actions, one at a time, with a notice for the result. */
export function useNoteActions({ open, cwd, chat, onTrashed }: Opts) {
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<NoteNotice | null>(null);
  const run = useCallback(async (fn: () => Promise<NoteNotice | null>) => {
    setBusy(true); setNotice(null);
    try { setNotice(await fn()); } catch (e) { setNotice({ tone: "danger", text: whyAny(e) }); } finally { setBusy(false); }
  }, []);
  const id = open.note?.id;
  /** The host reads the saved file, so unsaved edits go first; false (with a notice) when they could not be saved. */
  const saved = async (): Promise<boolean> => {
    if (await open.flush()) return true;
    setNotice({ tone: "danger", text: "The note has changes that are not saved yet. Resolve that first." });
    return false;
  };

  return {
    busy, notice, clear: () => setNotice(null),
    makeTask: (key: string) => run(async () => {
      if (!id || !(await saved())) return null;
      if (!cwd) return { tone: "danger", text: NO_PROJECT };
      const { task } = await itemToTask(id, key, cwd);
      await open.reload(); // the host wrote (T-n) into the file: load that text
      return { tone: "success", text: `Made task ${taskRef(task.id)}.`, href: hashHref("/workspace", { view: "tasks", task: String(task.id), root: cwd }), linkText: `Open ${taskRef(task.id)}` };
    }),
    makeAllTasks: (items: readonly ChecklistItem[]) => run(async () => {
      if (!id || !(await saved())) return null;
      if (!cwd) return { tone: "danger", text: NO_PROJECT };
      const result = allNotice(await makeEach(items, (key) => itemToTask(id, key, cwd)));
      try {
        if (await open.flush()) await open.reload(); // words typed meanwhile are not read over: the conflict banner asks about them
      } catch (e) { return { tone: "danger", text: `${result.text} The note could not be read again: ${whyAny(e)}` }; }
      return result;
    }),
    saveDecision: (key: string) => run(async () => {
      if (!id || !(await saved())) return null;
      const r = await decisionToBrain(id, key);
      return { tone: "success", text: r.added ? "Saved to the project brain." : "The brain already has this decision." };
    }),
    summarise: () => run(async () => {
      if (!id || !(await saved())) return null;
      const target = await activeChat(chat);
      if (!target) return { tone: "danger", text: NO_CHAT };
      const s = await summariseNote(id);
      await sendWorkspaceMessage(target, `${SUMMARISE_ASK}\n\n${s.text}`);
      return { tone: "success", text: s.truncated ? "Sent to the manager (the note was cut at 8,000 characters)." : "Sent to the manager.", href: hashHref("/workspace", { chat: target }), linkText: "Open the chat" };
    }),
    /** Recorded notes: the host writes a new summary from the full text; edits are saved first so it can see what the owner changed. */
    rewriteSummary: () => run(async () => {
      if (!id || !(await saved())) return null;
      await retryRecording(id, { what: "summary" });
      return null; // the recording above the note shows how far it is
    }),
    promote: (kind: "research" | "plan") => run(async () => {
      if (!id || !(await saved())) return null;
      if (!cwd) return { tone: "danger", text: NO_PROJECT };
      const r = await promoteNote(id, kind, cwd);
      return { tone: "success", text: `Made the ${kind} file ${r.path} and its card.`, href: hashHref("/workspace", { view: "tasks", task: String(r.task.id), root: cwd }), linkText: `Open ${taskRef(r.task.id)}` };
    }),
    pin: () => run(async () => {
      if (!open.note) return null;
      open.edit({ pinned: !open.note.pinned });
      return (await open.flush()) ? null : { tone: "danger", text: "Could not save the pin." };
    }),
    trash: () => run(async () => {
      const { note, title, body } = open;
      if (!note || !(await saved())) return null;
      await trashNote(note.id);
      onTrashed({ id: note.id, title, excerpt: body });
      return null; // the page says so, with Undo
    }),
    restoreVersion: (ts: number) => run(async () => {
      if (!open.note || !(await saved())) return null;
      const r = await restoreVersion(open.note.id, ts, ANY_VERSION); // the host keeps the current text as a version before it restores
      open.adopt(r);
      return { tone: "success", text: "Restored that version. The text before is kept in the history." };
    }),
  };
}
