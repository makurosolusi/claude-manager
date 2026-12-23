import type { Database } from "bun:sqlite";
import { CliError } from "../cli.error.ts";
import { TITLE_RANK } from "../server/chat.title.ts";
import { answerUnderway, moveOpenWork, openWorkOf, type OpenWork } from "../tasks/tasks.handover.ts";
import { taskRef } from "../tasks/tasks.types.ts";
import type { ManagerRecord } from "./host.types.ts";
import type { ManagerRegistry } from "./manager.registry.ts";

// `recover { how: "next" }` (P10): a chat whose memory is nearly full goes on in a new one. The hand-over is the app's takeover turn
// (project brain, last messages), the one turn it costs. Open requests, questions and unread messages move in one write, before that
// turn; when anything fails everything is put back and the new chat is removed.

export interface NextDeps {
  reg: ManagerRegistry;
  db: Database;
  takeover: (old: ManagerRecord, newId: string) => string;
  /** The page's lists of these chats changed. */
  changed: (ids: string[]) => void;
  log: (line: string) => void;
}

const LIST_MAX = 20;
const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));
const conflict = (text: string) => new CliError(text, 1, "conflict");
const lines = (items: string[]) => [...items.slice(0, LIST_MAX), ...(items.length > LIST_MAX ? [`- and ${items.length - LIST_MAX} more`] : [])];

/** What the new chat is told it now holds; empty when nothing is open. */
export function openWorkNote(w: OpenWork): string {
  return [
    w.requests.length ? ["Open requests of the owner, now yours:", ...lines(w.requests.map((r) => `- ${taskRef(r.id)}: ${r.title}`))].join("\n") : "",
    w.questions.length ? ["Questions the owner has not answered yet (do not ask them again, his answer comes to you):", ...lines(w.questions.map((q) => `- Q-${q.id}: ${q.text}`))].join("\n") : "",
    w.unfiled ? `${w.unfiled} message(s) of the owner are not filed yet; see your task inbox.` : "",
  ].filter(Boolean).join("\n\n");
}

/** Why this chat can't go on elsewhere right now, in words for the owner; null = it can. */
function notNow({ reg, db }: NextDeps, rec: ManagerRecord): string | null {
  if (rec.mode !== "chat" || rec.unattended) return "Only a chat can go on in a new chat.";
  const running = reg.workNow(rec.id).shells.length > 0 || reg.workerList(rec.id).some((w) => w.status === "running" || w.status === "stopping");
  // A chat without a process does nothing; one with a process must be done with everything, or it would be done twice.
  if (running || reg.approvalsOf(rec.id).length || (rec.pid !== null && !reg.quietChild(rec.id)) || rec.resumeAt) return "It is still working. Go on in a new chat when it is done.";
  if (answerUnderway(db, rec.id)) return "An answer of yours is still on its way to it. Try again in a moment.";
  return rec.noteImages?.length ? "A message with pictures still waits for it. Resume this chat first." : null;
}

/** The new chat; asking again while the old one is still there gives the same one, never a second. 404; 409 with the reason in words. */
export async function goOnInNew(d: NextDeps, id: string): Promise<ManagerRecord> {
  const { reg, db } = d;
  const by = "next-chat";
  const nextOf = (rec: ManagerRecord) => (rec.continuedIn ? reg.list().find((m) => m.id === rec.continuedIn) : undefined);
  const drop = (rec: ManagerRecord) => reg.forget(rec.id).catch((err: unknown) => d.log(`manager ${rec.id}: removing it after a hand-over that did not happen failed: ${msg(err)}`));
  const { manager: was } = reg.status(id); // 404 unknown
  const before = nextOf(was);
  if (before) return before;
  const no = notNow(d, was);
  if (no) throw conflict(no);
  // Started outside the old chat's lock: at the cap the start may have to put that chat to sleep.
  const fresh = await reg.start({ cwd: was.cwd, agent: was.agent, separate: true, ...(was.model ? { model: was.model } : {}), ...(was.workspace ? { workspace: true } : {}) });
  return reg.locks.withWriter(id, async () => {
    const old = reg.list().find((m) => m.id === id);
    const already = old && nextOf(old); // a second click that came in meanwhile
    const why = already ? null : old ? notNow(d, old) : "This chat was closed meanwhile.";
    if (!old || already || why) {
      await drop(fresh);
      if (already) return already;
      throw conflict(why!);
    }
    const work = openWorkOf(db, id);
    let moved = false;
    try {
      // "Don't ask" is not taken along: that needs his yes in each chat.
      if (old.permissionMode && old.permissionMode !== "bypassPermissions") await reg.setPermissionMode(fresh.id, old.permissionMode, by);
      if (old.title) reg.setTitle(fresh.id, { title: old.title, rank: TITLE_RANK.prompt }, by);
      if (old.name) await reg.rename(fresh.id, old.name, by);
      moveOpenWork(db, id, fresh.id);
      moved = true;
      reg.linkChats(id, fresh.id);
      await reg.send(fresh.id, [d.takeover(old, fresh.id), openWorkNote(work), old.note ? `Not read by the previous chat yet:\n${old.note}` : ""].filter(Boolean).join("\n\n"), crypto.randomUUID());
    } catch (err) {
      if (moved) moveOpenWork(db, fresh.id, id);
      reg.linkChats(id, null);
      await drop(fresh);
      throw conflict(`The new chat could not take over, so everything is still here: ${msg(err)}`);
    }
    reg.noteTaken(id);
    // From here on the new chat works: what is left is its place in the lists, and none of it may undo the hand-over.
    for (const step of [
      async () => old.callName && void (await reg.callName(fresh.id, old.callName, by, id)),
      async () => old.central && void (await reg.markCentral(fresh.id)),
      async () => old.pinned && void reg.pin(fresh.id, true),
    ]) await step().catch((err: unknown) => d.log(`manager ${fresh.id}: taking over from ${id}: ${msg(err)}`));
    d.changed([id, fresh.id]);
    d.log(`manager ${id}: goes on in ${fresh.id} (${work.requests.length} requests, ${work.questions.length} questions, ${work.unfiled} messages moved)`);
    return reg.status(fresh.id).manager;
  });
}
