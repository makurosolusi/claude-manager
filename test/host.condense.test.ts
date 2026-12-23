import type { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { mapLine, newMapState } from "../src/host/chat.events.ts";
import { goOnInNew } from "../src/host/chat.next.ts";
import { ConnectionFailover } from "../src/host/connection.failover.ts";
import { CACHE_WARM_MS, Condenser, GO_ON, LEFT_OUT_HEAD, QUIET_MS } from "../src/host/host.condense.ts";
import type { ManagerRecord } from "../src/host/host.types.ts";
import { carryPath, renderCarry, type Carry } from "../src/policy/carry.ts";
import { wasDelivered } from "../src/policy/policy.orders.delivered.ts";
import { addQuestion, answerQuestion } from "../src/tasks/questions.store.ts";
import { openTasksDb } from "../src/tasks/tasks.db.ts";
import { upsertTask } from "../src/tasks/tasks.store.ts";
import { isForManager } from "../src/web/lib/chat.system.ts";
import { applySnapshot } from "../src/web/lib/managers.model.ts";
import { memPort } from "./connection.port.fixture.ts";
import { MIN, projectIn, regs, setup } from "./manager.registry.fixture.ts";
import { useTempHome } from "./test.home.ts";

// A chat's memory is kept in shape by itself (host.condense.ts), against a stand-in claude that does what each message says.

const dbs: Database[] = [];
afterEach(async () => {
  await Promise.all(regs.splice(0).map((r) => r.stopAll()));
  for (const db of dbs.splice(0)) db.close();
});
const home = useTempHome();
const BIN = join(import.meta.dir, "fixtures", "fake-claude-condense.ts");

async function chat(o: { compact?: string; workspace?: boolean; paused?: () => boolean; next?: (id: string) => Promise<ManagerRecord> } = {}) {
  const s = setup({ bin: BIN });
  const file = join(home.home, `${crypto.randomUUID()}.log`), gate = `${file}.gate`;
  writeFileSync(file, "");
  Object.assign(s.env, { FAKE_LOG: file, FAKE_GATE: gate, FAKE_COMPACT: o.compact ?? "ok", CLAUDE_MANAGER_TEST_PID: String(process.pid) });
  const db = openTasksDb(join(home.home, `${crypto.randomUUID()}.db`));
  dbs.push(db);
  const log: string[] = [];
  const condenser = new Condenser({ reg: s.reg, paused: o.paused ?? (() => false), log: (l) => log.push(l), env: {}, now: () => s.clock.t });
  s.reg.useDesk({ db, next: o.next ?? ((id) => goOnInNew({ reg: s.reg, db, takeover: () => "[claude-manager] You are taking over.", changed: () => undefined, log: (l) => log.push(l) }, id)) });
  // As the host wires it: how each turn ended reaches the record (connection.turns.ts).
  const turns = new ConnectionFailover({ registry: s.reg, port: memPort([]), log: (l) => log.push(l), notify: () => undefined });
  const push = s.events.push.bind(s.events);
  s.events.push = (...e) => (e.forEach((x) => turns.onEvent(x)), push(...e));
  const { id } = await s.reg.start({ cwd: projectIn(home.home), ...(o.workspace ? { workspace: true } : {}) });
  const lines = () => readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => l.replace(/^user /, ""));
  const compacts = () => lines().filter((l) => l === "/compact").length;
  const say = async (text: string) => {
    const uuid = crypto.randomUUID();
    await s.reg.send(id, text, uuid, "owner");
    await s.turnEnd(uuid);
    await rest();
  };
  /** No turn runs any more, the host's own included. */
  const rest = () => s.until(() => (s.reg.quietChild(id) ? true : undefined), "a quiet chat");
  /** `min` more minutes pass, then the minute tick runs; a condensing it began is waited for. */
  const later = async (min: number) => {
    s.clock.t += min * MIN;
    const before = compacts();
    const logged = log.length;
    await condenser.tick();
    if (log.length > logged) await s.until(() => (compacts() > before ? true : undefined), "the condensing");
  };
  const logged = (text: string) => s.until(() => (log.some((l) => l.includes(text)) ? true : undefined), text);
  return { ...s, id, db, log, file, lines, compacts, say, rest, later, logged, tick: () => condenser.tick(), open: () => writeFileSync(gate, ""), rec: () => s.reg.list().find((m) => m.id === id)! };
}

describe("a quiet moment", () => {
  test("a big chat is condensed after 20 quiet minutes, once, and nobody notices", async () => {
    const s = await chat();
    await s.say("BIG");
    const active = s.rec().lastEventAt;
    await s.later(19);
    expect(s.compacts()).toBe(0);
    const seen = s.events.length;
    await s.later(1);
    await s.logged("memory condensed (20000 tokens left)");
    await s.rest();
    await s.until(() => (s.children[0]!.ring.snapshot().some((e) => e.type === "lifecycle" && e.state === "completed") ? true : undefined), "its last line");
    const after = s.events.slice(seen);
    expect(after.filter((e) => e.type === "status").every((e) => e.type === "status" && e.status === "waiting")).toBe(true);
    const kinds = after.flatMap((e) => (e.type === "ev" ? [(e.ev as { type: string }).type] : []));
    expect(new Set(kinds)).toEqual(new Set(["system"])); // no turn end (sounds, notices), no message, no "/compact" of his
    expect(JSON.stringify(s.children[0]!.ring.snapshot())).not.toContain("/compact");
    expect(s.rec().lastEventAt).toBe(active); // not unread, not moved up
    expect(wasDelivered(s.id, "/compact")).toBe(true); // the prompt hook never takes it for his words
    await s.later(20);
    await s.later(20);
    expect(s.compacts()).toBe(1);
  }, 15_000);

  test("a small chat, and one whose cache is cold by now, are left alone", async () => {
    const s = await chat();
    await s.say("hello");
    await s.later(20);
    await s.say("BIG");
    await s.later(CACHE_WARM_MS / MIN);
    expect(s.compacts()).toBe(0);
  }, 15_000);

  test("a chat the idle reaper stops after 10 minutes is condensed right before", async () => {
    const s = await chat({ workspace: true });
    await s.say("BIG");
    await s.later(9);
    expect(s.compacts()).toBe(0);
    await s.later(1);
    expect(await s.reg.reapTick()).toEqual([]);
    expect(s.compacts()).toBe(1);
  }, 15_000);

  test.each(["BIG HELPER", "BIG SHELL"])("nothing is sent beside running work: %s", async (work) => {
    const s = await chat();
    const uuid = crypto.randomUUID();
    await s.reg.send(s.id, work, uuid, "owner");
    await s.turnEnd(uuid);
    for (let i = 0; i < 12; i++) await s.later(QUIET_MS / MIN);
    expect(s.compacts()).toBe(0);
  }, 15_000);

  test("nor during a turn, with an open approval, with an answer of his on its way, or at the spending limit", async () => {
    let paused = true;
    const s = await chat({ paused: () => paused });
    await s.say("BIG");
    await s.later(20);
    expect(s.compacts()).toBe(0);
    paused = false;
    const approval = s.approvals.createApproval({ managerId: s.id, requestId: "r1", tool: "Bash", input: {}, kind: "tool" }, new Date());
    await s.later(1);
    expect(s.compacts()).toBe(0);
    s.approvals.resolve(approval.id, { decision: "deny", by: "test" });
    const q = addQuestion(s.db, { managerId: s.id, project: "p", taskId: null, text: "Blue?", recommend: null, options: [], askedAt: 1, source: "tool" });
    answerQuestion(s.db, q.id, "yes", "him", 2);
    await s.later(1);
    expect(s.compacts()).toBe(0);
    s.db.run("UPDATE owner_questions SET delivered_at = 3");
    await s.reg.send(s.id, "HOLD", "u-hold", "owner");
    await s.later(25);
    expect(s.compacts()).toBe(0);
    s.open();
    await s.turnEnd("u-hold");
    await s.rest();
    await s.later(20);
    expect(s.compacts()).toBe(1);
  }, 15_000);

  test("a chat he stopped stays stopped for Drive after it", async () => {
    const s = await chat();
    await s.reg.send(s.id, "BIG HOLD", "u-stop", "owner");
    await s.until(() => (s.evs().some((e) => e.type === "lifecycle") ? true : undefined), "the turn");
    s.children[0]!.interrupt = async () => (s.open(), "ack");
    await s.reg.interrupt(s.id, { by: "owner" });
    await s.turnEnd("u-stop");
    expect(s.rec().ownerStopHeld).toBe(true);
    await s.later(20);
    await s.logged("memory condensed");
    await s.rest();
    expect(s.rec().ownerStopHeld).toBe(true);
  }, 15_000);

  test("he turned it off in Claude Code: never", async () => {
    const s = await chat();
    mkdirSync(join(home.home, ".claude"), { recursive: true });
    writeFileSync(join(home.home, ".claude", "settings.json"), JSON.stringify({ idleCompaction: false }));
    await s.say("BIG");
    await s.later(20);
    expect(s.compacts()).toBe(0);
  }, 15_000);

  test("his message at the same moment goes first, and nothing is condensed beside it", async () => {
    const s = await chat();
    await s.say("BIG");
    s.clock.t += QUIET_MS;
    const sent = s.reg.send(s.id, "now this", "u-now", "owner");
    await Promise.all([s.tick(), sent]);
    await s.turnEnd("u-now");
    await s.rest();
    expect(s.lines()).toEqual(["BIG", "now this"]);
  }, 15_000);

  test("his message during the condensing is answered right after it, as his", async () => {
    const s = await chat({ compact: "hold" });
    await s.say("BIG");
    await s.later(20);
    await s.reg.send(s.id, "and this", "u-late", "owner", [], "owner", { ownerTry: true });
    expect(s.rec().status).toBe("working");
    s.open();
    await s.turnEnd("u-late");
    expect(s.lines()).toEqual(["BIG", "/compact", "and this"]);
    expect(s.evs().filter((e) => e.type === "user").map((e) => e.type === "user" && e.text)).toEqual(["BIG", "and this"]);
    expect(s.evs().filter((e) => e.type === "turn_end")).toHaveLength(2);
  }, 15_000);

  test("a failed condensing is tried once more, later, and logged; then not before the next turn", async () => {
    const s = await chat({ compact: "fail" });
    await s.say("BIG");
    await s.later(20);
    await s.logged("condensing failed; one more try later");
    await s.rest();
    await s.later(5);
    expect(s.compacts()).toBe(1);
    await s.later(15);
    await s.logged("not tried again before its next turn");
    await s.rest();
    await s.later(20);
    await s.later(20);
    expect(s.compacts()).toBe(2);
    expect(s.evs().filter((e) => e.type === "turn_end")).toHaveLength(1);
    await s.say("BIG again");
    await s.later(20);
    expect(s.compacts()).toBe(3);
  }, 15_000);

  test("a child that dies on it leaves no \"/compact\" as an unread message of his", async () => {
    const s = await chat({ compact: "die" });
    await s.say("BIG");
    await s.later(20);
    await s.until(() => (s.rec().pid === null ? true : undefined), "the exit");
    expect(s.rec().unread).toBeUndefined();
    expect(s.rec().note ?? "").not.toContain("/compact");
  }, 15_000);
});

describe("a chat that is too long", () => {
  const send = (s: Awaited<ReturnType<typeof chat>>, text: string) => s.reg.send(s.id, text, crypto.randomUUID(), "owner", [], "owner", { ownerTry: true });

  test("his message is condensed for and sent again once, as his own words; he is asked nothing", async () => {
    const s = await chat();
    await send(s, "LONG please");
    await s.until(() => (s.rec().lastTurnOk ? true : undefined), "a good turn");
    await s.rest();
    expect(s.lines()).toEqual(["LONG please", "/compact", "LONG please"]);
    expect(s.rec().note).toBeUndefined();
    const errors = s.events.flatMap((e) => (e.type === "status" && e.manager.lastError ? [e.manager.lastError] : []));
    expect(errors.length).toBeGreaterThan(0);
    for (const e of errors) expect([e.next, /\/compact|new chat|send it again/.test(e.message)]).toEqual(["ignore", false]);
    expect(s.events.some((e) => e.type === "status" && e.manager.unread)).toBe(false); // never "Not sent"
    for (let i = 0; i < 3; i++) await s.later(20);
    expect(s.lines()).toHaveLength(3);
  }, 15_000);

  test("still too long after it: sent again once, never twice, then the chat goes on in a new one with the message", async () => {
    const s = await chat();
    await send(s, "ENDLESS please");
    await s.until(() => (s.rec().continuedIn ? true : undefined), "the new chat");
    await s.until(() => (s.lines().length >= 4 ? true : undefined), "its first turn");
    const lines = s.lines();
    expect(lines.slice(0, 3)).toEqual(["ENDLESS please", "/compact", "ENDLESS please"]);
    expect(lines.filter((l) => l === "ENDLESS please")).toHaveLength(3); // the third is in the new chat's first turn
    expect(lines[3]).toContain("You are taking over");
    expect(s.rec().note).toBeUndefined();
  }, 15_000);

  test("a message that fits nowhere moves the chat once, not on and on", async () => {
    const s = await chat();
    await send(s, "ENDLESS please");
    await s.until(() => (s.log.some((l) => l.includes("still too long in the new chat")) ? true : undefined), "the end of it");
    expect(s.reg.list()).toHaveLength(2);
  }, 15_000);

  test("he interrupts the condensing: no move, and the message shows as not sent", async () => {
    let moves = 0;
    const s = await chat({ compact: "hold", next: () => (moves++, Promise.reject(new Error("must not move"))) });
    await send(s, "LONG please");
    const { mapState } = s.children[0]!;
    await s.until(() => (mapState.quiet?.on && mapState.turn === mapState.quiet.uuid ? true : undefined), "the condensing");
    s.children[0]!.interrupt = async () => (s.open(), "ack");
    writeFileSync(`${s.file}.cut`, "");
    await s.reg.interrupt(s.id, { by: "owner" });
    await s.logged("kept and goes with the next one");
    expect(moves).toBe(0);
    expect(s.rec().unread).toMatchObject({ his: 1 });
  }, 15_000);

  test("a condensing that fails moves the chat; when that fails too the message is kept, tried later, and never lost", async () => {
    let moves = 0;
    const s = await chat({ compact: "fail,fail,ok", next: () => (moves++, Promise.reject(new Error("no room"))) });
    await send(s, "LONG please");
    await s.until(() => (moves === 1 ? true : undefined), "the first move");
    await s.until(() => (s.rec().lastError?.message.includes("is kept") ? true : undefined), "the kept message");
    expect([s.rec().lastError?.next, s.rec().note?.includes("LONG please"), s.rec().unread]).toEqual(["ignore", true, undefined]);
    await s.later(5);
    expect(s.compacts()).toBe(1);
    await s.later(15);
    await s.until(() => (moves === 2 ? true : undefined), "the second move");
    await s.rest();
    await s.later(20);
    await s.until(() => (s.rec().lastTurnOk ? true : undefined), "a good turn");
    expect(s.lines()).toEqual(["LONG please", "/compact", "/compact", "/compact", "LONG please"]);
  }, 15_000);

  test("after three failed rounds he is told that it was not sent, and it goes with his next message", async () => {
    let moves = 0;
    const s = await chat({ compact: "fail", next: () => (moves++, Promise.reject(new Error("no room"))) });
    await send(s, "LONG please");
    for (let i = 1; i <= 3; i++) {
      await s.until(() => (moves === i ? true : undefined), `move ${i}`);
      await s.rest();
      await Bun.sleep(20);
      await s.later(20);
    }
    expect(moves).toBe(3);
    expect(s.rec()).toMatchObject({ unread: { his: 1, said: "LONG please" }, lastError: { next: "owner" } });
  }, 15_000);

  test("a new message of his meanwhile takes the refused one along: each reaches the manager once more, not twice", async () => {
    const s = await chat({ compact: "hold" });
    await send(s, "LONG please");
    await s.until(() => (s.compacts() ? true : undefined), "the condensing");
    await send(s, "and more");
    s.open();
    await s.until(() => (s.rec().lastTurnOk ? true : undefined), "a good turn");
    await s.logged("went along with another turn");
    await s.rest();
    expect(s.lines().filter((l) => l === "LONG please")).toHaveLength(2);
    expect(s.lines().filter((l) => l === "and more")).toHaveLength(1);
    expect(s.compacts()).toBe(1);
  }, 15_000);

  test("a turn that already worked is never sent again: the manager is told to check and go on", async () => {
    const s = await chat();
    await send(s, "WORKED on it");
    await s.until(() => (s.rec().lastTurnOk ? true : undefined), "a good turn");
    expect(s.lines()).toEqual(["WORKED on it", "/compact", GO_ON]);
    expect(isForManager({ role: "user", text: GO_ON })).toBe(true);
  }, 15_000);

  test("at the spending limit nothing is sent; it goes on once the limit lifts", async () => {
    let paused = true;
    const s = await chat({ paused: () => paused });
    await send(s, "LONG please");
    await s.until(() => (s.rec().note ? true : undefined), "the kept message");
    await s.later(1);
    expect(s.lines()).toEqual(["LONG please"]);
    paused = false;
    await s.later(1);
    await s.until(() => (s.rec().lastTurnOk ? true : undefined), "a good turn");
    expect(s.lines()).toEqual(["LONG please", "/compact", "LONG please"]);
  }, 15_000);

  test("he stops it in the middle: nothing is sent, nothing moves, and the message shows as not sent", async () => {
    let moves = 0;
    const s = await chat({ compact: "hold", next: () => (moves++, Promise.reject(new Error("must not move"))) });
    await send(s, "LONG please");
    await s.until(() => (s.compacts() ? true : undefined), "the condensing");
    await s.reg.stop(s.id);
    await s.logged("kept and goes with the next one");
    await s.later(20);
    expect([moves, s.lines()]).toEqual([0, ["LONG please", "/compact"]]);
    expect(s.rec()).toMatchObject({ pid: null, unread: { his: 1, said: "LONG please" } });
    expect(s.rec().note).toContain("LONG please");
  }, 15_000);

  test("a host that died in the middle: the next one goes on with the kept message", async () => {
    const s = await chat({ paused: () => true });
    await send(s, "LONG please");
    await s.until(() => (s.rec().note ? true : undefined), "the kept message");
    const next = new Condenser({ reg: s.reg, paused: () => false, log: () => undefined, env: {}, now: () => s.clock.t });
    await next.tick();
    await s.until(() => (s.rec().lastTurnOk ? true : undefined), "a good turn");
    expect(s.lines()).toEqual(["LONG please", "/compact", "LONG please"]);
  }, 15_000);
});

describe("the check after a condensing", () => {
  const request = (s: Awaited<ReturnType<typeof chat>>, title: string) => {
    const { id } = upsertTask(s.db, { project: "p", cwd: "/p", managerId: s.id, scope: "p", title, body: "", source: "manager", status: "todo" }, "m", 1).task;
    s.db.run("UPDATE tasks SET kind = 'request' WHERE id = ?", [id]);
    return id;
  };
  const question = (s: Awaited<ReturnType<typeof chat>>, text: string) => addQuestion(s.db, { managerId: s.id, project: "p", taskId: null, text, recommend: null, options: [], askedAt: 1, source: "tool" }).id;
  const carry = (s: Awaited<ReturnType<typeof chat>>, text: string, ageMs = 0) => {
    const path = carryPath(s.rec().projectKey, s.id);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
    const at = new Date(Date.now() - ageMs);
    utimesSync(path, at, at);
  };

  test("the chat page hears that it runs, and how many open things came along, also when it opens later", async () => {
    const s = await chat({ compact: "fail,ok" });
    request(s, "Build the export");
    question(s, "Blue or green?");
    await s.say("BIG");
    const rows = () => s.evs().flatMap((e) => (e.type === "system" ? [[e.kind, e.carried]] : []));
    await s.later(20);
    await s.rest();
    expect(rows().map((r) => r[0])).toEqual(["compacting", "compact-failed", "compact-failed"]); // Claude Code's own line and the host's
    await s.later(20);
    await s.rest();
    expect(rows().slice(3)).toEqual([["compacting", undefined], ["compact", undefined], ["compact", 2], ["compact", undefined]]);
    expect(applySnapshot(s.children[0]!.ring.snapshot()).messages.at(-1)).toMatchObject({ system: "compact", text: "Context compacted · 2", summary: expect.stringContaining("Summary: x") });
  }, 15_000);

  test("a dropped request and question go along with the next turn, once, and the page shows only his words", async () => {
    const s = await chat();
    const [kept, lost, asked] = [request(s, "Build the export"), request(s, "Fix the login\npage"), question(s, "Blue or green?")];
    await s.say("BIG");
    carry(s, `- T-${kept} [todo] Build the export, not T-${lost}\n`);
    await s.later(20);
    await s.logged("memory condensed");
    await s.rest();
    await s.say("go on");
    await s.say("and on");
    const note = `${LEFT_OUT_HEAD} T-${lost} Fix the login page; Q-${asked} Blue or green?`;
    expect(s.lines()).toEqual(["BIG", "/compact", note, "go on", "and on"]);
    expect(isForManager({ role: "user", text: note })).toBe(true);
    const sent = s.evs().filter((e) => e.type === "user")[1]!;
    expect(sent.type === "user" && sent.text.slice(sent.parts?.at)).toBe("go on");
  }, 15_000);

  test("a carry-over that holds everything adds nothing; one from an earlier condensing counts for nothing", async () => {
    const s = await chat();
    const id = request(s, "Build the export");
    const q = question(s, "Blue or green?");
    await s.say("BIG");
    const whole: Carry = { v: 1, session: s.id, at: "", requests: [{ id, title: "Build the export", status: "todo" }], unfiled: [], questions: [{ id: q, text: "Blue or green?" }], helpers: [], orders: [{ at: 1, text: "T-99 [x]" }], decisions: [], files: [], commands: [], tasks: [] };
    carry(s, renderCarry(whole, 1e9, null, null)); // as the hook writes it
    await s.later(20);
    await s.rest();
    await s.say("BIG again");
    carry(s, `- T-${id} [todo] Build the export\n`, 60 * MIN);
    await s.later(20);
    await s.rest();
    await s.say("last");
    expect(s.lines()).toEqual(["BIG", "/compact", "BIG again", "/compact", `${LEFT_OUT_HEAD} T-${id} Build the export; Q-${q} Blue or green?`, "last"]);
  }, 15_000);
});

describe("the host's own turn in the event mapping", () => {
  const start = (uuid: string) => ({ type: "command_lifecycle", command_uuid: uuid, state: "started" });
  const said = { type: "assistant", message: { id: "m", content: [{ type: "text", text: "x" }] } };
  const end = (uuid?: string) => ({ type: "result", subtype: "success", is_error: false, ...(uuid ? { user_message_uuid: uuid } : {}) });

  test("a turn still queued ahead of it passes; its own words and end don't", () => {
    const st = { ...newMapState(), quiet: { uuid: "q", on: true } };
    mapLine(start("his"), st);
    expect(mapLine(said, st)).toMatchObject({ type: "message" });
    expect(mapLine(end("his"), st)).not.toHaveProperty("quiet");
    expect(st.quiet.on).toBe(true);
    mapLine(start("q"), st);
    expect(mapLine(said, st)).toBeNull();
    expect(mapLine(end(), st)).toMatchObject({ type: "turn_end", quiet: true }); // an older Claude Code names no message
    expect(st.quiet).toEqual({ uuid: "q", on: false });
    mapLine(start("next"), st);
    expect(mapLine(end("next"), st)).not.toHaveProperty("quiet");
  });

  test("the size is the last call's, never the sum of a turn, and a compaction's own", () => {
    const st = newMapState();
    mapLine({ type: "assistant", message: { id: "m", content: [], usage: { input_tokens: 5, cache_read_input_tokens: 100_000 } } }, st);
    mapLine({ ...end("a"), usage: { input_tokens: 900_000 } }, st);
    expect(st.tokens).toBe(100_005);
    mapLine({ type: "system", subtype: "compact_boundary", compact_metadata: { post_tokens: 1378 } }, st);
    mapLine({ ...end("b"), usage: { input_tokens: 0, iterations: [] } }, st);
    expect(st.tokens).toBe(1378);
    mapLine({ type: "conversation_reset" }, st);
    expect(st.tokens).toBeUndefined();
  });
});
