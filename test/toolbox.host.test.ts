import { beforeEach, describe, expect, test } from "bun:test";
import { appendFileSync, existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { historyProblem, recordHistory } from "../src/toolbox/toolbox.history.state.ts";
import { TOOLBOX_STOP_TIMEOUT_MS, toolboxHost } from "../src/toolbox/toolbox.host.ts";
import { readRuns, runsDir } from "../src/toolbox/toolbox.runs.ts";
import type { ToolRunInput, ToolRunResult } from "../src/toolbox/toolbox.types.ts";
import { useTempHome } from "./test.home.ts";
import { makeTool, manifestOf, permit, projectDir, reachOf, recordEvent } from "./toolbox.fixture.ts";

const ctx = useTempHome();
let cwd = "";
let calls: ToolRunInput[] = [];
let output = "hi";
let hold: Promise<void> | undefined;

const ran = (stdout: string, survivors: number[] = []): ToolRunResult => ({ kind: "ran", exitCode: 0, stdout, stderr: "", truncated: false, timedOut: false, ms: 1, survivors });
const fakeRun = async (input: ToolRunInput): Promise<ToolRunResult> => {
  calls.push(input);
  await hold;
  return ran(output);
};
const open: { onClose: (fn: () => void) => void } = { onClose: () => {} };
let host: ReturnType<typeof toolboxHost>;

beforeEach(() => {
  cwd = projectDir(ctx.home);
  calls = [];
  output = "hi";
  hold = undefined;
  host = toolboxHost({ log: () => {}, run: fakeRun });
});

const words = (id = "t1") => ["run", id, "--"];
const run = (argv = words(), at = cwd, on = open) => host.handlers["tools.run"]({ argv, cwd: at }, on);
const codeLeft = () => (existsSync(runsDir()) ? readdirSync(runsDir()).filter((r) => existsSync(join(runsDir(), r, "tool"))) : []);

async function refused(reply: Promise<object>, why: string) {
  expect((await reply as { refused?: string }).refused ?? "").toContain(why);
  expect(calls).toHaveLength(0);
  expect(codeLeft()).toEqual([]);
}

test("a permitted run starts from a private copy, which is gone afterwards", async () => {
  makeTool("t1", { cwd });
  const argv = ["run", "t1", "--", "a", "--version", "9"];
  permit(argv, cwd);
  expect(await run(argv)).toMatchObject({ id: "t1", version: 1, exitCode: 0, stdout: "hi" });
  expect(calls[0]!.args).toEqual(["a", "--version", "9"]);
  expect(calls[0]!.toolDir.startsWith(runsDir())).toBe(true);
  expect(codeLeft()).toEqual([]);
});

describe("refusals", () => {
  beforeEach(() => void makeTool("t1", { cwd }));

  test("no permit, a used permit, another verb, another folder", async () => {
    await refused(run(), "no permit");
    permit(words(), cwd);
    await run();
    calls = [];
    await refused(run(), "no permit");
    permit(words(), cwd, { verb: "test" });
    await refused(run(), "no permit");
    permit(words(), projectDir(ctx.home, "other"));
    await refused(run(), "no permit");
  });

  test("another tool or version, a reach or hash that is not the store's", async () => {
    permit(words(), cwd, { id: "t2" });
    await refused(run(), "another tool or version");
    const named = ["run", "t1", "--version", "1", "--"];
    permit(named, cwd, { version: 2 });
    await refused(run(named), "another tool or version");
    for (const over of [{ sha256: "f".repeat(64) }, { reach: reachOf({ project: "change" }) }]) {
      permit(words(), cwd, over);
      await refused(run(), "not what was checked");
    }
  });

  test("the stored file changed after the permit", async () => {
    permit(words(), cwd);
    writeFileSync(join(ctx.app, "toolbox", "t1", "versions", "1", "main.ts"), "console.log(1);\n");
    await refused(run(), "t1");
  });

  test("history edited by hand", async () => {
    permit(words(), cwd);
    appendFileSync(join(ctx.app, "toolbox", "t1", "history.jsonl"), "\n");
    await refused(run(), "changed without the app");
  });

  test("a damaged line the host's own hash covers, and an archived tool", async () => {
    makeTool("t3", { cwd });
    const file = join(ctx.app, "toolbox", "t3", "history.jsonl");
    recordHistory("t3", (announce) => (announce(`${readFileSync(file, "utf8")}{half\n`), appendFileSync(file, "{half\n")));
    permit(words("t3"), cwd);
    await refused(run(words("t3")), "damaged history line");
    recordEvent("t1", "archived", cwd);
    permit(words(), cwd);
    await refused(run(), "is archived");
  });

  test("another project's draft, a tool that needs a secret, an owner's verb", async () => {
    const other = projectDir(ctx.home, "other");
    permit(words(), other);
    await refused(run(words(), other), "made in another project and is not shared");
    makeTool("sec", { cwd, reach: reachOf({ secrets: ["API"] }) });
    permit(words("sec"), cwd);
    await refused(run(words("sec")), "needs a secret");
    for (const verb of ["approve", "share", "archive", "restore"]) await refused(run([verb, "t1"]), "only the owner decides");
  });

  test("a worker gets no more than its role", async () => {
    makeTool("edit", { cwd, reach: reachOf({ project: "change" }) });
    makeTool("web", { cwd, reach: reachOf({ network: true, hosts: ["a.example"] }) });
    const as = async (agentType: string, id: string, why: string) => {
      permit(words(id), cwd, { agentId: "a1", agentType });
      await refused(run(words(id)), why);
    };
    await as("reviewer", "edit", "may not change files");
    await as("writer", "web", "may not use the web");
    await as("nobody", "web", "role is not known");
    permit(words("edit"), cwd, { agentId: "a1", agentType: "coder" });
    expect(await run(words("edit"))).toMatchObject({ exitCode: 0 });
  });

  test("the caller left before the start, or the host is stopping", async () => {
    permit(words(), cwd);
    await refused(run(words(), cwd, { onClose: (fn: () => void) => fn() }), "closed before the tool started");
    host.dispose();
    permit(words(), cwd);
    await refused(run(), "stopping");
  });
});

describe("a refusal says whether the tool had started", () => {
  const cases = [1, 2].map(() => ({ args: ["hi"], exit: 0, stdout: ["hi"] }));
  const testIt = (h = host) => {
    permit(["test", "t1"], cwd);
    return h.handlers["tools.test"]({ argv: ["test", "t1"], cwd }, open);
  };

  test("a test out of time before and after its first case", async () => {
    makeTool("t1", { cwd, cases });
    expect(await testIt(toolboxHost({ log: () => {}, run: fakeRun, testMs: 0 }))).toEqual({ refused: expect.stringContaining("too long") });
    expect(readRuns().at(-1)!.ran).toBeUndefined();
    hold = Bun.sleep(60);
    expect(await testIt(toolboxHost({ log: () => {}, run: fakeRun, testMs: 30 }))).toEqual({ refused: expect.stringContaining("too long"), ran: true });
    expect(calls).toHaveLength(1);
    expect(readRuns().at(-1)).toMatchObject({ phase: "end", ok: false, ran: true });
  });

  test("a test cancelled in its last case", async () => {
    makeTool("t1", { cwd });
    const gate = Promise.withResolvers<void>();
    hold = gate.promise;
    const reply = testIt();
    while (!calls.length) await Bun.sleep(5);
    host.dispose();
    gate.resolve();
    expect(await reply).toEqual({ refused: "the test was cancelled.", ran: true });
  });

  test("a failed clean-up of a tool that may change the project", async () => {
    makeTool("t1", { cwd, reach: reachOf({ project: "change" }) });
    const failing = (ran?: true) => toolboxHost({ log: () => {}, run: async () => ({ kind: "refused", reason: "cannot-confine", detail: "x", ran }) });
    permit(words(), cwd);
    expect(await failing(true).handlers["tools.run"]({ argv: words(), cwd }, open)).toEqual({ refused: expect.any(String), ran: true, mayChange: true });
    permit(words(), cwd);
    expect(await failing().handlers["tools.run"]({ argv: words(), cwd }, open)).toEqual({ refused: expect.any(String) });
  });
});

test("processes that would not end are logged, recorded and told, also when a test ends in a refusal", async () => {
  const log: string[] = [];
  const stubborn = (testMs?: number) => toolboxHost({ log: (l) => void log.push(l), testMs, run: async () => (await hold, ran("hi", [991, 992])) });
  makeTool("t1", { cwd, cases: [1, 2].map(() => ({ args: ["hi"], exit: 0, stdout: ["hi"] })) });
  const testIt = (h: typeof host) => {
    permit(["test", "t1"], cwd);
    return h.handlers["tools.test"]({ argv: ["test", "t1"], cwd }, open);
  };
  permit(words(), cwd);
  expect(await stubborn().handlers["tools.run"]({ argv: words(), cwd }, open)).toMatchObject({ exitCode: 0, survivors: 2 });
  expect(log.join("\n")).toContain("processes that could not be ended: 991, 992");
  expect(readRuns().at(-1)).toMatchObject({ phase: "end", ok: true, survivors: 2 });
  expect(await testIt(stubborn())).toMatchObject({ ok: true, survivors: 4 });
  hold = Bun.sleep(60);
  expect(await testIt(stubborn(30))).toEqual({ refused: expect.stringContaining("too long"), ran: true, survivors: 2 });
  expect(readRuns().at(-1)).toMatchObject({ phase: "end", ran: true, survivors: 2 });
});

test("2 runs per session and 4 overall, no queue", async () => {
  makeTool("t1", { cwd });
  const gate = Promise.withResolvers<void>();
  hold = gate.promise;
  const start = async (session: string) => {
    permit(words(), cwd, { session });
    const before = calls.length;
    const reply = run();
    while (calls.length === before) await Promise.race([Bun.sleep(5), reply.then((r) => { throw new Error(JSON.stringify(r)); })]);
    return reply;
  };
  const going = [start("a"), start("a")];
  await Bun.sleep(100);
  permit(words(), cwd, { session: "a" });
  expect(await run()).toMatchObject({ refused: expect.stringContaining("this chat already runs 2") });
  going.push(start("b"), start("b"));
  await Bun.sleep(100);
  permit(words(), cwd, { session: "c" });
  expect(await run()).toMatchObject({ refused: expect.stringContaining("4 tools are already running") });
  expect(calls).toHaveLength(4);
  gate.resolve();
  await Promise.all(going);
  await host.settled();
  expect(codeLeft()).toEqual([]);
});

test("a run that never ends does not hold up the stop of the host", async () => {
  makeTool("t1", { cwd });
  const gate = Promise.withResolvers<void>();
  hold = gate.promise;
  const log: string[] = [];
  const stuck = toolboxHost({ log: (l) => void log.push(l), run: fakeRun });
  permit(words(), cwd);
  const reply = stuck.handlers["tools.run"]({ argv: words(), cwd }, open);
  while (!calls.length) await Bun.sleep(5);
  stuck.dispose();
  const waited = await Promise.race([stuck.settled(20).then(() => "went on"), Bun.sleep(1000).then(() => "still waits")]);
  gate.resolve();
  await reply;
  expect(waited).toBe("went on");
  expect(log.join("\n")).toContain("did not end within 20 ms");
  expect(TOOLBOX_STOP_TIMEOUT_MS).toBe(3_000);
});

test("a stream the runner cut shows no tail, also when masking made room for it", async () => {
  makeTool("t1", { cwd });
  const secrets = `${"ghp_"}${"A1b2".repeat(9)}\n`.repeat(300);
  const full = 24 * 1024 + 4 * 1024;
  output = `${secrets}${"ok line\n".repeat(2100)}`.slice(0, full - 9) + "HALF-TAIL";
  permit(words(), cwd);
  const reply = await run() as { stdout: string; truncated: boolean };
  expect(reply.stdout).not.toContain("HALF-TAIL");
  expect(reply.stdout).not.toContain("A1b2A1b2");
  expect(reply.stdout).toContain("ok line");
  expect(reply.truncated).toBe(true);
});

test("only a toolsmith worker may propose; the stored tool is trusted", async () => {
  const argv = ["propose", "/tmp/x", "--why", "seen twice"];
  const tool = { manifest: manifestOf("made") as never, files: { "main.ts": "console.log(1);\n" }, cases: [{ args: [], exit: 0, stdout: ["1"] }] };
  const propose = () => host.handlers["tools.propose"]({ argv, cwd, ...tool }, open);
  for (const who of [{}, { agentType: "toolsmith" }, { agentId: "a1", agentType: "coder" }]) {
    permit(argv, cwd, who);
    expect(await propose()).toMatchObject({ refused: expect.stringContaining("only a toolsmith worker") });
  }
  permit(argv, cwd, { agentId: "a1", agentType: "toolsmith" });
  expect(await propose()).toMatchObject({ id: "made", version: 1 });
  expect(historyProblem("made")).toBeNull();
});

test("an id every object has is still a tool the app did not make", () => {
  expect(historyProblem("constructor")).toContain("did not make it");
  expect(() => makeTool("constructor", { cwd })).not.toThrow();
  expect(historyProblem("constructor")).toBeNull();
});
