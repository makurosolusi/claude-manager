import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { COMPACT_FAILED, mapLine, newMapState } from "../src/host/chat.events.ts";
import { noOrderLine } from "../src/commands/hook.context.ts";
import { MESSAGE_TURN_LINE } from "../src/host/drive.rules.ts";
import { GO_ON, QUIET_MS } from "../src/host/host.condense.ts";
import { KEPT_MARK } from "../src/host/host.condense.turns.ts";
import { HOST_SESSION_ENV } from "../src/host/host.owned.ts";
import { noOrderStands } from "../src/policy/message.lock.ts";
import { CACHE_WARM_MS, Condenser, LEFT_OUT_HEAD } from "../src/host/host.condenser.ts";
import { carryPath, renderCarry, type Carry } from "../src/policy/carry.ts";
import { wasDelivered } from "../src/policy/policy.orders.delivered.ts";
import { addQuestion, answerQuestion } from "../src/tasks/questions.store.ts";
import { upsertTask } from "../src/tasks/tasks.store.ts";
import { tokenEntry } from "./connection.port.fixture.ts";
import { isForManager } from "../src/web/lib/chat.system.ts";
import { applySnapshot } from "../src/web/lib/managers.model.ts";
import { chat as chatIn, dbs, ENDLESS_BIG, ENDLESS_WINDOW, type Opts } from "./host.condense.fixture.ts";
import { MIN, regs } from "./manager.registry.fixture.ts";
import { useTempHome } from "./test.home.ts";

// A chat's memory is kept in shape by itself (host.condense.ts), against a stand-in claude that does what each message says.

afterEach(async () => {
  await Promise.all(regs.splice(0).map((r) => r.stopAll()));
  for (const db of dbs.splice(0)) db.close();
});
const home = useTempHome();
const chat = (o: Omit<Opts, "home"> = {}) => chatIn({ home: home.home, ...o });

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

  /** Quiet minutes pass until the host gives the message up. */
  const toTheEnd = async (s: Awaited<ReturnType<typeof chat>>) => {
    for (let i = 0; i < 4 && !s.log.some((l) => l.includes("goes with the next one")); i++) {
      await s.rest();
      await Bun.sleep(30);
      await s.later(20);
    }
    await s.logged("kept and goes with the next one");
    await s.rest();
  };

  test("still too long after it: sent again once, then it waits; no new chat", async () => {
    const s = await chat({ window: ENDLESS_WINDOW });
    await send(s, ENDLESS_BIG);
    await s.logged("condensing did not help");
    await s.rest();
    expect(s.lines()).toEqual([ENDLESS_BIG, "/compact", ENDLESS_BIG]);
    expect([s.reg.list().length, s.reg.keepsRefused(s.id), s.rec().lastError?.next]).toEqual([1, true, "ignore"]);
  }, 15_000);

  // The real case: 122k of a 200k window, the quota moves the chat to another connection, which says "too long" at once; /compact fails too.
  test("a false \"too long\" after a quota switch, and /compact fails: no new chat, the message is kept and arrives once a connection works", async () => {
    const s = await chat({ compact: "fail", window: 200_000, conns: [tokenEntry("a", "tok-aa"), tokenEntry("b", "tok-bb", { baseUrl: "http://other.invalid" })] });
    await s.say("HEAVY");
    writeFileSync(`${s.file}.limit-tok-aa`, "");
    s.quota("tok-bb");
    await send(s, "LIMIT QUOTA please");
    await s.until(() => (s.fire(), s.rec().continuedIn || s.log.some((l) => l.includes("refused as too long, condensing failed")) ? true : undefined), "what follows the failed condensing");
    expect([s.reg.list().length, s.rec().continuedIn, s.compacts()]).toEqual([1, undefined, 1]);
    const before = s.lines().filter((l) => l === "LIMIT QUOTA please").length;
    rmSync(`${s.file}.limit-tok-aa`);
    s.quota("tok-bb", false);
    await s.until(() => (s.fire(), s.rec().lastTurnOk && !s.reg.keepsRefused(s.id) && s.reg.quietChild(s.id) ? true : undefined), "a good turn");
    expect([s.reg.list().length, s.lines().filter((l) => l === "LIMIT QUOTA please").length]).toEqual([1, before + 1]);
  }, 20_000);

  test("after the last try only his click starts a new chat, and the kept message goes along", async () => {
    const s = await chat({ compact: "fail" });
    await send(s, "MOVED please");
    await toTheEnd(s);
    expect([s.reg.list().length, s.rec().lastError?.next, s.reg.keepsRefused(s.id)]).toEqual([1, "owner", true]);
    const before = s.lines().length;
    const next = await s.goOn(s.id);
    await s.until(() => (s.reg.list().find((m) => m.id === next.id)!.lastTurnOk && s.reg.quietChild(next.id) && !s.reg.keepsRefused(next.id) ? true : undefined), "his message there");
    const there = s.lines().slice(before);
    expect([there.length, there[0]!.includes("You are taking over"), there[1]]).toEqual([2, true, "MOVED please"]);
    expect([s.reg.keepsRefused(s.id), s.rec().note, s.reg.list().length]).toEqual([false, undefined, 2]);
  }, 20_000);

  test("he interrupts the condensing: no new chat, and the message shows as not sent", async () => {
    const s = await chat({ compact: "hold" });
    await send(s, "LONG please");
    const { mapState } = s.children[0]!;
    await s.until(() => (mapState.quiet?.on && mapState.turn === mapState.quiet.uuid ? true : undefined), "the condensing");
    s.children[0]!.interrupt = async () => (s.open(), "ack");
    writeFileSync(`${s.file}.cut`, "");
    await s.reg.interrupt(s.id, { by: "owner" });
    await s.logged("kept and goes with the next one");
    expect(s.reg.list()).toHaveLength(1);
    expect(s.rec().unread).toMatchObject({ his: 1 });
  }, 15_000);

  test("a condensing that fails: the message is kept, sent again in a quiet moment, condensed for once more, and never lost", async () => {
    const s = await chat({ compact: "fail,ok" });
    await send(s, "LONG please");
    await s.until(() => (s.rec().lastError?.message.includes("is kept") ? true : undefined), "the kept message");
    expect([s.rec().lastError?.next, s.reg.keepsRefused(s.id), s.rec().unread]).toEqual(["ignore", true, undefined]);
    await s.later(5);
    expect(s.lines()).toEqual(["LONG please", "/compact"]);
    for (let i = 0; i < 3 && s.compacts() < 2; i++) {
      await s.rest();
      await Bun.sleep(30);
      await s.later(20);
    }
    await s.until(() => (s.rec().lastTurnOk ? true : undefined), "a good turn");
    expect(s.lines()).toEqual(["LONG please", "/compact", "LONG please", "LONG please", "/compact", "LONG please"]);
    expect(s.reg.list()).toHaveLength(1);
  }, 15_000);

  test("after three failed rounds he is told that it was not sent, and it goes with his next message", async () => {
    const s = await chat({ compact: "fail" });
    await send(s, "LONG please");
    await toTheEnd(s);
    expect([s.compacts(), s.reg.list().length]).toEqual([2, 1]);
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
    await s.until(() => (s.reg.keepsRefused(s.id) ? true : undefined), "the kept message");
    await s.later(1);
    expect(s.lines()).toEqual(["LONG please"]);
    paused = false;
    await s.later(1);
    await s.until(() => (s.rec().lastTurnOk ? true : undefined), "a good turn");
    expect(s.lines()).toEqual(["LONG please", "/compact", "LONG please"]);
  }, 15_000);

  test("a kept turn written ahead of his message does not count as his words", async () => {
    for (const his of ["do it now", KEPT_MARK]) {
      const s = await chat({ paused: () => true });
      await send(s, "WORKED on it");
      await s.until(() => (s.reg.keepsRefused(s.id) ? true : undefined), "the kept turn");
      await s.rest();
      expect(await s.reg.messageTurn(s.id, { text: "from another device", thread: "t", msgs: [] })).toBe("answered");
      const uuid = crypto.randomUUID();
      await s.reg.send(s.id, his, uuid, "owner", [], "owner", { ownerTry: true });
      // What the prompt hook would see, asked before the child's events come in (the read of his words ends the sign too).
      const line = (prompt: string) => noOrderLine({ prompt }, { [HOST_SESSION_ENV]: s.id });
      expect([line(GO_ON), noOrderStands(s.id)]).toEqual([MESSAGE_TURN_LINE, true]);
      if (his !== KEPT_MARK) expect([line(his), noOrderStands(s.id)]).toEqual(["", false]);
      await s.turnEnd(uuid);
      await s.rest();
      expect(s.lines()).toContain(GO_ON);
    }
  }, 15_000);

  test("he stops it in the middle: nothing is sent, nothing moves, and the message shows as not sent", async () => {
    const s = await chat({ compact: "hold" });
    await send(s, "LONG please");
    await s.until(() => (s.compacts() ? true : undefined), "the condensing");
    await s.reg.stop(s.id);
    await s.logged("kept and goes with the next one");
    await s.later(20);
    expect([s.reg.list().length, s.lines()]).toEqual([1, ["LONG please", "/compact"]]);
    expect(s.rec()).toMatchObject({ pid: null, unread: { his: 1, said: "LONG please" } });
    expect(s.reg.keepsRefused(s.id)).toBe(true);
  }, 15_000);

  test("a host that died in the middle: the next one goes on with the kept message", async () => {
    const s = await chat({ paused: () => true });
    await send(s, "LONG please");
    await s.until(() => (s.reg.keepsRefused(s.id) ? true : undefined), "the kept message");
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
    // Each line carries a time, the same in the replay and in the push; the shared constant stays bare.
    const failures = (events: readonly object[]) => events.filter((e) => "kind" in e && e.kind === "compact-failed");
    const stamped = { ...COMPACT_FAILED, at: expect.any(Number) };
    expect(failures(s.evs())).toEqual([stamped, stamped]);
    expect(failures(s.children[0]!.ring.snapshot())).toEqual(failures(s.evs()));
    expect(COMPACT_FAILED).not.toHaveProperty("at");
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

  test("ordinary tasks are checked too: a number in the list of every item counts, one he quoted does not", async () => {
    const s = await chat();
    const asked = [1, 2, 3, 4, 5].map((i) => request(s, `Request ${i}`));
    const [quoted, ordinary] = ["Quoted only", "Never named"].map((title) => upsertTask(s.db, { project: "p", cwd: "/p", managerId: s.id, scope: "p", title, body: "", source: "manager", status: "todo", extId: title }, "m", 1).task.id);
    await s.say("BIG");
    const whole: Carry = { v: 1, session: s.id, at: "", work: { rows: asked.map((id) => ({ id, turn: "manager" as const })) }, requests: [], unfiled: [], questions: [], helpers: [], orders: [{ at: 1, text: `look:\n## Open work: every item\nT-${quoted}\n- T-${quoted} [todo] x` }], decisions: [], files: [], commands: [], tasks: [] };
    carry(s, renderCarry(whole, 1e9, null, null));
    await s.later(20);
    await s.rest();
    await s.say("go on");
    expect(s.lines()).toEqual(["BIG", "/compact", `${LEFT_OUT_HEAD} T-${quoted} Quoted only; T-${ordinary} Never named`, "go on"]);
  }, 15_000);

  test("a carry-over that holds everything adds nothing; one from an earlier condensing counts for nothing", async () => {
    const s = await chat();
    const id = request(s, "Build the export");
    const q = question(s, "Blue or green?");
    await s.say("BIG");
    const whole: Carry = { v: 1, session: s.id, at: "", work: { rows: [{ id }] }, requests: [{ id, title: "Build the export", status: "todo" }], unfiled: [], questions: [{ id: q, text: "Blue or green?" }], helpers: [], orders: [{ at: 1, text: "T-99 [x]" }], decisions: [], files: [], commands: [], tasks: [] };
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
    const st = { ...newMapState(), quiet: { uuid: "q", on: true, since: 1 } };
    mapLine(start("his"), st);
    expect(mapLine(said, st)).toMatchObject({ type: "message" });
    expect(mapLine(end("his"), st)).not.toHaveProperty("quiet");
    expect(st.quiet.on).toBe(true);
    mapLine(start("q"), st);
    expect(mapLine(said, st)).toBeNull();
    expect(mapLine(end(), st)).toMatchObject({ type: "turn_end", quiet: true }); // an older Claude Code names no message
    expect(st.quiet).toEqual({ uuid: "q", on: false, since: 1 });
    expect(mapLine(said, st)).toMatchObject({ type: "message" }); // a turn Claude Code starts by itself names no message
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
