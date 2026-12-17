import type { Database } from "bun:sqlite";
import { ensureIdentity } from "./peers.identity.ts";
import { ctxDir } from "./peers.relay.ts";
import { sendRaw } from "./peers.chat.ts";
import type { ChatCtx, ChatMsg, LocalManager } from "./peers.chat.types.ts";
import { addressOf, buildDirectory, deviceOfHandle, humanHandle, managerHandle, osUser } from "./peers.directory.ts";
import { labelTail } from "./peers.handle.ts";
import { newId } from "./peers.thread.ts";
import type { Identity } from "./peers.types.ts";

// The host answers calls and directory requests by itself: the model is never woken for them. A call returns the identity
// card of the manager asked (device, project, name, address, what it is on); a directory request returns devices -> projects -> managers.

interface Job { seq: number; kind: "call" | "dir"; from_device: string; msg_id: string; target: string | null }

const card = (me: Identity, m: LocalManager | undefined): Record<string, unknown> =>
  m
    ? { found: true, device: { id: me.deviceId, name: me.name, user: osUser() }, project: m.project, label: labelTail(m.label), name: m.name ?? null, handle: managerHandle(me.deviceId, m.label), address: addressOf(me, m), status: m.status, task: m.task ?? null }
    : { found: false, device: { id: me.deviceId, name: me.name, user: osUser() } };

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
    if (j.kind === "dir") out.data = buildDirectory(me, managers, remote);
    else {
      const m = j.target && deviceOfHandle(j.target) === me.deviceId ? managers.find((x) => managerHandle(me.deviceId, x.label) === j.target) : undefined;
      out.data = card(me, m && !(remote && me.hiddenProjects.includes(m.project)) ? m : undefined);
    }
    try {
      await sendRaw(ctx, db, me, j.from_device, out);
    } catch (err) {
      ctx.log?.(`peers: could not answer ${j.kind} from ${j.from_device}: ${(err as Error).message}`);
    }
  }
  return jobs.length;
}
