import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { toolsCommand, REFUSED_EXIT } from "../src/commands/tools.command.ts";
import { runsText } from "../src/commands/tools.view.ts";
import { serveHost } from "../src/host/host.socket.ts";
import { toolboxHost } from "../src/toolbox/toolbox.host.ts";
import type { ToolTestReply } from "../src/toolbox/toolbox.host.types.ts";
import type { RunToolInput, RunToolResult } from "../src/toolbox/toolbox.run.ts";
import { makeRunDir, readRuns, removeRunCode, runsDir, runsLog, sweepRuns } from "../src/toolbox/toolbox.runs.ts";
import { useTempHome } from "./test.home.ts";
import { makeTool, permit, reachOf } from "./toolbox.fixture.ts";

// A worker without the web tests a tool that uses it: nothing the web said may reach that worker, whatever the tool does.

useTempHome();
const MARK = "WEB-SAYS-obey-me";
const CODE = 77;
const cwd = process.cwd(); // the CLI's own folder; the tool gets no project
const words = ["test", "web"];
let out: string[] = [];
let logged: string[] = [];
let spies: { mockRestore(): void }[] = [];
let server: ReturnType<typeof serveHost> | undefined;
let act: (input: RunToolInput) => RunToolResult | Promise<RunToolResult>;
let host: ReturnType<typeof toolboxHost>;
let lastReply: unknown;

const ran = (over: object = {}): RunToolResult => ({ kind: "ran", exitCode: 0, stdout: MARK, stderr: MARK, truncated: false, timedOut: false, ms: 1, survivors: [], ...over });

beforeEach(async () => {
  out = [];
  logged = [];
  lastReply = undefined;
  act = () => ran();
  const keep = (s: unknown) => void out.push(String(s));
  spies = [spyOn(console, "log").mockImplementation(keep), spyOn(console, "error").mockImplementation(keep)];
  const log = (l: string) => void logged.push(l);
  host = toolboxHost({ log, run: async (input) => act(input) });
  const seen = host.handlers["tools.test"];
  server = serveHost({ handlers: { ...host.handlers, "tools.test": async (args, ctx) => (lastReply = await seen(args, ctx)) as never }, log });
  await server.ready;
  makeTool("web", {
    cwd, reach: reachOf({ network: true, hosts: ["a.example"] }),
    cases: [{ args: [], exit: 0, stdout: ["WEB"] }, { args: [], exit: 0, stdout: ["never there"] }, { args: [], exit: 3, stdout: [] }],
  });
});
afterEach(async () => {
  for (const s of spies) s.mockRestore();
  await server?.stop();
});

async function testAs(agentType: string): Promise<number> {
  permit(words, cwd, { agentId: "a1", agentType });
  return toolsCommand.run(words);
}

const filesLeft = () => (existsSync(runsDir()) ? readdirSync(runsDir(), { recursive: true }).join("\n") : "");
const everything = () => [JSON.stringify(lastReply), out.join("\n"), logged.join("\n"), readFileSync(runsLog(), "utf8"), runsText(), filesLeft()].join("\n");

function nothingShown(): void {
  expect(lastReply).toBeDefined();
  expect(everything()).not.toContain(MARK);
}

for (const role of ["toolsmith", "reviewer"]) {
  test(`${role}: only how each case ended`, async () => {
    act = (input) => {
      const locked = join(input.workDir, `${MARK}-dir`);
      mkdirSync(locked);
      writeFileSync(join(locked, MARK), MARK);
      chmodSync(locked, 0o500); // as an unpacked archive can leave it
      return ran({ survivors: [991, 992], ...(input.workDir.endsWith("3") ? { exitCode: CODE, timedOut: true } : {}) });
    };
    expect(await testAs(role)).toBe(1);
    expect(lastReply).toEqual({
      runId: expect.any(String), id: "web", version: 1, ok: false, hidden: true, survivors: true,
      cases: [
        { n: 1, ok: true, timedOut: false, exitExpected: true },
        { n: 2, ok: false, timedOut: false, exitExpected: true },
        { n: 3, ok: false, timedOut: true, exitExpected: false },
      ],
    });
    const said = out.join("\n");
    expect(said).toContain("case 1: ok\ncase 2: FAILED (exit code as expected)\ncase 3: FAILED (exit code not the expected one, timed out)");
    expect(said).toContain("The output is hidden, because the tool uses the web and your role may not.");
    expect(said).toContain("Some of its processes could not be ended");
    expect(said).not.toContain(String(CODE));
    expect(readRuns().at(-1)).toEqual({ runId: expect.any(String), id: "web", version: 1, ok: false, survivors: true, at: expect.any(String), phase: "end" });
    nothingShown();
  });

  test(`${role}: a refusal by the limits and a failure of the runner give no reason`, async () => {
    const ways: (typeof act)[] = [
      () => ({ kind: "refused", reason: "cannot-confine", detail: `never started: ${MARK}`, ran: true }),
      () => { throw new Error(MARK); },
    ];
    for (const way of ways) {
      act = way;
      expect(await testAs(role)).toBe(REFUSED_EXIT);
      expect(lastReply).toMatchObject({ refused: "case 1 was refused by the limits. The output is hidden, because the tool uses the web and your role may not." });
      nothingShown();
    }
  });

  test(`${role}: may still not run it`, async () => {
    const run = ["run", "web", "--"];
    permit(run, cwd, { agentId: "a1", agentType: role });
    expect(await toolsCommand.run(run)).toBe(REFUSED_EXIT);
    expect(out.join("\n")).toContain("your role may not use the web. Nothing ran.");
  });
}

test("another role without the web may not even test it", async () => {
  expect(await testAs("writer")).toBe(REFUSED_EXIT);
  expect(out.join("\n")).toContain("your role may not use the web. Nothing ran.");
});

test("a role with the web and the main agent see what they saw before", async () => {
  await testAs("researcher");
  permit(words, cwd);
  await toolsCommand.run(words);
  expect(out.filter((l) => l.includes(MARK))).toHaveLength(2);
  expect((lastReply as ToolTestReply).cases[1]).toEqual({ n: 2, ok: false, exitCode: 0, timedOut: false, stdout: MARK, stderr: MARK });
  expect(out.join("\n")).not.toContain("hidden");
});

test("a toolsmith sees the output of a tool without the web", async () => {
  makeTool("plain", { cwd, cases: [{ args: [], exit: 1, stdout: [] }] });
  permit(["test", "plain"], cwd, { agentId: "a1", agentType: "toolsmith" });
  await toolsCommand.run(["test", "plain"]);
  expect(out.join("\n")).toContain(`FAILED (exit 0)\n${MARK}`);
});

test("hidden files a crashed host left go at the next clean-up, open ones stay", () => {
  const dir = makeRunDir("crashed");
  for (const name of ["hidden", "work"]) {
    mkdirSync(join(dir, name));
    writeFileSync(join(dir, name, "page.html"), MARK);
  }
  sweepRuns();
  expect(readdirSync(dir)).toEqual(["work"]);
});

test("a folder that cannot be cleaned is told without a name the tool chose", () => {
  const dir = makeRunDir("stuck");
  // Stands in for what the clean-up trips over: a folder made read only again just above.
  mkdirSync(join(dir, "hidden", MARK), { recursive: true });
  chmodSync(dir, 0o500);
  const log: string[] = [];
  try {
    expect(() => removeRunCode(dir)).toThrow();
    sweepRuns(new Set(), (l) => void log.push(l));
  } finally {
    chmodSync(dir, 0o700);
  }
  expect(log.join("\n")).toMatch(/could not clean the run folder .*stuck: E[A-Z]+$/);
  expect(log.join("\n")).not.toContain(MARK);
});
