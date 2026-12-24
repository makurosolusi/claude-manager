import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CliError } from "../src/cli.error.ts";
import { runTasks } from "../src/commands/tasks.command.ts";
import { HostCallError } from "../src/host/host.client.ts";
import type { HostCall } from "../src/host/host.types.ts";
import { HOST_VERBS, SHUTDOWN_SAFE_VERBS } from "../src/host/host.types.ts";
import { CLOSE_IDS_MAX } from "../src/tasks/tasks.close.ts";
import { startTasks } from "../src/tasks/tasks.host.ts";
import { requestTools } from "../src/tasks/tasks.mcp.ts";
import { getTask, listHistory, upsertTask } from "../src/tasks/tasks.store.ts";
import type { TaskStatus } from "../src/tasks/tasks.types.ts";
import type { TasksVerbs } from "../src/tasks/tasks.verbs.types.ts";
import { fakeReg, MID } from "./tasks.fixture.ts";

const dirs: string[] = [];
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));
const OTHER = "22222222-3333-4444-5555-666666666666";

function setup() {
  const d = mkdtempSync(join(tmpdir(), "tasks-close-"));
  dirs.push(d);
  const reg = fakeReg([
    { id: MID, cwd: "/tmp/proj", projectKey: "-tmp-proj", brainKey: "-tmp-proj", transcriptPath: null },
    { id: OTHER, cwd: "/tmp/other", projectKey: "-tmp-other", brainKey: "-tmp-other", transcriptPath: null },
  ]);
  const t = startTasks({ reg, log: () => undefined, budgetPaused: () => false, dbPath: join(d, "tasks.db"), now: () => 5000, everyMs: 3_600_000 });
  t.dispose();
  const db = t.db!;
  const call = <V extends keyof TasksVerbs>(v: V, a: TasksVerbs[V]["args"]) => (t.handlers[v] as (x: unknown, c: unknown) => TasksVerbs[V]["result"])(a, {});
  const add = (status: TaskStatus, project = "-tmp-proj") =>
    upsertTask(db, { project, cwd: project === "-tmp-proj" ? "/tmp/proj" : "/tmp/other", managerId: null, scope: project, title: `task ${status}`, body: "", source: "owner", status }, "owner:loopback", 1000).task.id;
  return { db, call, add };
}
const fails = (fn: () => unknown): CliError => {
  try {
    fn();
  } catch (err) {
    if (err instanceof CliError) return err;
    throw err;
  }
  throw new Error("expected a CliError");
};

describe("tasks.close (host verb)", () => {
  test("closes open tasks of every open state and writes a status row by manager:<id> with reason and evidence", () => {
    const s = setup();
    const ids = (["backlog", "todo", "in_progress", "blocked", "review"] as const).map((st) => s.add(st));
    const { tasks } = s.call("tasks.close", { managerId: MID, ids, as: "done", reason: "merged into main", evidence: "a1b2c3d" });
    expect(tasks.map((t) => [t.id, t.status])).toEqual(ids.map((id) => [id, "done"]));
    const h = listHistory(s.db, ids[4]!).items[0]!;
    expect(h).toMatchObject({ kind: "status", field: "status", old: "review", new: "done", by: `manager:${MID}`, why: "merged into main (evidence: a1b2c3d)", ref: "a1b2c3d", at: 5000 });
  });

  test("cancelled needs only a reason; the owner can reopen it as today", () => {
    const s = setup();
    const id = s.add("todo");
    s.call("tasks.close", { managerId: MID, ids: [id], as: "cancelled", reason: "the owner dropped it" });
    expect(listHistory(s.db, id).items[0]).toMatchObject({ new: "cancelled", why: "the owner dropped it", ref: null });
    s.call("tasks.status", { id, status: "todo", from: "cancelled", by: "owner:loopback" });
    expect(getTask(s.db, id)!.status).toBe("todo");
  });

  test("refuses tasks of another project, all or nothing", () => {
    const s = setup();
    const mine = s.add("review");
    const theirs = s.add("review", "-tmp-other");
    const e = fails(() => s.call("tasks.close", { managerId: MID, ids: [mine, theirs], as: "cancelled", reason: "stale" }));
    expect(e.reason).toBe("conflict");
    expect(e.message).toContain(`T-${theirs} belongs to another project`);
    expect([getTask(s.db, mine)!.status, getTask(s.db, theirs)!.status]).toEqual(["review", "review"]);
  });

  test("refuses tasks that are not open, and unknown ones", () => {
    const s = setup();
    const done = s.add("done");
    const cancelled = s.add("cancelled");
    const e = fails(() => s.call("tasks.close", { managerId: MID, ids: [done, cancelled, 999], as: "cancelled", reason: "stale" }));
    expect(e.message).toContain(`T-${done} is done already`);
    expect(e.message).toContain(`T-${cancelled} is cancelled already`);
    expect(e.message).toContain("T-999 does not exist");
    expect(listHistory(s.db, done).items).toHaveLength(1); // only "created"
  });

  test("refuses a request the owner put off or kept, not one the manager held itself", () => {
    const s = setup();
    const later = s.add("todo");
    const kept = s.add("review");
    const mine = s.add("todo");
    s.call("tasks.decide", { id: later, act: "later", from: "todo", until: 5000 + 86_400_000, by: "owner:loopback" });
    s.call("tasks.decide", { id: kept, act: "keep", from: "review", by: "owner:loopback" });
    s.call("tasks.decide", { id: mine, act: "keep", from: "todo", why: "blocked on design", by: `manager:${MID}` });
    const e = fails(() => s.call("tasks.close", { managerId: MID, ids: [later, kept, mine], as: "cancelled", reason: "stale" }));
    expect(e.message).toContain(`T-${later} was put off by the owner`);
    expect(e.message).toContain(`T-${kept} was put off by the owner`);
    expect(e.message).not.toContain(`T-${mine} `);
    expect([later, kept, mine].map((id) => getTask(s.db, id)!.status)).toEqual(["backlog", "backlog", "backlog"]);
    expect(s.call("tasks.close", { managerId: MID, ids: [mine], as: "cancelled", reason: "stale" }).tasks[0]!.status).toBe("cancelled");
  });

  test("reason is required; evidence is required for done", () => {
    const s = setup();
    const id = s.add("review");
    expect(fails(() => s.call("tasks.close", { managerId: MID, ids: [id], as: "cancelled", reason: "  " })).message).toBe("reason must not be empty");
    expect(fails(() => s.call("tasks.close", { managerId: MID, ids: [id], as: "done", reason: "merged" })).message).toContain("evidence is required");
    expect(getTask(s.db, id)!.status).toBe("review");
  });

  test(`at most ${CLOSE_IDS_MAX} ids, a known manager and a closing status`, () => {
    const s = setup();
    const id = s.add("review");
    const many = Array.from({ length: CLOSE_IDS_MAX + 1 }, (_, i) => i + 1);
    expect(fails(() => s.call("tasks.close", { managerId: MID, ids: many, as: "cancelled", reason: "x" })).message).toContain(`1 to ${CLOSE_IDS_MAX}`);
    expect(fails(() => s.call("tasks.close", { managerId: MID, ids: [], as: "cancelled", reason: "x" })).message).toContain(`1 to ${CLOSE_IDS_MAX}`);
    expect(fails(() => s.call("tasks.close", { managerId: "nobody", ids: [id], as: "cancelled", reason: "x" })).reason).toBe("not_found");
    expect(fails(() => s.call("tasks.close", { managerId: MID, ids: [id], as: "review" as never, reason: "x" })).message).toContain("as must be");
  });

  test("is a host verb that is not shutdown-safe", () => {
    expect(HOST_VERBS).toContain("tasks.close");
    expect(SHUTDOWN_SAFE_VERBS.has("tasks.close")).toBe(false);
  });
});

describe("claude-manager tasks close", () => {
  const env = { CLAUDE_MANAGER_HOST_SESSION: MID };
  const run = async (args: string[], e: NodeJS.ProcessEnv = env, reply: (r: HostCall) => unknown = (r) => ({ tasks: (r.args as { ids: number[] }).ids.map((id) => ({ id })) })) => {
    const calls: HostCall[] = [];
    const out: string[] = [];
    const code = await runTasks(args, { env: e, out: (t) => out.push(t), call: async (r) => { calls.push(r); return reply(r); } });
    return { code, calls, out };
  };
  const usage = (args: string[], e?: NodeJS.ProcessEnv) => run(args, e).then(() => "ran", (err: CliError) => err.message.split("\n")[0]);

  test("sends the manager's id, the numbers and the fields to the host", async () => {
    const r = await run(["close", "T-12,13", "--as", "done", "--reason", "merged", "--evidence", "a1b2c3d"]);
    expect(r.calls).toEqual([{ verb: "tasks.close", args: { managerId: MID, ids: [12, 13], as: "done", reason: "merged", evidence: "a1b2c3d" } }]);
    expect(r.out).toEqual(["Closed as done: T-12, T-13"]);
  });

  test("checks the fields before it calls the host", async () => {
    expect(await usage(["close", "12", "--as", "done", "--reason", "merged"])).toContain("--evidence is required for done");
    expect(await usage(["close", "12", "--as", "cancelled"])).toContain("--reason is required");
    expect(await usage(["close", "12", "--as", "review", "--reason", "x"])).toContain("--as must be");
    expect(await usage(["close", "abc", "--as", "cancelled", "--reason", "x"])).toContain("needs task numbers");
    const many = Array.from({ length: CLOSE_IDS_MAX + 1 }, (_, i) => i + 1).join(",");
    expect(await usage(["close", many, "--as", "cancelled", "--reason", "x"])).toContain(`at most ${CLOSE_IDS_MAX}`);
  });

  test("outside a host manager session it is refused", async () => {
    expect(await usage(["close", "12", "--as", "cancelled", "--reason", "x"], {})).toContain("only a manager session");
  });

  test("a host refusal comes back as the CLI's error", async () => {
    const err = await run(["close", "12", "--as", "cancelled", "--reason", "x"], env, () => { throw new HostCallError("nothing closed: T-12 belongs to another project", 409); }).catch((e: CliError) => e);
    expect(err).toBeInstanceOf(CliError);
    expect((err as CliError).message).toBe("tasks close: nothing closed: T-12 belongs to another project");
    expect((err as CliError).reason).toBe("conflict");
  });
});

describe("tasks_close MCP tool", () => {
  function tool(handle: (r: HostCall) => unknown) {
    const calls: HostCall[] = [];
    const t = requestTools({ managerId: MID, call: async (r) => { calls.push(r); return handle(r); } }).find((x) => x.name === "tasks_close")!;
    return { calls, run: async (a: Record<string, unknown>) => { const r = await t.handler(a); return { error: r.isError === true, text: r.content[0]!.text }; } };
  }

  test("closes through the host as this manager", async () => {
    const { calls, run } = tool(() => ({ tasks: [{ id: 4 }] }));
    expect(await run({ ids: [4], as: "cancelled", reason: "duplicate of T-3" })).toEqual({ error: false, text: "Closed as cancelled: T-4." });
    expect(calls).toEqual([{ verb: "tasks.close", args: { managerId: MID, ids: [4], as: "cancelled", reason: "duplicate of T-3" } }]);
  });

  test("bad fields never reach the host", async () => {
    const { calls, run } = tool(() => ({ tasks: [] }));
    expect((await run({ ids: [4], as: "done", reason: "merged" })).text).toContain("evidence is required");
    expect((await run({ ids: [4], as: "cancelled" })).text).toContain("reason is required");
    expect((await run({ ids: Array.from({ length: CLOSE_IDS_MAX + 1 }, (_, i) => i + 1), as: "cancelled", reason: "x" })).text).toContain(`1-${CLOSE_IDS_MAX}`);
    expect(calls).toEqual([]);
  });

  test("a host refusal is a tool error", async () => {
    const r = await tool(() => { throw new HostCallError("nothing closed: T-4 is done already", 409); }).run({ ids: [4], as: "cancelled", reason: "x" });
    expect(r).toEqual({ error: true, text: "tasks_close failed: nothing closed: T-4 is done already" });
  });
});
