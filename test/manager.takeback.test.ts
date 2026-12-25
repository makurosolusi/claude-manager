// E13: the owner takes back a message the manager has not read. Claude Code's own answer decides; nothing is lost, sent twice, or told as
// taken back when it was read. The registry runs for real against a stand-in Claude that queues messages as the real one does.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { markMessage } from "../src/control/message.mark.ts";
import type { HostState } from "../src/host/host.types.ts";
import { ownerSpoke } from "../src/host/owner.words.ts";
import { markNoOrder, noOrderStands } from "../src/policy/message.lock.ts";
import { listOrders } from "../src/policy/policy.orders.ts";
import { recordHostOrder } from "../src/host/host.orders.ts";
import { routeIdAction } from "../src/server/managers.id.api.ts";
import { capture, fileRows, listInbox, uncapture } from "../src/tasks/tasks.inbox.ts";
import { addQuestion, answerQuestion, getQuestion, reopenAnsweredBy } from "../src/tasks/questions.store.ts";
import { openTasksDb } from "../src/tasks/tasks.db.ts";
import { one, projectIn, regs, setup } from "./manager.registry.fixture.ts";
import { useTempHome } from "./test.home.ts";

afterEach(async () => { await Promise.all(regs.splice(0).map((r) => r.stopAll())); });
const home = useTempHome();
const HIS = { ownerTry: true };
const u = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`; // test-only

/** A manager with one turn of his open ("HOLD") until `release()`. */
async function busy(env: Record<string, string> = {}) {
  const s = setup({ bin: join(import.meta.dir, "fixtures", "fake-claude-queue.ts"), timeouts: { cancelMessageAckMs: 200 } });
  const [log, release] = [join(home.home, `${crypto.randomUUID()}.log`), join(home.home, `${crypto.randomUUID()}.go`)];
  writeFileSync(log, "");
  Object.assign(s.env, { FAKE_LOG: log, FAKE_RELEASE: release, CLAUDE_MANAGER_TEST_PID: String(process.pid), ...env });
  const m = await s.reg.start({ cwd: projectIn(home.home) });
  await s.reg.send(m.id, "HOLD the work", u(1), "owner", [], "owner", HIS);
  const read = () => readFileSync(log, "utf8").split("\n").filter((l) => l.startsWith("user ")).map((l) => l.slice(5));
  await s.until(() => (read().length ? true : undefined), "the first turn");
  const his = (n: number, text: string) => s.reg.send(m.id, text, u(n), "owner", [], "owner", HIS);
  return { ...s, id: m.id, read, his, release: () => writeFileSync(release, "") };
}

describe("his waiting messages are on the record every page reads", () => {
  const listed = (s: Awaited<ReturnType<typeof busy>>) => one(s.reg, s.id).waiting;

  test("in the order sent, his words only, never an app's or agent's turn, until read or taken back", async () => {
    const s = await busy();
    await s.his(2, "first");
    await s.reg.send(s.id, "[claude-manager] a note", u(3), "app");
    await s.reg.send(s.id, markMessage("from a manager", { agent: true, managerId: s.id } as never), u(4), "owner", [], "owner", {});
    s.reg.recordExit(s.id, { exit: null, note: "[claude-manager] read this first" });
    await s.his(5, "second, with a note ahead");
    await s.his(6, "wrong words");
    expect(await s.reg.takeBack(s.id, u(6))).toBe(true);
    expect(listed(s)).toEqual([{ uuid: u(2), text: "first" }, { uuid: u(5), text: "second, with a note ahead" }]);
    s.release();
    await s.turnEnd(u(5));
    expect(listed(s)).toBeUndefined();
  });

  test("a host restart keeps it listed until the note that carries it goes out, and listing it sends nothing", async () => {
    let saved: HostState | null = null;
    const save = (state: HostState) => void (saved = structuredClone(state));
    const log = join(home.home, `${crypto.randomUUID()}.log`);
    writeFileSync(log, "");
    const bin = join(import.meta.dir, "fixtures", "fake-claude-queue.ts");
    const env = { FAKE_LOG: log, CLAUDE_MANAGER_TEST_PID: String(process.pid) };
    const read = () => readFileSync(log, "utf8").split("\n").filter((l) => l.startsWith("user "));
    const a = setup({ bin, save });
    Object.assign(a.env, env);
    const m = await a.reg.start({ cwd: projectIn(home.home) });
    await a.reg.send(m.id, "HOLD the work", u(1), "owner", [], "owner", HIS);
    await a.until(() => (read().length ? true : undefined), "the first turn");
    await a.reg.send(m.id, "after the restart", u(2), "owner", [], "owner", HIS);
    await a.reg.stopAll();
    const b = setup({ bin, save, state: structuredClone(saved!) });
    Object.assign(b.env, env);
    expect(one(b.reg, m.id).waiting).toEqual([{ uuid: u(2), text: "after the restart" }]);
    expect(read()).toHaveLength(1);
    await b.reg.send(m.id, "go on", u(3), "owner", [], "owner", HIS);
    await b.turnEnd();
    expect(one(b.reg, m.id).waiting).toBeUndefined();
  });
});

describe("taking back a waiting message", () => {
  test("the no-order sign returns once every message that ended it is taken back", async () => {
    const s = await busy();
    markNoOrder(s.id);
    await s.his(2, "first");
    await s.his(3, "second");
    expect(noOrderStands(s.id)).toBe(false);
    expect(await s.reg.takeBack(s.id, u(2))).toBe(true);
    expect(noOrderStands(s.id)).toBe(false); // the second still carries his words
    expect(await s.reg.takeBack(s.id, u(3))).toBe(true);
    expect(noOrderStands(s.id)).toBe(true);
  });

  test("Claude Code dropped it: it never runs, the rest does, and the chat ends idle", async () => {
    const s = await busy();
    await s.his(2, "wrong words");
    await s.his(3, "the right words");
    expect(await s.reg.takeBack(s.id, u(2))).toBe(true);
    expect(await s.reg.takeBack(s.id, u(2))).toBe(true); // an answer that got lost: asking again says the same
    expect(s.evs()).toContainEqual(expect.objectContaining({ type: "lifecycle", commandUuid: u(2), state: "cancelled" }));
    s.release();
    await s.turnEnd(u(3));
    expect(s.read()).toEqual(["HOLD the work", "the right words"]);
    expect(one(s.reg, s.id).status).toBe("waiting");
    await s.his(2, "wrong words"); // the page asking about its first send again is no new message
    await Bun.sleep(80);
    expect(s.read()).toHaveLength(2);
  });

  test("the only waiting one: the chat is idle after the running turn, not working forever", async () => {
    const s = await busy();
    await s.his(2, "wrong words");
    expect(await s.reg.takeBack(s.id, u(2))).toBe(true);
    s.release();
    await s.turnEnd(u(1));
    expect(one(s.reg, s.id).status).toBe("waiting");
  });

  test("read already, or never his: it stays and is not told as taken back", async () => {
    const s = await busy();
    expect(await s.reg.takeBack(s.id, u(1))).toBe(false); // its turn runs
    expect(await s.reg.takeBack(s.id, u(9))).toBe(false); // unknown
    await s.his(2, "next");
    s.release();
    await s.turnEnd(u(2));
    expect(await s.reg.takeBack(s.id, u(2))).toBe(false);
    expect(s.read()).toEqual(["HOLD the work", "next"]);
  });

  test("Claude Code refuses or says nothing: it stays and runs once", async () => {
    for (const how of ["error", "silent"]) {
      const s = await busy({ FAKE_CANCEL: how });
      await s.his(2, "still here");
      expect(await s.reg.takeBack(s.id, u(2))).toBe(false);
      s.release();
      await s.turnEnd(u(2));
      expect(s.read()).toEqual(["HOLD the work", "still here"]);
    }
  });

  test("the yes comes too late: he was told it stays, so it is sent again, once", async () => {
    const s = await busy({ FAKE_CANCEL: "late" });
    await s.his(2, "still here");
    expect(await s.reg.takeBack(s.id, u(2))).toBe(false);
    await Bun.sleep(400);
    s.release();
    await s.until(() => (s.read().length === 2 ? true : undefined), "the message again");
    await Bun.sleep(100);
    expect(s.read()).toEqual(["HOLD the work", "still here"]);
  });

  test("a turn of the app, an agent's message and one that carries a note are never taken back", async () => {
    const s = await busy();
    await s.reg.send(s.id, "[claude-manager] a note", u(2), "app");
    await s.reg.send(s.id, markMessage("from a manager", { agent: true, managerId: s.id } as never), u(3), "owner", [], "owner", {});
    s.reg.recordExit(s.id, { exit: null, note: "[claude-manager] read this first" });
    await s.his(4, "with a note ahead");
    for (const n of [2, 3, 4]) expect(await s.reg.takeBack(s.id, u(n))).toBe(false);
  });

  test("a message to an idle manager is its turn, not one that waits", async () => {
    const s = await busy();
    s.release();
    await s.turnEnd(u(1));
    await s.his(2, "HOLD now");
    expect(await s.reg.takeBack(s.id, u(2))).toBe(false);
  });

  test("an order and the words in it go with it", async () => {
    const s = await busy();
    await s.reg.takeBack(s.id, u(1));
    await s.his(2, "push ke origin");
    recordHostOrder(s.id, "push ke origin", "loopback", () => undefined);
    expect(listOrders()).toHaveLength(1);
    const words = () => readFileSync(join(process.env.CLAUDE_MANAGER_HOME ?? join(home.home, ".claude-manager"), "host", "owner-words", `${s.id}.json`), "utf8");
    expect(words()).toContain("push ke origin");
    expect(await s.reg.takeBack(s.id, u(2))).toBe(true);
    expect(listOrders()).toEqual([]);
    expect(words()).not.toContain("push ke origin");
    expect(words()).toContain("HOLD the work");
    expect(ownerSpoke(s.id)).toBe(true);
  });
});

test("the route is the owner's: an agent or another caller without his right gets 403 and nothing is asked", async () => {
  const res = await routeIdAction(`/api/managers/${u(5)}/take-back`, { uuid: u(2) }, "manager:x", false);
  expect(res.status).toBe(403);
});

test("its inbox row goes only while nobody filed it, and the question it answered opens again", () => {
  mkdirSync(join(home.home, "db"), { recursive: true });
  const db = openTasksDb(join(home.home, "db", "tasks.db"));
  const row = (n: number) => capture(db, { managerId: "m1", project: "p", cwd: "/p", uuid: u(n), text: `please build thing number ${n} today`, channel: "web" }, 1000 + n);
  row(1);
  row(2);
  fileRows({ db, now: () => 5000 }, { ids: [1], action: "task", title: "Build the first thing", by: "manager:m1" });
  expect(uncapture(db, "m1", u(1))).toBe(false);
  expect(uncapture(db, "other", u(2))).toBe(false);
  expect(uncapture(db, "m1", u(2))).toBe(true);
  expect(listInbox(db, { managerId: "m1" })).toEqual([]);
  expect(listInbox(db, { managerId: "m1", state: "filed" })).toHaveLength(1);
  const q = addQuestion(db, { managerId: "m1", project: "p", taskId: null, text: "Blue?", recommend: "yes", options: [], source: "tool", askedAt: 1 });
  answerQuestion(db, q.id, "yes", "owner:web", 2, u(3));
  expect(reopenAnsweredBy(db, "m1", u(3))).toHaveLength(1);
  expect(getQuestion(db, q.id)).toMatchObject({ state: "open", answer: null });
  db.close();
});
