import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CliError } from "../src/cli.error.ts";
import { addQuestion, answerQuestion } from "../src/tasks/questions.store.ts";
import { runTasks } from "../src/commands/tasks.command.ts";
import { HostCallError } from "../src/host/host.client.ts";
import type { HostCall } from "../src/host/host.types.ts";
import { HOST_VERBS, SHUTDOWN_SAFE_VERBS } from "../src/host/host.types.ts";
import { CLOSE_IDS_MAX } from "../src/tasks/tasks.close.ts";
import { startTasks } from "../src/tasks/tasks.host.ts";
import { requestTools } from "../src/tasks/tasks.mcp.ts";
import { applyStep, getTask, listHistory, upsertRun, upsertTask, type NewTask } from "../src/tasks/tasks.store.ts";
import type { TaskStatus } from "../src/tasks/tasks.types.ts";
import type { TasksVerbs } from "../src/tasks/tasks.verbs.types.ts";
import { addWishes, openWishes, wishesOf } from "../src/tasks/tasks.wishes.ts";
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

describe("tasks.close: a request closes wish by wish", () => {
  const request = (s: ReturnType<typeof setup>, words: string[], wishes: string[] = []) => {
    const id = upsertTask(s.db, { project: "-tmp-proj", cwd: "/tmp/proj", managerId: MID, title: "Add a report page", source: "owner", kind: "request", status: "todo" }, "owner:loopback", 1000).task.id;
    for (const text of words) s.db.run("INSERT INTO task_inbox (manager_id, project, cwd, channel, msg_uuid, text, at, state, task_id) VALUES (?,?,?,'web',?,?,1,'filed',?)", [MID, "-tmp-proj", "/tmp/proj", crypto.randomUUID(), text, id]);
    if (wishes.length) addWishes(s.db, id, wishes, `manager:${MID}`, 1000);
    return id;
  };
  const done = (s: ReturnType<typeof setup>, ids: number[], wishes?: TasksVerbs["tasks.close"]["args"]["wishes"]) =>
    s.call("tasks.close", { managerId: MID, ids, as: "done", reason: "merged", evidence: "a1b2c3d", ...(wishes ? { wishes } : {}) });

  test("refuses with an open wish, naming it, and writes nothing; with every answer it closes", () => {
    const s = setup();
    const id = request(s, [], ["Dark mode", `Bigger ${"t".repeat(100)}`]);
    const err = fails(() => done(s, [id], [{ n: 1, state: "done" }]));
    expect(err.message).toContain(`T-${id} has wishes without an answer: 2 "Bigger ${"t".repeat(53)}…"; answer each, for example wishes: [{ "n": 1, "state": "done" }`);
    expect(getTask(s.db, id)!.status).toBe("todo");
    expect(openWishes(s.db, id)).toHaveLength(2);
    done(s, [id], [{ n: 1, state: "done" }, { n: 2, state: "dropped", note: "he said no" }]);
    expect(getTask(s.db, id)!.status).toBe("done");
    expect(wishesOf(s.db, id).map((w) => [w.state, w.note, w.by])).toEqual([["done", null, `manager:${MID}`], ["dropped", "he said no", `manager:${MID}`]]);
  });

  test("long words or two messages need the list with the answers; one short message does not", () => {
    const s = setup();
    for (const words of [["x".repeat(401)], ["fix the header", "and the footer"]]) {
      const id = request(s, words);
      expect(fails(() => done(s, [id])).message).toContain(`T-${id} needs its list of wishes`);
      done(s, [id], [{ text: "Fix it all", state: "done" }]);
      expect(getTask(s.db, id)!.status).toBe("done");
    }
    const short = request(s, ["x".repeat(400)]);
    done(s, [short]);
    expect(getTask(s.db, short)!.status).toBe("done");
  });

  test("cancelled needs no answers and the owner's own move is never refused", () => {
    const s = setup();
    const id = request(s, [], ["Dark mode"]);
    s.call("tasks.close", { managerId: MID, ids: [id], as: "cancelled", reason: "dropped" });
    expect(openWishes(s.db, id)).toHaveLength(1);
    const other = request(s, [], ["Export"]);
    s.call("tasks.status", { id: other, status: "done", from: "todo", by: "owner:loopback" });
    expect(getTask(s.db, other)!.status).toBe("done");
  });

  test("wishes take exactly one request, and cannot move to a task closed in the same call", () => {
    const s = setup();
    const a = request(s, [], ["Dark mode"]);
    const b = request(s, [], ["Export"]);
    expect(fails(() => done(s, [a, b], [{ n: 1, state: "done" }])).message).toContain("exactly one request of the owner");
    const step = s.add("todo");
    expect(fails(() => done(s, [a, step], [{ n: 1, state: "moved", to: step }])).message).toContain("which this call closes");
    expect(openWishes(s.db, a)).toHaveLength(1);
    expect(getTask(s.db, a)!.status).toBe("todo");
  });
});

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

  test("the result is one masked line, never only an id, and reopening clears it", () => {
    const s = setup();
    const id = s.add("review");
    const close = (result: string) => s.call("tasks.close", { managerId: MID, ids: [id], as: "done", reason: "merged", evidence: "a1b2c3d", result });
    for (const bad of [" ", "T-12", "a1b2c3d", "#4, 9f8e7d6c5b", "x".repeat(201)]) expect(fails(() => close(bad))).toBeInstanceOf(CliError);
    const task = close("Tombol keluar ada\ndi atas, kunci sk-ant-api03-abcdefghijklmnopqrstuvwxyz012345").tasks[0]!;
    expect(task.result).toStartWith("Tombol keluar ada di atas, kunci ");
    expect(task.result).not.toContain("abcdefghijklmnop");
    expect(s.call("tasks.status", { id, status: "todo", from: "done", by: "owner:loopback" }).task.result).toBeNull();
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

describe("closing a request with its steps", () => {
  type Setup = ReturnType<typeof setup>;
  const step = (s: Setup, parentId: number, status: TaskStatus, o: Partial<NewTask> = {}) =>
    upsertTask(s.db, { project: "-tmp-proj", cwd: "/tmp/proj", title: `step ${status}`, source: "manager", status, parentId, ...o }, "host", 1000).task.id;
  const close = (s: Setup, ids: number[], as: "done" | "cancelled" = "done") => s.call("tasks.close", { managerId: MID, ids, as, reason: "merged", evidence: "a1b2c3d" });
  const owner = (s: Setup, id: number, from: TaskStatus, status: TaskStatus, undo?: boolean) => s.call("tasks.status", { id, from, status, by: "owner:loopback", ...(undo ? { undo } : {}) });
  const statuses = (s: Setup, ...ids: number[]) => ids.map((id) => getTask(s.db, id)!.status);
  const run = (s: Setup, taskId: number, aside = false) => upsertRun(s.db, { managerId: MID, runKey: `r-${taskId}`, taskId, agentId: null, name: null, role: "coder", model: null,
    wstatus: "running", link: "explicit", rid: null, startedAt: 1000, resumedAt: null, aside });

  const parked = (s: Setup, req: number) => step(s, req, "blocked", { assigneeName: "owner", why: "needs a key" });
  const ask = (s: Setup, taskId: number) => addQuestion(s.db, { managerId: MID, project: "-tmp-proj", taskId, text: "Which one?", recommend: null, options: [], source: "tool", askedAt: 1000 }).id;

  test("review and document steps close in the same move, and Undo opens exactly those with their status", () => {
    const s = setup();
    const req = s.add("review");
    const earlier = step(s, req, "done");
    const ids = [step(s, req, "review"), step(s, req, "review"), step(s, req, "backlog", { kind: "plan" })];
    close(s, [req]);
    expect(statuses(s, ...ids)).toEqual(["done", "done", "done"]);
    owner(s, req, "done", "review", true);
    expect(statuses(s, ...ids, earlier)).toEqual(["review", "review", "backlog", "done"]);
  });

  test("a step that waits on the owner refuses done, parked or asked about, until it is in the same call", () => {
    for (const make of [parked, (s: Setup, req: number) => { const id = step(s, req, "review"); ask(s, id); return id; }]) {
      const s = setup();
      const req = s.add("review");
      const waits = make(s, req);
      const title = getTask(s.db, waits)!.title;
      expect(fails(() => close(s, [req])).message).toBe(`nothing closed: T-${waits} "${title}" under T-${req} still waits on the owner; ask him, or close it in the same call`);
      expect(getTask(s.db, req)!.status).toBe("review");
      close(s, [req, waits]);
      expect(statuses(s, req, waits)).toEqual(["done", "done"]);
    }
  });

  test("a manager's cancel takes a parked step, and Undo gives it its status and reason back", () => {
    const s = setup();
    const req = s.add("review");
    const waits = parked(s, req);
    close(s, [req], "cancelled");
    expect(getTask(s.db, waits)!.status).toBe("cancelled");
    owner(s, req, "cancelled", "review", true);
    expect(getTask(s.db, waits)).toMatchObject({ status: "blocked", why: "needs a key", assigneeName: "owner" });
  });

  test("the owner's close ends a parked step as done, and his Undo opens it", () => {
    const s = setup();
    const req = s.add("review");
    const waits = parked(s, req);
    owner(s, req, "review", "done");
    expect(getTask(s.db, waits)!.status).toBe("done");
    owner(s, req, "done", "review", true);
    expect(getTask(s.db, waits)!.status).toBe("blocked");
  });

  test("an answered question no longer holds its step", () => {
    const s = setup();
    const req = s.add("review");
    const review = step(s, req, "review");
    answerQuestion(s.db, ask(s, review), "the first", "owner:loopback", 2000);
    close(s, [req]);
    expect(statuses(s, req, review)).toEqual(["done", "done"]);
  });

  test("a secret in a title is masked in the refusal", () => {
    const s = setup();
    const req = s.add("review");
    const secret = `sk-ant-api03-${"Ab1".repeat(20)}`;
    step(s, req, "todo", { title: `rotate the key ${"x".repeat(30)} ${secret}` });
    expect(fails(() => close(s, [req])).message).not.toContain("sk-ant");
  });

  test("done is refused while a step is in todo, and goes through with both ids", () => {
    const s = setup();
    const req = s.add("review");
    const todo = step(s, req, "todo");
    const review = step(s, req, "review");
    const e = fails(() => close(s, [req]));
    expect(e.reason).toBe("conflict");
    expect(e.message).toBe(`nothing closed: T-${todo} "step todo" under T-${req} is still open (todo); finish it, or close it in the same call`);
    expect(statuses(s, req, todo, review)).toEqual(["review", "todo", "review"]);
    close(s, [req, todo]);
    expect(statuses(s, req, todo, review)).toEqual(["done", "done", "done"]);
  });

  test("cancelled takes every step along", () => {
    const s = setup();
    const req = s.add("review");
    const ids = (["todo", "blocked", "review"] as const).map((st) => step(s, req, st));
    close(s, [req], "cancelled");
    expect(statuses(s, ...ids)).toEqual(["cancelled", "cancelled", "cancelled"]);
  });

  test("a live helper on a step or the task refuses; one that is aside does not", () => {
    for (const as of ["done", "cancelled"] as const) {
      const s = setup();
      const req = s.add("review");
      const busy = step(s, req, "review");
      run(s, busy);
      expect(fails(() => close(s, [req], as)).message).toContain(`a helper still works on T-${busy} "step review"; wait for it or stop it first`);
      const own = s.add("review");
      run(s, own);
      expect(fails(() => close(s, [own], as)).message).toContain(`a helper still works on T-${own} `);
      const free = s.add("review");
      const aside = step(s, free, "review");
      run(s, aside, true);
      close(s, [free], as);
      expect(statuses(s, req, busy, own, free, aside)).toEqual(["review", "review", "review", as, as]);
    }
  });

  test("the owner is never refused: review steps are done, others cancelled, and his Undo opens both", () => {
    const s = setup();
    const req = s.add("review");
    const todo = step(s, req, "todo");
    const review = step(s, req, "review");
    owner(s, req, "review", "done");
    expect(statuses(s, req, todo, review)).toEqual(["done", "cancelled", "done"]);
    owner(s, req, "done", "review", true);
    expect(statuses(s, req, todo, review)).toEqual(["review", "todo", "review"]);
  });

  test("a step he put off stays put off under a manager's close", () => {
    const s = setup();
    const req = s.add("review");
    const later = step(s, req, "backlog");
    // Written by hand: tasks.decide takes requests only.
    s.db.run("INSERT INTO task_holds (task_id, until, from_status, by, why, at) VALUES (?, NULL, 'todo', 'owner:loopback', NULL, 1000)", [later]);
    close(s, [req]);
    expect(statuses(s, req, later)).toEqual(["done", "backlog"]);
  });

  test("a merged task takes no step along", () => {
    const s = setup();
    const req = s.add("review");
    const review = step(s, req, "review");
    applyStep(s.db, getTask(s.db, req)!, { status: "cancelled", why: null, result: "merged", history: [{ kind: "status", field: "status", old: "review", new: "cancelled" }] }, `manager:${MID}`, 2000);
    expect(statuses(s, req, review)).toEqual(["cancelled", "review"]);
  });

  test("a step inside a step closes too, and Undo opens both", () => {
    const s = setup();
    const req = s.add("review");
    const review = step(s, req, "review");
    const below = step(s, review, "review");
    close(s, [req]);
    expect(statuses(s, review, below)).toEqual(["done", "done"]);
    owner(s, req, "done", "review", true);
    expect(statuses(s, review, below)).toEqual(["review", "review"]);
  });

  test("the refusal names five steps, counts the rest and cuts long titles", () => {
    const s = setup();
    const req = s.add("review");
    for (let i = 0; i < 8; i++) step(s, req, "todo", { title: "x".repeat(300) });
    const { message } = fails(() => close(s, [req]));
    expect(message.match(/is still open/g)).toHaveLength(5);
    expect(message).toEndWith("; and 3 more");
    expect(message).toContain(`"${"x".repeat(60)}…"`);
    expect(message).not.toContain("x".repeat(61));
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

  test("sends the result and the wishes; a --wishes that is no list sends nothing", async () => {
    const base = ["close", "T-1", "--as", "done", "--reason", "r", "--evidence", "e"];
    const r = await run([...base, "--result", "Dark mode is in.", "--wishes", '[{"n":1,"state":"done"}]']);
    expect(r.calls[0]!.args).toMatchObject({ result: "Dark mode is in.", wishes: [{ n: 1, state: "done" }] });
    for (const bad of ["x", "{}"]) {
      const calls: HostCall[] = [];
      const err = await runTasks([...base, "--wishes", bad], { env, call: async (c) => calls.push(c) }).then(() => null, (e: CliError) => e);
      expect(err!.message).toContain(`--wishes must be a JSON list, for example '[{"n":1,"state":"done"}]'`);
      expect(calls).toEqual([]);
    }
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

  const answer = (source: string) => (r: HostCall) => (r.verb === "tasks.get" ? { task: { source, parentId: null } } : { tasks: [{ id: 4 }] });

  test("closes through the host as this manager", async () => {
    const { calls, run } = tool(answer("manager"));
    expect(await run({ ids: [4], as: "cancelled", reason: "duplicate of T-3" })).toEqual({ error: false, text: "Closed as cancelled: T-4." });
    expect(calls.at(-1)).toEqual({ verb: "tasks.close", args: { managerId: MID, ids: [4], as: "cancelled", reason: "duplicate of T-3" } });
  });

  test("an owner request is not closed without a result", async () => {
    const { calls, run } = tool(answer("owner"));
    const refused = await run({ ids: [4], as: "cancelled", reason: "stale" });
    expect(refused.error).toBe(true);
    expect(refused.text).toContain("T-4: the owner asked for this. Give `result`");
    expect(calls.map((c) => c.verb)).toEqual(["tasks.get"]);
    expect((await run({ ids: [4], as: "cancelled", reason: "stale", result: "Tidak jadi dibuat." })).error).toBe(false);
    expect(calls.at(-1)!.args).toMatchObject({ result: "Tidak jadi dibuat." });
  });

  test("bad fields never reach the host", async () => {
    const { calls, run } = tool(() => ({ tasks: [] }));
    expect((await run({ ids: [4], as: "done", reason: "merged" })).text).toContain("evidence is required");
    expect((await run({ ids: [4], as: "cancelled" })).text).toContain("reason is required");
    expect((await run({ ids: Array.from({ length: CLOSE_IDS_MAX + 1 }, (_, i) => i + 1), as: "cancelled", reason: "x" })).text).toContain(`1-${CLOSE_IDS_MAX}`);
    expect(calls).toEqual([]);
  });

  test("passes the answers to the wishes only when given", async () => {
    const { calls, run } = tool(answer("manager"));
    await run({ ids: [4], as: "cancelled", reason: "stale" });
    expect(calls.at(-1)!.args).not.toHaveProperty("wishes");
    const wishes = [{ n: 1, state: "dropped", note: "not wanted" }];
    await run({ ids: [4], as: "cancelled", reason: "stale", wishes });
    expect(calls.at(-1)!.args).toMatchObject({ wishes });
  });

  test("a host refusal is a tool error", async () => {
    const r = await tool(() => { throw new HostCallError("nothing closed: T-4 is done already", 409); }).run({ ids: [4], as: "cancelled", reason: "x" });
    expect(r).toEqual({ error: true, text: "tasks_close failed: nothing closed: T-4 is done already" });
  });
});
