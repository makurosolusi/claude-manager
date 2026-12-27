import type { Database } from "bun:sqlite";
import { CliError } from "../cli.error.ts";
import { redactSecrets } from "../policy/secret.redact.ts";
import { TITLE_RANK } from "../server/chat.title.ts";
import { answerSending, answerUnderway, moveOpenWork, openWorkOf, type OpenWork } from "../tasks/tasks.handover.ts";
import { taskRef } from "../tasks/tasks.types.ts";
import { withoutKeptMark } from "./host.condense.ts";
import { stillWorks } from "./host.condenser.ts";
import type { ManagerRecord } from "./host.types.ts";
import type { ManagerRegistry } from "./manager.registry.ts";

// `recover { how: "next" }` (P10): the owner moves a chat on to a new one, by his click only. The hand-over is the app's takeover turn
// (project brain, last messages), the one turn it costs. Open requests, questions and unread messages move in one write, before that
// turn; when anything fails, or the host dies before it, everything is put back and the new chat is removed.

export interface NextDeps {
  reg: ManagerRegistry;
  db: Database;
  takeover: (old: ManagerRecord, newId: string) => string;
  /** The page's lists of these chats changed. */
  changed: (ids: string[]) => void;
  log: (line: string) => void;
}

const LIST_MAX = 20;
const BY = "next-chat";
const ANSWER_UNDERWAY = "An answer of yours is still on its way to it. Try again in a moment.";
const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));
const conflict = (text: string) => new CliError(text, 1, "conflict");
const lines = (items: string[]) => [...items.slice(0, LIST_MAX), ...(items.length > LIST_MAX ? [`- and ${items.length - LIST_MAX} more`] : [])];

/** What the new chat is told it now holds; empty when nothing is open. */
export function openWorkNote(w: OpenWork): string {
  const one = (text: string) => redactSecrets(text).replace(/\s+/g, " ").trim();
  const tasks = (list: OpenWork["tasks"]) => lines(list.map((r) => `- ${taskRef(r.id)}: ${one(r.title)}`));
  return [
    w.requests.length ? ["Open requests of the owner, now yours:", ...tasks(w.requests)].join("\n") : "",
    w.tasks.length ? ["Other open work, now yours:", ...tasks(w.tasks)].join("\n") : "",
    w.questions.length ? ["Questions the owner has not answered yet (do not ask them again, his answer comes to you):", ...lines(w.questions.map((q) => `- Q-${q.id}: ${one(q.text)}`))].join("\n") : "",
    w.unfiled ? `${w.unfiled} message(s) of the owner are not filed yet; see your task inbox.` : "",
  ].filter(Boolean).join("\n\n");
}

/** Why this chat can't go on elsewhere right now, in words for the owner; null = it can. */
function notNow({ reg, db }: NextDeps, rec: ManagerRecord): string | null {
  if (rec.mode !== "chat" || rec.unattended) return "Only a chat can go on in a new chat.";
  // A chat without a process does nothing; one with a process must be done with everything, or it would be done twice.
  // One parked until a connection answers can be left: nothing of it runs meanwhile.
  const due = rec.resumeAt && rec.exit?.reason !== "connection";
  if (stillWorks(reg, rec.id) || reg.approvalsOf(rec.id).length || (rec.pid !== null && !reg.quietChild(rec.id)) || due) return "It is still working. Go on in a new chat when it is done.";
  if (answerUnderway(db, rec.id)) return ANSWER_UNDERWAY;
  return rec.noteImages?.length ? "A message with pictures still waits for it. Resume this chat first." : null;
}

/** The new chat was told and works: what is left is its place in the lists, and none of it may undo the hand-over. */
async function finish({ reg, log }: NextDeps, old: ManagerRecord, id: string, taken: string | undefined): Promise<void> {
  for (const step of [
    () => reg.moveRefused(old.id, id), // whole, each a turn of its own, behind what the new chat was told
    () => reg.handedOver(old.id, id, taken),
    async () => old.callName && void (await reg.callName(id, old.callName, BY, old.id)),
    async () => old.central && void (await reg.markCentral(id)),
    async () => old.pinned && void reg.pin(id, true),
  ]) await step().catch((err: unknown) => log(`manager ${id}: taking over from ${old.id}: ${msg(err)}`));
}

/**
 * Only one of the two goes on: the replaced chat is put to sleep as an idle one is; his next message still wakes it. A turn that got
 * in first is left to run. Takes the chat's writer lock, so call it after `finish`, outside that lock.
 */
async function retire({ reg, log }: NextDeps, id: string): Promise<void> {
  try {
    if (!(await reg.stopWhenQuiet(id, "reaped")) && reg.list().find((m) => m.id === id)?.pid != null) log(`manager ${id}: handed over but busy again, left running`);
  } catch (err) {
    log(`manager ${id}: putting it to sleep after its hand-over failed: ${msg(err)}`);
  }
}

/**
 * At start, before anything is sent: a hand-over the last host died in. The new chat was told (it works, or has a conversation): it is
 * finished. It was not: requests and questions go back, and the new chat goes.
 * From here on the registry has the task store at hand for condensing (host.condense.ts).
 */
export async function settleHandOvers(d: NextDeps): Promise<void> {
  const { reg, db, log } = d;
  reg.useDesk({ db });
  for (const fresh of reg.list().filter((m) => m.takesOver)) {
    try {
      const old = reg.list().find((m) => m.id === fresh.takesOver);
      if (!old) continue; // forgotten since: the new chat has everything there is
      const told = fresh.transcriptPath !== null || reg.workNow(fresh.id).working;
      if (told) {
        await reg.locks.withWriter(old.id, () => finish(d, old, fresh.id, old.note));
        await retire(d, old.id);
      } else {
        moveOpenWork(db, fresh.id, old.id);
        reg.linkChats(old.id, null);
        await reg.forget(fresh.id);
      }
      d.changed([old.id, fresh.id]);
      log(`manager ${old.id}: its hand-over to ${fresh.id} was cut by the last stop; ${told ? "finished" : "everything is back"}`);
    } catch (err) {
      log(`manager ${fresh.id}: settling its cut hand-over failed, tried again at the next start: ${msg(err)}`);
    }
  }
}

/** The new chat; asking again while the old one is still there gives the same one, never a second. 404; 409 with the reason in words. */
export async function goOnInNew(d: NextDeps, id: string): Promise<ManagerRecord> {
  const { reg, db } = d;
  const nextOf = (rec: ManagerRecord) => (rec.continuedIn ? reg.list().find((m) => m.id === rec.continuedIn) : undefined);
  const drop = (rec: ManagerRecord) => reg.forget(rec.id).catch((err: unknown) => d.log(`manager ${rec.id}: removing it after a hand-over that did not happen failed: ${msg(err)}`));
  const { manager: was } = reg.status(id); // 404 unknown
  let before = nextOf(was);
  if (before?.takesOver) before = await reg.locks.withWriter(id, async () => nextOf(reg.status(id).manager)); // it may still fail
  if (before) return before;
  const no = notNow(d, was);
  if (no) throw conflict(no);
  // Started outside the old chat's lock: at the cap the start may have to put that chat to sleep.
  const fresh = await reg.start({ cwd: was.cwd, agent: was.agent, separate: true, ...(was.model ? { model: was.model } : {}), ...(was.effort ? { effort: was.effort } : {}), ...(was.workspace ? { workspace: true } : {}) });
  const next = await reg.locks.withWriter(id, async () => {
    const old = reg.list().find((m) => m.id === id);
    const already = old && nextOf(old); // a second click that came in meanwhile
    const why = already ? null : old ? notNow(d, old) : "This chat was closed meanwhile.";
    if (!old || already || why) {
      await drop(fresh);
      if (already) return already;
      throw conflict(why!);
    }
    let work: OpenWork;
    let taken: string | undefined;
    let moved = false;
    try {
      // "Don't ask" is not taken along: that needs his yes in each chat.
      if (old.permissionMode && old.permissionMode !== "bypassPermissions") await reg.setPermissionMode(fresh.id, old.permissionMode, BY);
      if (old.title) reg.setTitle(fresh.id, { title: old.title, rank: TITLE_RANK.prompt }, BY);
      if (old.name) await reg.rename(fresh.id, old.name, BY);
      // From this look to the send nothing else runs, so what came in until now is told or moved, and the rest finds the new chat.
      if (answerSending(db, id)) throw conflict(ANSWER_UNDERWAY);
      work = openWorkOf(db, id);
      const { note: whole, otherWork } = reg.status(id).manager;
      taken = whole;
      const note = whole && withoutKeptMark(whole);
      reg.linkChats(id, fresh.id); // on disk first: a host that dies from here on puts it right at its start (settleHandOvers)
      moveOpenWork(db, id, fresh.id);
      moved = true;
      await reg.send(fresh.id, [d.takeover(old, fresh.id), openWorkNote(work), note ? `Not read by the previous chat yet:\n${note}` : ""].filter(Boolean).join("\n\n"), crypto.randomUUID(), "app", [], "owner", { same: !(note && otherWork) });
    } catch (err) {
      if (moved) moveOpenWork(db, fresh.id, id);
      reg.linkChats(id, null);
      await drop(fresh);
      throw conflict(`The new chat could not take over, so everything is still here: ${msg(err)}`);
    }
    await finish(d, old, fresh.id, taken);
    d.changed([id, fresh.id]);
    d.log(`manager ${id}: goes on in ${fresh.id} (${work.requests.length} requests, ${work.questions.length} questions, ${work.unfiled} messages moved)`);
    return reg.status(fresh.id).manager;
  });
  await retire(d, id);
  return next;
}
