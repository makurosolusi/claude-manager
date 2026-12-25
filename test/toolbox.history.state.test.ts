import { beforeEach, describe, expect, spyOn, test } from "bun:test";
import * as fs from "node:fs";
import { join, resolve } from "node:path";
import { isReviewed } from "../src/toolbox/rules.state.ts";
import { readHistory } from "../src/toolbox/store.history.ts";
import { loadVersion } from "../src/toolbox/store.read.ts";
import { historyProblem, historyStatePath, settleHistory } from "../src/toolbox/toolbox.history.state.ts";
import { toolProject } from "../src/toolbox/toolbox.host.checks.ts";
import { toolboxHost } from "../src/toolbox/toolbox.host.ts";
import { useTempHome } from "./test.home.ts";
import { makeTool, manifestOf, permit, projectDir, recordEvent } from "./toolbox.fixture.ts";

// A host that dies, or cannot write, at any point of recording a tool's history leaves a tool that still works.

const ctx = useTempHome();
let cwd = "";
beforeEach(() => void (cwd = projectDir(ctx.home)));

const historyFile = (id = "t1") => join(ctx.app, "toolbox", id, "history.jsonl");
const stateNow = () => JSON.parse(fs.readFileSync(historyStatePath(), "utf8"))[
  "t1"
];

/** Runs `fn` with the disk failing (as a crash would stop it) from the `nth` time `name` is called on. */
function dying(name: "renameSync" | "appendFileSync", nth: number, fn: () => unknown): void {
  const real = fs[name] as (...a: unknown[]) => unknown;
  let calls = 0;
  const spies = [spyOn(console, "error").mockImplementation(() => {}), spyOn(fs, name).mockImplementation(((...a: unknown[]) => {
    if (++calls >= nth) throw Object.assign(new Error("ENOSPC: disk full"), { code: "ENOSPC" });
    return real(...a);
  }) as never)];
  try {
    fn();
  } finally {
    for (const s of spies) s.mockRestore();
  }
}

function proposeAgain(id = "t1") {
  const argv = ["propose", "/tmp/x", "--why", "seen twice"];
  permit(argv, cwd, { agentId: "a1", agentType: "toolsmith" });
  const tool = { manifest: manifestOf(id) as never, files: { "main.ts": "console.log(2);\n" }, cases: [{ args: [], exit: 0, stdout: ["2"] }] };
  return toolboxHost({ log: () => {} }).handlers["tools.propose"]({ argv, cwd, ...tool }, { onClose: () => {} });
}

describe("an interrupted write", () => {
  test("after the history, before its hash is settled: the tool is trusted and can be proposed again", async () => {
    makeTool("t1", { cwd });
    // The announcement is the first rename, settling it the second.
    dying("renameSync", 2, () => recordEvent("t1", "tested", cwd));
    expect(fs.readFileSync(historyFile(), "utf8")).toContain('"tested"');
    expect(historyProblem("t1")).toBeNull();
    expect(await proposeAgain()).toMatchObject({ version: 2 });
    expect(stateNow()).toBeString();
  });

  test("before the history was written: the tool is as it was", async () => {
    makeTool("t1", { cwd });
    dying("appendFileSync", 1, () => expect(() => recordEvent("t1", "tested", cwd)).toThrow("could not record"));
    expect(historyProblem("t1")).toBeNull();
    expect(await proposeAgain()).toMatchObject({ version: 2 });
  });

  test("a version placed but not recorded does not hide the one before it, nor block a first version", async () => {
    makeTool("t1", { cwd });
    for (const id of ["t1", "t2"]) dying("appendFileSync", 1, () => expect(() => makeTool(id, { cwd })).toThrow("could not record"));
    expect(fs.readdirSync(join(ctx.app, "toolbox", "t1", "versions")).filter((n) => !n.startsWith("."))).toEqual(["1"]);
    expect(await proposeAgain("t1")).toMatchObject({ version: 2 });
    expect(await proposeAgain("t2")).toMatchObject({ version: 1 });
  });

  test("half a line of the host's own is cut off", () => {
    makeTool("t1", { cwd });
    const whole = fs.readFileSync(historyFile(), "utf8");
    dying("appendFileSync", 1, () => expect(() => recordEvent("t1", "tested", cwd)).toThrow());
    pend(whole);
    fs.appendFileSync(historyFile(), '{"at":"20');
    settleHistory("t1");
    expect(fs.readFileSync(historyFile(), "utf8")).toBe(whole);
    expect(historyProblem("t1")).toBeNull();
  });
});

/** Records `event` as the host's verbs do, in a process that is killed hard before or after the line is written. */
async function killedWhile(event: "archived" | "reviewed", when: "before" | "after"): Promise<void> {
  const { sha256, manifest } = loadVersion("t1", 1);
  const by = { agentType: event === "reviewed" ? "reviewer" : "owner", managerId: "m1", agentId: "rev", device: "d" };
  const line = { id: "t1", version: 1, event, by, project: toolProject(cwd), why: "a test", sha256, reach: manifest.reach, ok: true };
  const src = (name: string) => JSON.stringify(resolve(import.meta.dir, "../src/toolbox", name));
  const script = join(ctx.home, "child.ts");
  fs.writeFileSync(script, [
    `import { appendEvent } from ${src("store.history.ts")};`,
    `import { recordHistory } from ${src("toolbox.history.state.ts")};`,
    `const die = () => process.kill(process.pid, "SIGKILL");`,
    `recordHistory("t1", (announce) => {`,
    `  appendEvent(${JSON.stringify(line)}, (next) => { announce(next); ${when === "before" ? "die();" : ""} });`,
    `  die();`,
    `});`,
  ].join("\n"));
  const env = { PATH: process.env.PATH ?? "", HOME: ctx.home, CLAUDE_MANAGER_HOME: ctx.app, TMPDIR: process.env.TMPDIR ?? "/tmp" };
  const child = Bun.spawn([process.execPath, script], { cwd, env, stdout: "ignore", stderr: "inherit" });
  await child.exited;
  expect(child.signalCode).toBe("SIGKILL");
  expect(stateNow()).toEqual({ was: expect.any(String), next: expect.any(String) }); // announced, not finished
  expect(readHistory("t1").events.some((e) => e.event === event)).toBe(when === "after");
}

describe("a host killed in the middle of a write leaves a tool that is trusted and works", () => {
  const key = "key-for-tests"; // test-only
  const verbs = () => toolboxHost({ log: () => {}, dashboardKey: key, run: async () => ({ kind: "ran", exitCode: 0, stdout: "", stderr: "", truncated: false, timedOut: false, ms: 1, survivors: [] }) }).handlers;
  const open = { onClose: () => {} };
  const run = () => {
    permit(["run", "t1", "--"], cwd);
    return verbs()["tools.run"]({ argv: ["run", "t1", "--"], cwd }, open);
  };
  const owner = (action: "archive" | "restore") => verbs()["tools.owner"]({ action, id: "t1", by: "Ana", key }, open);
  const review = () => {
    const argv = ["review", "t1", "--version", "1", "--sha", loadVersion("t1", 1).sha256, "--ok", "--why", "read it all"];
    permit(argv, cwd, { agentId: "rev2", agentType: "reviewer" });
    return verbs()["tools.review"]({ argv, cwd }, open);
  };

  for (const when of ["before", "after"] as const) {
    test(`an archive, killed ${when} its line was written`, async () => {
      makeTool("t1", { cwd });
      await killedWhile("archived", when);
      expect(historyProblem("t1")).toBeNull();
      if (when === "before") {
        expect(await run()).toMatchObject({ exitCode: 0 });
        expect(await owner("archive")).toEqual({ ok: true });
      }
      expect(await run()).toEqual({ refused: expect.stringContaining("is archived") });
      expect(await owner("restore")).toEqual({ ok: true });
      expect(await run()).toMatchObject({ exitCode: 0 });
      expect(stateNow()).toBeString();
    });

    test(`a review, killed ${when} its line was written`, async () => {
      makeTool("t1", { cwd });
      recordEvent("t1", "tested", cwd);
      await killedWhile("reviewed", when);
      expect(historyProblem("t1")).toBeNull();
      expect(isReviewed(readHistory("t1").events, 1)).toBe(when === "after");
      expect(await review()).toEqual({ id: "t1", version: 1, ok: true });
      expect(isReviewed(readHistory("t1").events, 1)).toBe(true);
      expect(await run()).toMatchObject({ exitCode: 0 });
      expect(stateNow()).toBeString();
    });
  }
});

/** The state a crash leaves between the announcement and the write. */
function pend(whole: string): void {
  const was = new Bun.CryptoHasher("sha256").update(whole).digest("hex");
  fs.writeFileSync(historyStatePath(), JSON.stringify({ t1: { was, next: "f".repeat(64) } }));
}

describe("a real change from outside is refused", () => {
  test("after a settled write, also when it only goes back to what was there before", () => {
    makeTool("t1", { cwd });
    const before = fs.readFileSync(historyFile(), "utf8");
    recordEvent("t1", "archived", cwd);
    fs.writeFileSync(historyFile(), before);
    settleHistory("t1");
    expect(historyProblem("t1")).toContain("changed without the app");
    expect(() => recordEvent("t1", "tested", cwd)).toThrow("changed without the app");
  });

  test("while a write is still open", async () => {
    makeTool("t1", { cwd });
    const whole = fs.readFileSync(historyFile(), "utf8");
    pend(whole);
    fs.writeFileSync(historyFile(), `${whole}${whole}`);
    settleHistory("t1");
    expect(historyProblem("t1")).toContain("changed without the app");
    expect(await proposeAgain()).toMatchObject({ refused: expect.stringContaining("changed without the app") });
    expect(fs.readFileSync(historyFile(), "utf8")).toBe(`${whole}${whole}`);
  });
});
