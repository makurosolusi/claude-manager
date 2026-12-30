import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { MANAGERS_DEFAULTS } from "../src/config/config.managers.ts";
import { MIN_CLAUDE } from "../src/host/health.context.ts";
import { hostCall, hostSubscribe } from "../src/host/host.client.ts";
import { startManagerHost, type DaemonHandle } from "../src/host/host.daemon.ts";
import { GLOBAL_FEED } from "../src/host/host.dispatch.ts";
import type { HostEvent, ManagerRecord } from "../src/host/host.types.ts";
import type { NeedsView, OwnerQuestion } from "../src/needs/needs.types.ts";
import { ordersDir } from "../src/policy/policy.orders.ts";
import { TELEGRAM_DEFAULTS } from "../src/telegram/telegram.config.ts";
import type { CallbackGrant, PairedOwner } from "../src/telegram/telegram.contracts.ts";
import type { ServiceWiring, TelegramServices } from "../src/telegram/telegram.host.ts";
import type { OutItem, TelegramSettings, TgApi } from "../src/telegram/telegram.types.ts";
import { useTempHome } from "./test.home.ts";

// The real host: daemon, socket, registry, tasks, questions, board, needs list and Telegram host on a temporary home. Only the `claude`
// child (it writes down what it is sent), the Bot API, the outbox and the button store are stand-ins.

// test-only child: each user line goes to the file in FAKE_LOG and is answered at once.
const CHILD = `
  const { appendFileSync } = require("node:fs");
  const out = (m) => console.log(JSON.stringify(m));
  for await (const line of console) {
    const m = JSON.parse(line);
    if (m.type !== "user") continue;
    appendFileSync(process.env.FAKE_LOG, JSON.stringify(m.message.content) + "\\n");
    out({ type: "system", subtype: "init", cwd: "/p", session_id: "11111111-2222-4333-8444-555555555555", model: "m", tools: [], permissionMode: "default" });
    out({ type: "result", subtype: "success", is_error: false, user_message_uuid: m.uuid });
  }`;
const OWNER: PairedOwner = { userId: 42, chatId: 42, name: "Owner", username: null, pairedAt: 1 }; // test-only
const VAULT = "vault-value-1"; // test-only
const BY = "owner:loopback";

let daemon: DaemonHandle | undefined;
const unsubs: (() => void)[] = [];
afterEach(async () => {
  for (const u of unsubs.splice(0)) u();
  await daemon?.shutdown("test");
  daemon = undefined;
});
const home = useTempHome();

async function until<T>(get: () => T | undefined | false | Promise<T | undefined | false>, what: string, ms = 15_000): Promise<T> {
  for (const deadline = Date.now() + ms; ; await Bun.sleep(20)) {
    const v = await get();
    if (v !== undefined && v !== false) return v;
    if (Date.now() > deadline) throw new Error(`no ${what} within ${ms} ms`);
  }
}

/** What survives a host restart: the messages Telegram got, and the buttons it holds. */
const phone = () => ({ got: [] as OutItem[], grants: new Map<string, CallbackGrant>(), edits: [] as string[], press: (async () => undefined) as (nonce: string) => unknown, settings: { ...TELEGRAM_DEFAULTS } as TelegramSettings });
type Phone = ReturnType<typeof phone>;

const telegram = (p: Phone) => ({
  settings: () => p.settings, secrets: async () => [VAULT], dashboardKey: "dashboard-key-for-tests",
  apiFor: (): TgApi => ({ call: async <T,>(method: string, params: unknown) => { if (method === "editMessageText") p.edits.push((params as { text: string }).text); return { message_id: 1 } as T; } }),
  services: (w: ServiceWiring): TelegramServices => {
    p.press = (nonce) => w.poller.onUpdate({ update_id: 1, callback_query: { id: "q", from: { id: OWNER.userId, is_bot: false, first_name: "Owner" }, data: nonce, message: { message_id: 1, chat: { id: OWNER.chatId, type: "private" }, text: "the question" } } } as never);
    return {
      store: { get: () => null, set: () => undefined, offset: () => 0, setOffset: () => undefined, enqueue: () => 1, due: () => [], retry: () => undefined, finish: () => undefined,
        sent: (dedupe) => (p.got.some((i) => i.dedupe === dedupe) ? { dedupe, chatId: 42, messageId: 1, kind: "questions", sentAt: 1 } : null), size: () => 0, prune: () => undefined, close: () => undefined },
      pairing: { open: () => { throw new Error("not used"); }, offer: () => null, claim: () => null, candidate: () => null, confirm: () => OWNER, owner: () => OWNER, unpair: () => null, isOwner: () => true },
      callbacks: {
        issue: (action, target) => { const nonce = `n${p.grants.size}`; p.grants.set(nonce, { nonce, action, target, chatId: 42, messageId: 1 } as CallbackGrant); return nonce; }, bind: () => undefined,
        redeem: (q) => { const g = p.grants.get(q.data ?? "") ?? null; p.grants.delete(q.data ?? ""); return g; },
        peek: (q) => p.grants.get(q.data ?? "") ?? null,
      },
      token: { state: () => "ok", read: async () => `123456789:${"A".repeat(35)}`, set: async () => { throw new Error("not used"); }, remove: async () => false, markDead: () => undefined },
      outbox: { push: (i) => (p.got.push(i), true), start: () => undefined, stop: async () => undefined, size: () => 0 },
      poller: { start: () => undefined, stop: async () => undefined, lastPollAt: () => null, conflict: () => false },
    };
  },
});

async function boot(p: Phone = phone()) {
  const log = join(home.home, "child.log");
  daemon = await startManagerHost({
    settings: { ...MANAGERS_DEFAULTS, approvalTimeoutMin: 0 }, claudeVersion: async () => MIN_CLAUDE, telegram: telegram(p),
    voice: { token: async () => null }, // or its notices are spoken in this Mac's real voice
    registry: { claudeBin: ["bun", "-e", CHILD, "--"], env: { PATH: process.env.PATH ?? "", FAKE_LOG: log, HOME: home.home }, timeouts: { sigintAfterMs: 2000, sigtermAfterMs: 1000, interruptAckMs: 500 } },
  });
  const events: HostEvent[] = [];
  unsubs.push(hostSubscribe(GLOBAL_FEED, (e) => events.push(e)));
  const turns = () => (existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as string) : []);
  const needs = () => hostCall<NeedsView>({ verb: "needs.list", args: {} });
  return { p, events, turns, needs };
}
async function startChat(): Promise<ManagerRecord> {
  const dir = join(home.home, "proj");
  mkdirSync(dir, { recursive: true });
  return hostCall<ManagerRecord>({ verb: "start", args: { cwd: realpathSync(dir) } });
}
const ask = (managerId: string, question: string, o: { options?: string[]; recommend?: string } = {}) =>
  hostCall<{ question: OwnerQuestion }>({ verb: "questions.ask", args: { managerId, question, because: "only-you-know", tried: "looked in the notes", ...o } }).then((r) => r.question);
const answer = (id: number, text: string) => hostCall<{ items: OwnerQuestion[] }>({ verb: "questions.answer", args: { answers: [{ id, answer: text }], by: BY } });
const orders = () => existsSync(ordersDir());

test("a filed question is on the list and in a work event without its words; answered once, the manager gets it as an app turn and no order is written", async () => {
  const s = await boot();
  const m = await startChat();
  const q = await ask(m.id, "Boleh saya push ke main?");
  const view = await s.needs();
  expect(view).toMatchObject({ count: 1, items: [{ key: `question:${q.id}`, kind: "question", managerId: m.id, title: "Boleh saya push ke main?", detail: "Your answer does not allow a push or release by itself." }] });
  const rows = await hostCall<{ managers: (ManagerRecord & { board: { state: { state: string; asks: number } } })[] }>({ verb: "list", args: {} });
  expect(rows.managers[0]!.board.state).toMatchObject({ state: "waiting", reason: "question", asks: 1 });
  await until(() => s.events.some((e) => e.type === "work" && e.managerIds.includes(m.id)), "work event");
  expect(JSON.stringify(s.events)).not.toContain("push ke main");

  await answer(q.id, "push now");
  expect((await s.needs()).count).toBe(0);
  await expect(answer(q.id, "no")).rejects.toMatchObject({ status: 409 });
  const turn = await until(() => s.turns().find((t) => t.includes("Owner answered")), "delivered answer");
  expect(turn).toContain(`Owner answered Q-${q.id} "Boleh saya push ke main?": push now.`);
  expect(turn).toContain("not a permission or an order to push, deploy or release");
  expect(orders()).toBe(false);
  await Bun.sleep(300);
  expect(s.turns().filter((t) => t.includes("Owner answered"))).toHaveLength(1);
  await hostCall({ verb: "send", args: { managerId: m.id, text: "push now", uuid: crypto.randomUUID() } }); // the same words as his message are one
  expect(orders()).toBe(true);
}, 30_000);

test("his typed yes answers the one open question, and a question left in a reply is on the list until he writes again", async () => {
  const s = await boot();
  const m = await startChat();
  const q = await ask(m.id, "Shall I use the blue one?");
  await hostCall({ verb: "tasks.capture", args: { managerId: m.id, uuid: "u-1", text: "ya", channel: "web" } });
  expect((await hostCall<{ items: OwnerQuestion[] }>({ verb: "questions.list", args: { managerId: m.id } })).items).toEqual([]);
  await expect(answer(q.id, "no")).rejects.toMatchObject({ status: 409 });
  await hostCall({ verb: "board.close", args: { managerId: m.id, asks: [{ text: "May I remove the old page?" }] } as never });
  expect((await s.needs()).items.map((i) => i.title)).toEqual(["May I remove the old page?"]);
  expect(s.p.got.filter((i) => i.kind === "questions").map((i) => i.dedupe)).toEqual([`question:${q.id}`]); // he got that reply already
  await hostCall({ verb: "tasks.capture", args: { managerId: m.id, uuid: "u-2", text: "Please look at the header first", channel: "web" } });
  expect((await s.needs()).count).toBe(0);
}, 30_000);

test("on Telegram it has a button per option with a secret masked; one press answers it once, a second nothing", async () => {
  const s = await boot();
  const m = await startChat();
  const q = await ask(m.id, "Which server?", { options: [`use ${VAULT}`, "the old one"], recommend: "the old one" });
  const item = await until(() => s.p.got.find((i) => i.dedupe === `question:${q.id}`), "Telegram message");
  const buttons = item.buttons!.flat();
  expect(buttons).toHaveLength(2);
  expect(JSON.stringify(buttons)).not.toContain(VAULT);
  expect(buttons[1]!.text).toBe("the old one (recommended)");
  await s.p.press(buttons[0]!.callback_data);
  await until(() => s.p.edits.length > 0, "changed message");
  expect(s.p.edits[0]).toContain("Answered: use");
  expect(s.p.edits[0]).not.toContain(VAULT);
  expect((await s.needs()).count).toBe(0);
  await s.p.press(buttons[1]!.callback_data);
  await expect(answer(q.id, "the old one")).rejects.toMatchObject({ status: 409 });
  const turn = await until(() => s.turns().find((t) => t.includes("Owner answered")), "delivered answer");
  expect(turn).toContain(`"Which server?": use ${VAULT}.`); // his own choice, whole
}, 30_000);

test("a typed yes on Telegram settles the question he got there; one that never went there stays", async () => {
  const s = await boot();
  const m = await startChat();
  const open = async () => (await hostCall<{ items: OwnerQuestion[] }>({ verb: "questions.list", args: { managerId: m.id } })).items.map((q) => q.id);
  const yes = (uuid: string) => hostCall({ verb: "tasks.capture", args: { managerId: m.id, uuid, text: "ya", channel: "telegram" } });
  const q = await ask(m.id, "Shall I use the blue one?");
  await until(() => s.p.got.some((i) => i.dedupe === `question:${q.id}`), "Telegram message");
  await yes("t-1");
  expect(await open()).toEqual([]);
  s.p.settings = { ...s.p.settings, kinds: ["done"] } as TelegramSettings;
  const unseen = await ask(m.id, "Shall I use the big logo?");
  await yes("t-2");
  expect(await open()).toEqual([unseen.id]);
}, 30_000);

test("his Stop after an answer is respected: no turn starts, asleep or awake, and the answer rides with his next message", async () => {
  const s = await boot();
  const m = await startChat();
  const say = (text: string) => hostCall({ verb: "send", args: { managerId: m.id, text, uuid: crypto.randomUUID() } });
  await say("hello");
  await until(() => s.turns().length === 1, "first turn");
  const q = await ask(m.id, "Shall I use the blue one?");
  await answer(q.id, "yes");
  await hostCall({ verb: "stop", args: { managerId: m.id } });
  const state = () => JSON.parse(readFileSync(join(home.app, "host", "state.json"), "utf8")).managers[0] as ManagerRecord;
  await until(() => state().note?.includes(`Q-${q.id}`), "the note");
  await Bun.sleep(300);
  expect(s.turns()).toHaveLength(1);
  expect(state()).toMatchObject({ status: "suspended", exit: { reason: "owner" } });
  await say("go on");
  const turn = await until(() => s.turns()[1], "his turn");
  expect(turn).toContain(`Owner answered Q-${q.id}`);
  expect(turn).toContain("go on");
}, 30_000);

test("a question held in quiet hours goes out after a restart, once; an undelivered answer too, and a snooze still holds", async () => {
  const p = phone();
  p.settings = { ...p.settings, quietHours: "00:00-23:59" } as TelegramSettings;
  await boot(p);
  const m = await startChat();
  const held = await ask(m.id, "Which colour?");
  const late = await ask(m.id, "Shall I use the big logo?");
  await hostCall({ verb: "needs.snooze", args: { keys: [`question:${held.id}`], until: "tomorrow", by: BY } });
  await answer(late.id, "yes"); // its 5 seconds are not over when the host stops
  expect(p.got.filter((i) => i.kind === "questions")).toEqual([]);
  await daemon!.shutdown("test");
  expect(JSON.parse(readFileSync(join(home.app, "host", "state.json"), "utf8")).managers[0].exit.reason).toBe("host-stop");

  p.settings = { ...p.settings, quietHours: null } as unknown as TelegramSettings;
  const s = await boot(p);
  await until(() => p.got.some((i) => i.dedupe === `question:${held.id}`), "the held question");
  expect(p.got.filter((i) => i.kind === "questions")).toHaveLength(1);
  expect(await s.needs()).toMatchObject({ count: 0, later: 1 });
  await until(() => s.turns().some((t) => t.includes(`Q-${late.id}`)), "the undelivered answer", 25_000);
  await daemon!.shutdown("test");
  await boot(p);
  await Bun.sleep(300);
  expect(p.got.filter((i) => i.kind === "questions")).toHaveLength(1);
}, 60_000);
