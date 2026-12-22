import { afterEach, describe, expect, test } from "bun:test";
import type { HostEvent, ManagerRecord } from "../src/host/host.types.ts";
import { Projects } from "../src/host/shadow.project.ts";
import { ChangeTracker } from "../src/host/shadow.track.ts";
import { Shadow, type Runner, bunRunner } from "../src/host/shadow.git.ts";
import type { ChangeEntry } from "../src/host/shadow.types.ts";
import { makeProject, put } from "./shadow.helpers.ts";
import { useTempHome } from "./test.home.ts";
import { join } from "node:path";
import { MANAGERS_DEFAULTS } from "../src/config/config.managers.ts";
import { Approvals } from "../src/host/approvals.ts";
import { ChatProcess } from "../src/host/chat.process.ts";
import { ManagerRegistry } from "../src/host/manager.registry.ts";

const rec = (cwd: string, id = "m1") => ({ id, cwd, mode: "chat" }) as ManagerRecord;
const ev = (managerId: string, e: unknown): HostEvent => ({ type: "ev", managerId, ev: e });
const until = async (f: () => boolean) => { for (let i = 0; i < 300 && !f(); i++) await Bun.sleep(10); };

describe("change tracker", () => {
  const home = useTempHome();
  const trackers: ChangeTracker[] = [];
  // A test may end while a snapshot still runs git; the leak guard would then fail the next test.
  afterEach(async () => {
    await Promise.all(trackers.splice(0).map((t) => t.settled()));
  });
  function make(o: { run?: Runner; waitMs?: number } = {}) {
    const emitted: { managerId: string; entry: ChangeEntry }[] = [];
    const projects = new Projects({ home: join(home.home, "store"), ...(o.run ? { run: o.run } : {}) });
    const tracker = new ChangeTracker({ projects, log: () => undefined, waitMs: o.waitMs, emit: (managerId, entry) => void emitted.push({ managerId, entry }) });
    trackers.push(tracker);
    return { tracker, emitted, projects };
  }

  test("settled waits for a snapshot, but a git that never answers does not block it past the deadline", async () => {
    const root = makeProject(home.home, "p", { "a.txt": "1\n" });
    const hung = make({ run: () => new Promise(() => {}), waitMs: 20 });
    trackers.pop(); // never answers and starts no git, so afterEach has nothing to wait for
    await hung.tracker.beforeTurn(rec(root), "u1"); // gives up on the snapshot after 20 ms; it keeps running
    const t = performance.now();
    await hung.tracker.settled(100);
    expect(performance.now() - t).toBeLessThan(1000);

    const ok = make();
    await ok.tracker.beforeTurn(rec(root), "u1");
    ok.tracker.onEvent(ev("m1", { type: "turn_end" }));
    await ok.tracker.settled();
    expect(ok.emitted.map((e) => e.entry.id)).toEqual(["u1"]); // closed by the time settled returns
  });

  test("a turn: snapshot before, entry closes on turn_end and is emitted", async () => {
    const root = makeProject(home.home, "p", { "a.txt": "1\n" });
    const { tracker, emitted, projects } = make();
    await tracker.beforeTurn(rec(root), "u1");
    put(root, "a.txt", "2\n");
    tracker.onEvent(ev("m1", { type: "turn_end" }));
    await until(() => emitted.length === 1);
    expect(emitted[0]).toMatchObject({ managerId: "m1", entry: { id: "u1", kind: "turn", turnId: "u1", managerId: "m1", state: "done", added: 1, removed: 1 } });
    expect(emitted[0]!.entry.files).toEqual([{ path: "a.txt", status: "modified", added: 1, removed: 1, binary: false }]);
    const rows = (await projects.get(root))!.rows();
    expect(rows.map((r) => `${r.id}:${r.state}`)).toEqual(["u1:done"]);
  });

  test("a turn that never ended is closed by the next message", async () => {
    const root = makeProject(home.home, "p", { "a.txt": "1\n" });
    const { tracker, emitted } = make();
    await tracker.beforeTurn(rec(root), "u1");
    put(root, "a.txt", "2\n");
    await tracker.beforeTurn(rec(root), "u2");
    expect(emitted.map((e) => e.entry.id)).toEqual(["u1"]);
  });

  test("a turn whose child exits without a turn_end is closed by the exit status", async () => {
    const root = makeProject(home.home, "p", { "a.txt": "1\n" });
    const { tracker, emitted, projects } = make();
    await tracker.beforeTurn(rec(root), "u1");
    put(root, "a.txt", "2\n");
    tracker.onEvent({ type: "status", managerId: "m1", status: "exited", manager: rec(root) });
    await until(() => emitted.length === 1);
    expect(emitted[0]!.entry).toMatchObject({ id: "u1", state: "done", added: 1, removed: 1 });
    expect((await projects.get(root))!.rows().map((r) => r.state)).toEqual(["done"]);
  });

  test("a worker entry opens on task started and closes on its notification; an empty one is not emitted", async () => {
    const root = makeProject(home.home, "p", { "a.txt": "1\n" });
    // Counts running git commands, so the test waits for both snapshots of t1/t2 to settle instead of guessing a time
    // (git is slow on Windows runners).
    let busy = 0;
    const run: Runner = async (cmd, o) => {
      busy++;
      try {
        return await bunRunner(cmd, o);
      } finally {
        busy--;
      }
    };
    const quiet = async () => {
      for (let calm = 0, i = 0; calm < 10 && i < 1000; i++) {
        calm = busy === 0 ? calm + 1 : 0;
        await Bun.sleep(10);
      }
    };
    const { tracker, emitted } = make({ run });
    await tracker.beforeTurn(rec(root), "u1");
    tracker.onEvent(ev("m1", { type: "task", phase: "started", taskId: "t1" }));
    tracker.onEvent(ev("m1", { type: "task", phase: "started", taskId: "t2" }));
    tracker.onEvent(ev("m1", { type: "task", phase: "notification", taskId: "t2", status: "completed" }));
    await quiet();
    put(root, "w.txt", "worker\n");
    tracker.onEvent(ev("m1", { type: "task", phase: "notification", taskId: "t1", status: "completed" }));
    await until(() => emitted.length === 1);
    expect(emitted).toHaveLength(1);
    expect(emitted[0]!.entry).toMatchObject({ id: "task:t1", kind: "worker", turnId: "u1", state: "done", files: [{ path: "w.txt", status: "added" }] });
  });

  test("a slow first snapshot: after the wait the turn is untracked while the snapshot carries on", async () => {
    const root = makeProject(home.home, "p", { "a.txt": "1\n" });
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const slow: Runner = async (cmd, o) => ((cmd.includes("add") ? await gate : undefined), bunRunner(cmd, o));
    const { tracker, emitted, projects } = make({ run: slow, waitMs: 80 });
    const t0 = Date.now();
    await tracker.beforeTurn(rec(root), "u1");
    expect(Date.now() - t0).toBeLessThan(1500);
    expect((await projects.get(root))!.rows().map((r) => `${r.id}:${r.state}`)).toEqual(["u1:untracked"]);
    release();
    tracker.onEvent(ev("m1", { type: "turn_end" }));
    await until(() => emitted.length === 1);
    expect(emitted[0]!.entry).toMatchObject({ id: "u1", state: "untracked", files: [] });
  });

  test("a snapshot failure is logged and never thrown to the turn", async () => {
    const root = makeProject(home.home, "p", { "a.txt": "1\n" });
    const broken: Runner = async (cmd, o) => (cmd.includes("write-tree") ? { code: 1, out: new Uint8Array(), err: "boom" } : bunRunner(cmd, o));
    const { tracker, emitted } = make({ run: broken });
    await tracker.beforeTurn(rec(root), "u1");
    tracker.onEvent(ev("m1", { type: "turn_end" }));
    await Bun.sleep(100);
    expect(emitted.map((e) => e.entry.state)).toEqual(["untracked"]);
  });

  test("the registry awaits beforeTurn before the message reaches the child (send and start)", async () => {
    const root = makeProject(home.home, "p");
    const order: string[] = [];
    const child = `for await (const line of console) { const m = JSON.parse(line); if (m.type === "user") console.log(JSON.stringify({ type: "result", subtype: "success", is_error: false, user_message_uuid: m.uuid })); }`;
    const reg = new ManagerRegistry({
      claudeBin: ["bun", "-e", child, "--"], approvals: new Approvals({ timeoutMin: 0, audit: () => null }), env: { PATH: process.env.PATH ?? "" },
      onEvent: () => undefined, settings: { ...MANAGERS_DEFAULTS }, loadSnapshot: () => null, save: () => {}, state: { version: 1, managers: [], pins: {} }, log: () => undefined,
      restore: async () => {}, timeouts: { sigintAfterMs: 1000, sigtermAfterMs: 500, sigkillAfterMs: 500, setPermissionModeAckMs: 300 },
      beforeTurn: async (_r, uuid) => { await Bun.sleep(30); order.push(`before:${uuid}`); },
      spawn: (cmd, opts) => {
        const p = ChatProcess.spawn(cmd, opts);
        const send = p.send.bind(p);
        p.send = (...a: Parameters<typeof p.send>) => (order.push(`send:${a[1]}`), send(...a));
        return p;
      },
    });
    try {
      const rec0 = await reg.start({ cwd: root, prompt: "first" });
      await reg.send(rec0.id, "second", "uuid-2");
      expect(order).toHaveLength(4);
      expect(order[0]).toMatch(/^before:/);
      expect(order[1]).toBe(order[0]!.replace("before", "send"));
      expect(order.slice(2)).toEqual(["before:uuid-2", "send:uuid-2"]);
    } finally {
      await reg.stopAll();
    }
  });
});
