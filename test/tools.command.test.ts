import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { appendFileSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { run } from "../src/cli.ts";
import { toolsCommand, REFUSED_EXIT } from "../src/commands/tools.command.ts";
import { serveHost, type HostHandlers } from "../src/host/host.socket.ts";
import { readToolFolder } from "../src/toolbox/toolbox.folder.ts";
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
