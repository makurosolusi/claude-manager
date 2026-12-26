// What the owner does with the open note besides writing: make a task, save a decision, summarise, promote, pin, delete, restore a version.
import { useCallback, useState } from "react";
import { hashHref } from "./hash.route.ts";
import { ANY_VERSION, decisionToBrain, itemToTask, promoteNote, restoreVersion, summariseNote, trashNote } from "./notes.client.ts";
import type { OpenNote } from "./notes.open.use.ts";
import { listManagers, ManagersApiError, whyOf } from "./managers.client.ts";
import { retryRecording } from "./rec.client.ts";
import { sendWorkspaceMessage } from "./workspace.client.ts";
import { whyFailed } from "./workspace.files.ts";
import { fmtInt, plural } from "./format.ts";
import { words } from "../../lang/lang.ts";
import type { NoteMeta } from "../../notes/notes.types.ts";
import type { ChecklistItem } from "../../tasks/tasks.docs.parse.ts";
import { taskRef } from "../../tasks/tasks.types.ts";

export interface NoteNotice { tone: "success" | "danger"; text: string; href?: string; linkText?: string }
/** The ask sent with the note: the manager reads it, summarises, and files follow-ups as requests. */
export const SUMMARISE_ASK = "Please summarise this note for me and file any follow-ups as requests (request_file). The note:";
const SAY = words(
  {
    noProject: "Open a project in Workspace first: tasks and plans belong to a project folder.", noChat: "No manager chat is running. Start one in Workspace, then try again.",
    allMade: (n: number) => `Made ${plural(n, "task")}.`, someMade: (n: number, of: number, why: string) => `Made ${n} of ${plural(of, "task")}. Not made: ${why}`,
    unsaved: "The note has changes that are not saved yet. Resolve that first.", made: (ref: string) => `Made task ${ref}.`, open: (ref: string) => `Open ${ref}`,
    notRead: (before: string, why: string) => `${before} The note could not be read again: ${why}`, saved: "Saved to the project brain.", had: "The brain already has this decision.",
    cut: "Sent to the manager (the note was cut at 8,000 characters).", sent: "Sent to the manager.", openChat: "Open the chat",
    promoted: (kind: "research" | "plan", path: string) => `Made the ${kind} file ${path} and its card.`, pinFailed: "Could not save the pin.", restored: "Restored that version. The text before is kept in the history.",
  },
  {
    noProject: "Buka dulu sebuah proyek di Workspace: tugas dan rencana milik sebuah folder proyek.", noChat: "Tidak ada chat manager yang berjalan. Mulai satu di Workspace, lalu coba lagi.",
    allMade: (n) => `${fmtInt(n)} tugas dibuat.`, someMade: (n, of, why) => `${fmtInt(n)} dari ${fmtInt(of)} tugas dibuat. Tidak dibuat: ${why}`,
    unsaved: "Ada perubahan catatan yang belum tersimpan. Selesaikan dulu.", made: (ref) => `Tugas ${ref} dibuat.`, open: (ref) => `Buka ${ref}`,
    notRead: (before, why) => `${before} Catatan tidak bisa dibaca ulang: ${why}`, saved: "Tersimpan di brain proyek.", had: "Brain sudah punya keputusan ini.",
    cut: "Terkirim ke manager (catatan dipotong di 8.000 karakter).", sent: "Terkirim ke manager.", openChat: "Buka chat",
    promoted: (kind, path) => `File ${kind === "plan" ? "rencana" : "riset"} ${path} dan kartunya dibuat.`, pinFailed: "Sematan tidak tersimpan.", restored: "Versi itu dipulihkan. Teks sebelumnya disimpan di riwayat.",
  },
);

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
  if (!failed.length) return { tone: "success", text: SAY().allMade(made) };
  return { tone: "danger", text: SAY().someMade(made, made + failed.length, failed.map((f) => `"${f.text}" (${f.why})`).join(", ")) };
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
    setNotice({ tone: "danger", text: SAY().unsaved });
    return false;
  };

  return {
    busy, notice, clear: () => setNotice(null),
    makeTask: (key: string) => run(async () => {
      if (!id || !(await saved())) return null;
      if (!cwd) return { tone: "danger", text: SAY().noProject };
      const { task } = await itemToTask(id, key, cwd);
      await open.reload(); // the host wrote (T-n) into the file: load that text
      return { tone: "success", text: SAY().made(taskRef(task.id)), href: hashHref("/workspace", { view: "tasks", task: String(task.id), root: cwd }), linkText: SAY().open(taskRef(task.id)) };
    }),
    makeAllTasks: (items: readonly ChecklistItem[]) => run(async () => {
      if (!id || !(await saved())) return null;
      if (!cwd) return { tone: "danger", text: SAY().noProject };
      const result = allNotice(await makeEach(items, (key) => itemToTask(id, key, cwd)));
      try {
        if (await open.flush()) await open.reload(); // words typed meanwhile are not read over: the conflict banner asks about them
      } catch (e) { return { tone: "danger", text: SAY().notRead(result.text, whyAny(e)) }; }
      return result;
    }),
    saveDecision: (key: string) => run(async () => {
      if (!id || !(await saved())) return null;
      const r = await decisionToBrain(id, key);
      return { tone: "success", text: r.added ? SAY().saved : SAY().had };
    }),
    summarise: () => run(async () => {
      if (!id || !(await saved())) return null;
      const target = await activeChat(chat);
      if (!target) return { tone: "danger", text: SAY().noChat };
      const s = await summariseNote(id);
      await sendWorkspaceMessage(target, `${SUMMARISE_ASK}\n\n${s.text}`);
      return { tone: "success", text: s.truncated ? SAY().cut : SAY().sent, href: hashHref("/workspace", { chat: target }), linkText: SAY().openChat };
    }),
    /** Recorded notes: the host writes a new summary from the full text; edits are saved first so it can see what the owner changed. */
    rewriteSummary: () => run(async () => {
      if (!id || !(await saved())) return null;
      await retryRecording(id, { what: "summary" });
      return null; // the recording above the note shows how far it is
    }),
    promote: (kind: "research" | "plan") => run(async () => {
      if (!id || !(await saved())) return null;
      if (!cwd) return { tone: "danger", text: SAY().noProject };
      const r = await promoteNote(id, kind, cwd);
      return { tone: "success", text: SAY().promoted(kind, r.path), href: hashHref("/workspace", { view: "tasks", task: String(r.task.id), root: cwd }), linkText: SAY().open(taskRef(r.task.id)) };
    }),
    pin: () => run(async () => {
      if (!open.note || (open.unread && !(await saved()))) return null; // from the list: wait for the note's read
      open.edit({ pinned: !open.note.pinned });
      return (await open.flush()) ? null : { tone: "danger", text: SAY().pinFailed };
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
      return { tone: "success", text: SAY().restored };
    }),
  };
}
