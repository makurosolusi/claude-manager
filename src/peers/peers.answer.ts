import type { Database } from "bun:sqlite";
import { ensureIdentity } from "./peers.identity.ts";
import { ctxDir } from "./peers.relay.ts";
import { sendRaw } from "./peers.chat.ts";
import type { ChatCtx, ChatMsg, LocalManager } from "./peers.chat.types.ts";
import { addressOf, buildDirectory, deviceOfHandle, humanHandle, managerHandle, osUser } from "./peers.directory.ts";
import { labelTail } from "./peers.handle.ts";
import { getContact, type Contact } from "./peers.contacts.ts";
import { mayReach, mayReachAny } from "./peers.perms.ts";
import { newId } from "./peers.thread.ts";
import type { Identity } from "./peers.types.ts";

// The host answers calls and directory requests by itself: the model is never woken for them. A call returns the identity
// card of the manager asked (device, project, name, address, what it is on); a directory request returns devices -> projects -> managers.
// Another device gets only what its contact perms allow (peers.perms.ts): by default a friend sees no project and may call no manager.

interface Job { seq: number; kind: "call" | "dir"; from_device: string; msg_id: string; target: string | null }

const card = (me: Identity, m: LocalManager | undefined): Record<string, unknown> =>
  m
    ? { found: true, device: { id: me.deviceId, name: me.name, user: osUser() }, project: m.project, label: labelTail(m.label), name: m.name ?? null, handle: managerHandle(me.deviceId, m.label), address: addressOf(me, m), status: m.status, task: m.task ?? null }
    : { found: false, device: { id: me.deviceId, name: me.name, user: osUser() } };

const CALL_REFUSED = "The owner of this device has not allowed calls to its managers. You can still chat with them.";
/** The answer to a contact that may call no manager here: the same whether the manager exists or not, so it tells nothing. */
const refusal = (me: Identity): Record<string, unknown> => ({ found: false, refused: true, note: CALL_REFUSED, device: { id: me.deviceId, name: me.name } });

/** The card a call gets: a contact without the call grant is refused; a hidden or not granted project, and Central asked by a friend, answer as not found. */
function callAnswer(me: Identity, managers: readonly LocalManager[], target: string | null, remote: boolean, asker: Contact | null): Record<string, unknown> {
  if (remote && !mayReachAny(asker, "call")) return refusal(me);
  const m = target && deviceOfHandle(target) === me.deviceId ? managers.find((x) => managerHandle(me.deviceId, x.label) === target) : undefined;
  const reachable = m && (!remote || ((!m.central || asker?.trust === "mine") && !me.hiddenProjects.includes(m.project) && mayReach(asker, m.project, "call")));
  return card(me, reachable ? m : undefined);
}

/** Answers every open call and directory request once. A failed answer is logged and dropped (the asker times out and may call again). */
export async function answerWork(ctx: ChatCtx, db: Database): Promise<number> {
  const jobs = db.query("SELECT seq, kind, from_device, msg_id, target FROM work WHERE done = 0 AND kind IN ('call', 'dir') ORDER BY seq").all() as Job[];
  if (!jobs.length) return 0;
  const me = await ensureIdentity(ctxDir(ctx));
  const managers = ctx.managers?.() ?? [];
  const who = { handle: humanHandle(me.deviceId), name: me.name, user: osUser() };
  for (const j of jobs) {
    db.query("UPDATE work SET done = 1 WHERE seq = ?").run(j.seq);
    const remote = j.from_device !== me.deviceId;
    const out: ChatMsg = { v: 1, k: j.kind === "call" ? "card" : "dir", id: newId(), thread: j.msg_id, members: [who.handle], from: who, re: j.msg_id };
    const asker = remote ? getContact(db, j.from_device) : null;
    out.data = j.kind === "dir" ? buildDirectory(me, managers, remote, (p) => mayReach(asker, p, "dir"), asker?.trust === "mine") : callAnswer(me, managers, j.target, remote, asker);
    try {
      await sendRaw(ctx, db, me, j.from_device, out);
    } catch (err) {
      ctx.log?.(`peers: could not answer ${j.kind} from ${j.from_device}: ${(err as Error).message}`);
    }
  }
  return jobs.length;
}
