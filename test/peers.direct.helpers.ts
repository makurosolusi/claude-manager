import { expect } from "bun:test";
import type { MessageOutcome, MessageTurn } from "../src/host/manager.message.ts";
import { dropMessageLock, writeMessageLock } from "../src/policy/message.lock.ts";
import { sendText } from "../src/peers/peers.chat.actions.ts";
import { managerSender } from "../src/peers/peers.chat.ts";
import type { ChatMsg, LocalManager } from "../src/peers/peers.chat.types.ts";
import { saveContact } from "../src/peers/peers.contacts.ts";
import { recordMessage } from "../src/peers/peers.db.ts";
import { deskTick, type DeskCtx } from "../src/peers/peers.desk.ts";
import { askOwner, directTick } from "../src/peers/peers.direct.ts";
import { managerHandle } from "../src/peers/peers.directory.ts";
import { ensureIdentity } from "../src/peers/peers.identity.ts";
import type { Perms } from "../src/peers/peers.perms.ts";
import { getReview } from "../src/peers/peers.review.ts";
import { newId, onReviewArrival, routeMessage } from "../src/peers/peers.thread.ts";
import { chatTick } from "../src/peers/peers.wake.ts";
import { cleanDirs, makeDevice } from "./peers.link.helpers.ts";

// One device with a linked friend (or own device) and a fake host that gives message turns. The relay address is closed.

const dirs: string[] = [];
const offs: (() => void)[] = [];
export const cleanSetups = (): void => { for (const off of offs.splice(0)) off(); cleanDirs(dirs); };
const NOWHERE = "http://127.0.0.1:1";

export async function setup(o: { trust?: "mine" | "contact"; perms?: Perms; central?: boolean } = {}) {
  const dev = await makeDevice("home", NOWHERE, dirs), pal = await makeDevice("pal", NOWHERE, dirs);
  const me = await ensureIdentity(dev.dir), friend = await ensureIdentity(pal.dir);
  saveContact(dev.db, { deviceId: friend.deviceId, name: "nabila", signPub: friend.signPub, boxPub: friend.boxPub, trust: o.trust ?? "contact", perms: o.perms ?? null });
  const managers: LocalManager[] = [{ id: "m1", label: "home · web", project: "web", call: "baru", status: "waiting", ...(o.central ? { central: true as const } : {}) }, { id: "m2", label: "home · api", project: "api", status: "waiting" }];
  const web = managerHandle(me.deviceId, "home · web"), api = managerHandle(me.deviceId, "home · api"), fox = `${friend.deviceId}/fox`;
  const wakes: [string, string][] = [], turns: { id: string; m: MessageTurn }[] = [], kinds: (string | null)[] = [], runs: unknown[] = [];
  offs.push(onReviewArrival((a) => kinds.push(a.kind ?? null)));
  /** What the fake host does with a turn: refuse it, or wait for `before`, start it, run `act` as the manager and end so. */
  const host: { refuse?: MessageOutcome; before?: () => unknown; end: MessageOutcome; act: (m: MessageTurn) => unknown; running: boolean } = { end: "answered", act: () => undefined, running: false };
  const ctx: DeskCtx = {
    ...dev.ctx, managers: () => managers, inject: async (id, text) => (wakes.push([id, text]), "turn"), log: () => undefined, claudeBin: "/x/claude", model: () => "haiku",
    run: async (argv) => (runs.push(argv), { code: 0, stdout: JSON.stringify({ type: "result", is_error: false, total_cost_usd: 0, structured_output: { reply: "desk says hi", ask: null } }), stderr: "" }),
    messaging: () => host.running,
    message: async (id, m, started) => {
      if (host.refuse) return host.refuse;
      await host.before?.();
      try { started(); } catch { return "unable"; } // as the real host answers it
      turns.push({ id, m });
      writeMessageLock(id, { turn: "t", thread: m.thread, msgs: m.msgs, at: Date.now() });
      try { await host.act(m); } finally { dropMessageLock(id); }
      return host.end;
    },
  };
  const send = (over: Partial<ChatMsg> = {}, at = Date.now()): ChatMsg => {
    const m: ChatMsg = { v: 1, k: "msg", id: newId(), thread: newId(), members: [fox, web], text: `hi there ${newId()}`, // the same text again makes no turn
 from: { handle: fox, name: "fox" }, ...over };
    recordMessage(dev.db, { id: m.id, thread: m.thread, from: friend.deviceId, body: JSON.stringify(m), at });
    expect(routeMessage(dev.db, me.deviceId, friend.deviceId, m, at)).toBe(true);
    return m;
  };
  const running = new Set<string>();
  const tick = async (now = Date.now()) => {
    await Promise.all(await directTick(ctx, dev.db, running, now));
    await deskTick(ctx, dev.db, now);
    await chatTick(ctx, dev.db, now + 60_000);
  };
  const row = (m: ChatMsg) => getReview(dev.db, friend.deviceId, m.id);
  const reply = (text = "hello friend") => (m: MessageTurn) => sendText(dev.ctx, dev.db, managerSender(me, managers[0]!), m.thread, text, "message-turn");
  const ask = (text = "Fix the login page") => (m: MessageTurn) => askOwner(dev.db, "m1", m.thread, text);
  return { db: dev.db, ctx, me, friend, managers, web, api, fox, wakes, turns, kinds, runs, host, send, tick, row, reply, ask };
}
export type Setup = Awaited<ReturnType<typeof setup>>;
