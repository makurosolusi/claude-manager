import { afterEach, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { ANSWER_WAIT_MS, askTurnText, GONE_KEEP_MS, startNeedAsks, storedAsks, type NeedAskDeps } from "../src/needs/needs.ask.host.ts";
import type { NeedItem, NeedsVerbs, NeedsView } from "../src/needs/needs.types.ts";
import { APP_MARK } from "../src/policy/policy.orders.delivered.ts";
import { openTasksDb } from "../src/tasks/tasks.db.ts";
import { useTempHome } from "./test.home.ts";

const home = useTempHome();
const BY = "owner:loopback";
const CTX = {} as never;
type Chat = ReturnType<NeedAskDeps["reg"]["list"]>[number];
const chat = (id: string, o: Partial<Chat> = {}): Chat => ({ id, callName: id, status: "waiting", mode: "chat", transcriptPath: null, ...o }) as Chat;
const item = (key: string, managerId: string | null = "m1"): NeedItem => ({ key, keys: [key], kind: "question", at: 1, managerId, taskId: null, title: "Which colour?", tone: "warning", canSnooze: true });

let dbs: { close(): void }[] = [];
afterEach(() => dbs.splice(0).forEach((d) => d.close()));

function setup() {
  const db = openTasksDb(join(home.app, "tasks", "tasks.db"));
  dbs.push(db);
  const s = {
    db, chats: [chat("m1"), chat("m2")], items: [item("question:1")], sent: [] as { id: string; text: string; uuid: string; from: string }[],
    changed: [] as string[][], paused: false, approval: false, refuse: null as string | null, t: 1_000_000,
  };
  const start = () => startNeedAsks({
    db, log: () => undefined, now: () => s.t,
    reg: { list: () => s.chats, send: async (id, text, uuid, from) => { if (s.refuse) throw new Error(s.refuse); s.sent.push({ id, text, uuid, from }); } },
    view: async () => ({ at: s.t, count: s.items.length, items: s.items, later: 0, partial: [], closed: [] }) satisfies NeedsView,
    budgetPaused: () => s.paused, waiting: () => s.approval, onChanged: (ids) => s.changed.push(ids),
  });
  const host = start();
  const ask = (a: Partial<NeedsVerbs["needs.ask"]["args"]> = {}, h = host) => Promise.resolve(h.handlers["needs.ask"]!({ key: "question:1", text: "What is this?", by: BY, ...a }, CTX));
  const ev = (e: object, managerId = "m1", h = host) => h.onEvent({ type: "ev", managerId, ev: e as never });
  const user = (uuid: string, m = "m1", h = host) => ev({ type: "user", uuid, text: "q" }, m, h);
  const say = (text: string, m = "m1", h = host) => ev({ type: "message", msgId: "x", text, toolUses: [] }, m, h);
  const end = (uuid: string | null, o: object = {}, m = "m1", h = host) => ev({ type: "turn_end", subtype: "success", isError: false, terminalReason: null, userMessageUuid: uuid, ...o }, m, h);
  const rows = () => storedAsks(db);
  return { s, host, start, ask, ev, user, say, end, rows };
}

test("asked: an app turn with the item and his words; answered with the reply, secrets masked and cut", async () => {
  const { s, host, ask, user, say, end, rows } = setup();
  const { ask: made } = await ask();
  expect(made).toMatchObject({ key: "question:1", managerId: "m1", text: "What is this?", state: "sent", answer: null, why: null });
  expect(s.sent).toHaveLength(1);
  const turn = s.sent[0]!;
  expect(turn).toMatchObject({ id: "m1", from: "app" });
  expect(turn.text.startsWith(APP_MARK)).toBe(true);
  expect(turn.text).toContain('"Which colour?"');
  expect(turn.text).toContain('"What is this?"');
  expect(turn.text).toContain("no order and no permission");
  expect(turn.text).not.toContain("from the chat");
  expect(host.answering("m1")).toBe(false);
  user(turn.uuid);
  expect(host.answering("m1")).toBe(true);
  say(`It is the colour. password=hunter2secret ${"word ".repeat(1500)}`);
  end(turn.uuid);
  expect(host.answering("m1")).toBe(false);
  const [done] = rows();
  expect(done).toMatchObject({ state: "answered", why: null });
  expect(done!.answer!.length).toBe(4000);
  expect(done!.answer).not.toContain("hunter2secret");
  expect(s.changed.length).toBe(2);
});

test("the turn says what his words may settle: the item itself, and never an approval", () => {
  const text = (o: Partial<NeedItem>) => askTurnText({ ...item("task:7"), taskId: 7, ...o }, "ini sudah beres", null);
  expect(text({})).toContain("(task T-7)");
  expect(text({})).toContain("Only if his words say it is settled");
  expect(text({})).toContain("tasks_close on T-7 as done, his words as evidence");
  expect(text({})).toContain("take T-7 back to work");
  expect(text({ key: "question:3" })).toContain("owner_question close on Q-3");
  const approval = text({ key: "approval:a1", kind: "approval" });
  expect(approval).toContain("Leave the item open.");
  expect(approval).not.toContain("settled");
  for (const t of [text({}), approval]) expect(t).toContain("never push, release, deploy, approve, spend or delete");
});

test("another chat answers: it is told whose item it is", async () => {
  const { s, ask } = setup();
  await ask({ to: "m2" });
  expect(s.sent[0]).toMatchObject({ id: "m2" });
  expect(s.sent[0]!.text).toContain('(from the chat "m1")');
});

test("queued behind a running turn: that turn is not the answer; joined into one turn that names another uuid, it is", async () => {
  const { s, ask, user, say, end, ev, rows } = setup();
  await ask();
  say("about the work");
  end("other");
  expect(rows()[0]!.state).toBe("sent");
  ev({ type: "lifecycle", commandUuid: s.sent[0]!.uuid, state: "started" });
  user("another-of-the-same-turn");
  say("Blue is for links.");
  end("another-of-the-same-turn");
  expect(rows()[0]).toMatchObject({ state: "answered", answer: "Blue is for links." });
});

test("an interrupted, failed, silent or stopped turn fails with why", async () => {
  const { s, host, ask, user, say, end, rows } = setup();
  const run = async (how: (uuid: string) => void) => {
    await ask();
    const uuid = s.sent.at(-1)!.uuid;
    user(uuid);
    how(uuid);
    return rows().at(-1)!;
  };
  expect(await run((u) => (say("half"), end(u, { subtype: "interrupted" })))).toMatchObject({ state: "failed", answer: null, why: "the answer was interrupted" });
  expect(await run((u) => end(u, { isError: true }))).toMatchObject({ state: "failed", why: "the manager's turn ended with an error" });
  expect(await run((u) => end(u))).toMatchObject({ state: "failed", why: "the manager wrote no answer" });
  expect(await run(() => host.onEvent({ type: "status", managerId: "m1", status: "suspended", manager: {} as never }))).toMatchObject({ state: "failed", why: "the chat stopped before it answered" });
});

test("a removed chat and 2 hours without an answer fail it", async () => {
  const { s, host, ask, rows } = setup();
  await ask();
  s.t += ANSWER_WAIT_MS + 1;
  await host.tick();
  expect(rows()[0]).toMatchObject({ state: "failed", why: "no answer after 2 hours" });
  await ask();
  s.chats = [chat("m2")];
  await host.tick();
  expect(rows()[1]).toMatchObject({ state: "failed", why: "the chat was removed" });
});

test("after a restart the answer is read from the transcript once the chat rests; without one it fails", async () => {
  const { s, host, start, ask, rows } = setup();
  await ask();
  const uuid = s.sent[0]!.uuid;
  const path = join(home.home, "t.jsonl");
  writeFileSync(path, [
    { type: "user", uuid, message: { content: "q" } },
    { type: "assistant", message: { content: [{ type: "text", text: "It waits for your colour." }] } },
  ].map((l) => JSON.stringify(l)).join("\n"));
  host.dispose();
  host.onEvent({ type: "status", managerId: "m1", status: "suspended", manager: {} as never });
  expect(rows()[0]!.state).toBe("sent");

  s.chats = [chat("m1", { status: "working", transcriptPath: path })];
  const next = start();
  expect(next.answering("m1")).toBe(true);
  await next.tick();
  expect(rows()[0]!.state).toBe("sent");
  s.chats = [chat("m1", { transcriptPath: path })];
  await next.tick();
  expect(rows()[0]).toMatchObject({ state: "answered", answer: "It waits for your colour." });

  await ask({}, next);
  s.chats = [chat("m1")];
  await start().tick();
  expect(rows()[1]).toMatchObject({ state: "failed", why: "the host restarted before the manager answered" });
});

test("refused with nothing stored: bad text, gone item, one still open, no chat, spending limit, approval, a send that fails", async () => {
  const { s, ask, rows } = setup();
  for (const text of ["", "  ", "x".repeat(1001), 5]) await expect(ask({ text: text as string })).rejects.toMatchObject({ reason: "invalid" });
  await expect(ask({ by: "manager:m1" })).rejects.toMatchObject({ reason: "invalid" });
  await expect(ask({ key: "question:9" })).rejects.toMatchObject({ reason: "not_found" });
  await expect(ask({ to: "nobody" })).rejects.toMatchObject({ reason: "conflict" });
  s.chats = [chat("m1", { unattended: true }), chat("m2", { mode: "terminal" })];
  await expect(ask()).rejects.toMatchObject({ reason: "conflict" });
  await expect(ask({ to: "m2" })).rejects.toMatchObject({ reason: "conflict" });
  s.chats = [chat("m1")];
  s.paused = true;
  await expect(ask()).rejects.toThrow("spending limit");
  s.paused = false;
  s.approval = true;
  await expect(ask()).rejects.toThrow("approval");
  s.approval = false;
  s.refuse = "too many chats at once";
  await expect(ask()).rejects.toMatchObject({ reason: "conflict", message: "Not asked: too many chats at once" });
  s.items = [item("job:1", null)];
  await expect(ask({ key: "job:1" })).rejects.toThrow("no chat can take");
  expect(rows()).toEqual([]);
  expect(s.sent).toEqual([]);

  s.refuse = null;
  s.items = [item("question:1")];
  await ask();
  await expect(ask({ text: "again?" })).rejects.toThrow("still being answered");
  expect(rows()).toHaveLength(1);
});

test("rows go a day after their item left the list, and stay when it came back", async () => {
  const { s, host, ask, user, say, end, rows } = setup();
  await ask();
  user(s.sent[0]!.uuid);
  say("ok");
  end(s.sent[0]!.uuid);
  const all = s.items;
  s.items = [];
  await host.tick();
  s.t += GONE_KEEP_MS - 1;
  await host.tick();
  expect(rows()).toHaveLength(1);
  s.items = all;
  await host.tick();
  s.items = [];
  await host.tick();
  expect(rows()).toHaveLength(1);
  s.t += GONE_KEEP_MS;
  await host.tick();
  expect(rows()).toEqual([]);
});
