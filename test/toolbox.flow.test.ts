import { expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { serveHost } from "../src/host/host.socket.ts";
import { readHistory } from "../src/toolbox/store.history.ts";
import { historyProblem } from "../src/toolbox/toolbox.history.state.ts";
import { toolboxHost } from "../src/toolbox/toolbox.host.ts";
import { readRuns } from "../src/toolbox/toolbox.runs.ts";
import { makeSnapshot, runHookProc } from "./hook.fixture.ts";
import { useTempHome } from "./test.home.ts";
import { makeTool, projectDir } from "./toolbox.fixture.ts";

// The real chain: hook decision -> permit on disk -> CLI -> host socket -> confined run -> runs.jsonl.

const CLI = resolve(import.meta.dir, "../src/cli.ts");
const ctx = useTempHome();

test.skipIf(process.platform !== "darwin")("a hooked command runs the tool confined; a test is recorded and the next run accepted", async () => {
  const cwd = projectDir(ctx.home);
  mkdirSync(ctx.app, { recursive: true });
  writeFileSync(join(ctx.app, "policy.compiled.json"), JSON.stringify(makeSnapshot({ protect: "off", matrix: { main: {}, unknown: {} } })));
  makeTool("t1", { cwd });
  const env = { PATH: process.env.PATH ?? "", HOME: ctx.home, CLAUDE_MANAGER_HOME: ctx.app, CLAUDE_PROJECT_DIR: cwd, CLAUDE_MANAGER_NO_OS_NOTIFY: "1" };
  const host = toolboxHost({ log: () => {} });
  const server = serveHost({ handlers: host.handlers, log: () => {} });
  await server.ready;

  /** What a session does: the hook judges the Bash command, then the shell runs it. */
  async function bash(line: string, argv: string[]) {
    await runHookProc([process.execPath, CLI], env, JSON.stringify({ session_id: "s1", cwd, tool_name: "Bash", tool_input: { command: line } }));
    const proc = Bun.spawn([process.execPath, CLI, ...argv], { cwd, env, stdout: "pipe", stderr: "pipe" });
    const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
    return { stdout, stderr, code };
  }

  try {
    const first = await bash("claude-manager tools run t1 -- 'two words'", ["tools", "run", "t1", "--", "two words"]);
    expect([first.code, first.stderr]).toEqual([0, ""]);
    expect(first.stdout).toContain("\ntwo words\n");
    expect(readRuns("t1").map((r) => [r.phase, r.ok])).toEqual([["start", undefined], ["end", true]]);

    const tested = await bash("claude-manager tools test t1", ["tools", "test", "t1"]);
    expect([tested.code, tested.stderr]).toEqual([0, ""]);
    expect(readHistory("t1").events.map((e) => [e.event, e.ok])).toEqual([["created", undefined], ["tested", true]]);
    expect(historyProblem("t1")).toBeNull();

    const again = await bash("claude-manager tools run t1 -- again", ["tools", "run", "t1", "--", "again"]);
    expect([again.code, again.stderr]).toEqual([0, ""]);
  } finally {
    host.dispose();
    await host.settled();
    await server.stop();
  }
}, 60_000);
