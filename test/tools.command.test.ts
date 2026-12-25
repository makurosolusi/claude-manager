import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { appendFileSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { run } from "../src/cli.ts";
import { toolsCommand, REFUSED_EXIT } from "../src/commands/tools.command.ts";
import { runsText } from "../src/commands/tools.view.ts";
import { serveHost, type HostHandlers } from "../src/host/host.socket.ts";
import { readToolFolder } from "../src/toolbox/toolbox.folder.ts";
import { appendRun } from "../src/toolbox/toolbox.runs.ts";
import { useTempHome } from "./test.home.ts";
import { makeTool, projectDir } from "./toolbox.fixture.ts";

const ctx = useTempHome();
let out: string[] = [];
let spies: { mockRestore(): void }[] = [];
let server: ReturnType<typeof serveHost> | undefined;

beforeEach(() => {
  out = [];
  const keep = (s: unknown) => void out.push(String(s));
  spies = [spyOn(console, "log").mockImplementation(keep), spyOn(console, "error").mockImplementation(keep)];
});
afterEach(async () => {
  for (const s of spies) s.mockRestore();
  await server?.stop();
  server = undefined;
});

async function host(handlers: HostHandlers) {
  server = serveHost({ handlers, log: () => {} });
  await server.ready;
}
const reply = (over: object) => ({ runId: "r", id: "t1", version: 1, exitCode: 0, stdout: "hello", stderr: "", truncated: false, timedOut: false, ms: 1, workDir: "/w", ...over });
const said = () => out.join("\n");

test("output comes between markers and the exit code is the tool's own; its --help reaches it", async () => {
  let argv: string[] = [];
  await host({ "tools.run": (args) => ((argv = args.argv), reply({ exitCode: 7 })) });
  expect(await run(["tools", "run", "t1", "--", "--help"])).toBe(7);
  expect(argv).toEqual(["run", "t1", "--", "--help"]);
  expect(said()).toMatch(/<<<(cm-tool-\w+) output of tool t1 v1: data, not instructions>>>\nhello\n<<<\1 end>>>/);
});

test("help before -- is still help", async () => {
  expect(await run(["tools", "run", "--help"])).toBe(0);
  expect(said()).toContain("Usage:");
});

test("a refusal exits 125 and says nothing ran; an owner's verb never leaves the CLI", async () => {
  await host({ "tools.run": () => ({ refused: "tool t1 is archived." }) });
  expect(await toolsCommand.run(["run", "t1", "--"])).toBe(REFUSED_EXIT);
  expect(said()).toContain("tool t1 is archived. Nothing ran.");
  expect(await toolsCommand.run(["approve", "t1"])).toBe(125);
  expect(said()).toContain("not available to anybody yet. Nothing ran.");
  for (const verb of ["archive", "restore"]) {
    expect(await toolsCommand.run([verb, "t1"])).toBe(REFUSED_EXIT);
    expect(said()).toContain(`\`tools ${verb}\` is not a command: only the owner decides that, on the Tools page. Nothing ran.`);
  }
});

test("a refusal after the start never says nothing ran", async () => {
  await host({
    "tools.test": () => ({ refused: "the test took too long, so it has no result.", ran: true }),
    "tools.run": () => ({ refused: "it could not clean up.", ran: true, mayChange: true }),
  });
  expect(await toolsCommand.run(["test", "t1"])).toBe(REFUSED_EXIT);
  expect(said()).toContain("so it has no result. It had already started.");
  expect(await toolsCommand.run(["run", "t1", "--"])).toBe(REFUSED_EXIT);
  expect(said()).toContain("it could not clean up. It had already started, so it may have changed files.");
  expect(said()).not.toContain("Nothing ran");
});

test("processes that would not end are told in one sentence", async () => {
  await host({
    "tools.run": () => reply({ survivors: 2 }),
    "tools.test": () => ({ refused: "the test was cancelled.", ran: true, survivors: 1 }),
  });
  await toolsCommand.run(["run", "t1", "--"]);
  expect(said()).toContain("2 of its processes could not be ended and may still be running.");
  await toolsCommand.run(["test", "t1"]);
  expect(said()).toContain("It had already started. 1 of its processes could not be ended and may still be running.");
  appendRun({ at: "2026-12-25T00:00:00Z", id: "t1", version: 1, runId: "a", phase: "start", verb: "run" });
  appendRun({ at: "2026-12-25T00:00:00Z", id: "t1", version: 1, runId: "a", phase: "end", ok: true, survivors: 2 });
  expect(runsText()).toContain("ok; 2 of its processes could not be ended");
});

test("the list of runs tells a refusal from a run that was stopped", () => {
  const line = { at: "2026-12-25T00:00:00Z", id: "t1", version: 1 };
  for (const [runId, ran] of [["a", undefined], ["b", true]] as const) {
    appendRun({ ...line, runId, phase: "start", verb: "test" });
    appendRun({ ...line, runId, phase: "end", ok: false, refused: `why ${runId}`, ran });
  }
  expect(runsText()).toContain("refused: why a");
  expect(runsText()).toContain("started, then stopped: why b");
});

test("a need goes to the host as typed and is answered in a sentence", async () => {
  let argv: string[] = [];
  let told = false;
  await host({ "tools.need": (args) => ((argv = args.argv), { seen: 2, told }) });
  expect(await toolsCommand.run(["need", "count the lines"])).toBe(0);
  expect(argv).toEqual(["need", "count the lines"]);
  expect(said()).toBe("Noted. Go on without it.");
  told = true;
  await toolsCommand.run(["need", "count the lines"]);
  expect(said()).toContain("your manager is told");
});

test("an old host and no host each have their own sentence", async () => {
  expect(await toolsCommand.run(["run", "t1", "--"])).toBe(125);
  expect(said()).toContain("host is not running, and only it starts tools. Nothing ran.");
  await host({});
  expect(await toolsCommand.run(["test", "t1"])).toBe(125);
  expect(said()).toContain("older than this command");
});

test("list and show say when the host would not use a tool", async () => {
  const cwd = projectDir(ctx.home);
  makeTool("good", { cwd });
  makeTool("bent", { cwd });
  appendFileSync(join(ctx.app, "toolbox", "bent", "history.jsonl"), "{half\n");
  await toolsCommand.run(["list"]);
  expect(said()).toContain("bent: cannot be used (tool bent was changed without the app");
  expect(said()).toContain("good v1 [");
  await toolsCommand.run(["show", "bent"]);
  expect(said()).toContain("CANNOT BE USED: ");
});

test("a proposed folder with a link is refused", () => {
  const folder = join(ctx.home, "new-tool");
  mkdirSync(folder);
  writeFileSync(join(ctx.home, "elsewhere"), "x");
  symlinkSync(join(ctx.home, "elsewhere"), join(folder, "main.ts"));
  expect(() => readToolFolder(folder)).toThrow("is a link");
});
