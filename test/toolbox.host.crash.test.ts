import { expect, test } from "bun:test";
import { appendFileSync, existsSync,mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { runsText } from "../src/commands/tools.view.ts";
import { toolboxHost } from "../src/toolbox/toolbox.host.ts";
import { appendRun, makeRunDir, readRuns, runsDir, runsLog } from "../src/toolbox/toolbox.runs.ts";
import { useTempHome } from "./test.home.ts";
import { makeTool, permit, projectDir } from "./toolbox.fixture.ts";

// What the next host does about runs the last one left behind. Every process here is started by the test itself.

const ctx = useTempHome();
const HOST = resolve(import.meta.dir, "../src/toolbox/toolbox.host.ts");
const ends = () => readRuns().filter((l) => l.phase === "end");

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ESRCH") return false;
    throw new Error(`cannot ask about process ${pid}`, { cause: err });
  }
};

async function until<T>(what: string, ask: () => T | undefined | false): Promise<T> {
  for (let i = 0; i < 400; i++) {
    const got = ask();
    if (got) return got;
    await Bun.sleep(25);
  }
  throw new Error(`timed out waiting for ${what}`);
}

test.skipIf(process.platform !== "darwin")("a tool whose host was killed is ended by the next host, and nothing else is", async () => {
  const cwd = projectDir(ctx.home);
  makeTool("t1", { cwd, code: 'require("node:fs").writeFileSync("pid", `${process.pid}\\n`);\nsetInterval(() => {}, 1000);\n' });
  const argv = ["run", "t1", "--"];
  permit(argv, cwd);
  const script = join(ctx.home, "host.ts");
  writeFileSync(script, [
    `import { toolboxHost } from ${JSON.stringify(HOST)};`,
    `console.error(await toolboxHost({ log: console.error }).handlers["tools.run"](${JSON.stringify({ argv, cwd })}, { onClose: () => {} }));`,
  ].join("\n"));
  const env = { PATH: process.env.PATH ?? "", HOME: ctx.home, CLAUDE_MANAGER_HOME: ctx.app, TMPDIR: process.env.TMPDIR ?? "/tmp" };
  const first = Bun.spawn([process.execPath, script], { cwd, env, stdout: "ignore", stderr: "inherit" });
  const bystander = Bun.spawn(["/bin/sleep", "60"], { detached: true });
  try {
    const runId = await until("the run folder", () => existsSync(runsDir()) && readdirSync(runsDir())[0]);
    const pidFile = join(runsDir(), runId, "work", "pid");
    const pid = Number(await until("the tool", () => existsSync(pidFile) && readFileSync(pidFile, "utf8").endsWith("\n") && readFileSync(pidFile, "utf8")));
    expect(pid).toBeGreaterThan(1);
    first.kill("SIGKILL");
    await first.exited;
    expect(alive(pid)).toBe(true);
    const mark = readFileSync(join(runsDir(), runId, "mark"), "utf8");
    expect(existsSync(mark)).toBe(true);

    const next = toolboxHost({ log: () => {} });
    await next.settled();
    expect(alive(pid)).toBe(false);
    expect(alive(bystander.pid)).toBe(true);
    expect(ends()).toMatchObject([{ runId, id: "t1", ok: false, interrupted: true }]);
    expect(runsText()).toContain("interrupted: the host stopped before it ended");
    expect([existsSync(mark), existsSync(join(runsDir(), runId, "mark")), existsSync(join(runsDir(), runId, "tool"))]).toEqual([false, false, false]);
  } finally {
    first.kill("SIGKILL");
    bystander.kill("SIGKILL");
    await Promise.all([first.exited, bystander.exited]);
  }
}, 30_000);

test("damaged run folders and marks neither stop the boot nor keep a run open", async () => {
  // Only marks that name nothing on this computer: a real one would make a mistake here end other programs.
  const marks: Record<string, string | null> = { garbage: "\0{half", elsewhere: "/etc/passwd", gone: join(ctx.home, "cm-run-abcdef", "mark"), folder: null };
  for (const [runId, mark] of Object.entries(marks)) {
    const dir = makeRunDir(runId);
    mkdirSync(join(dir, "tool"));
    if (mark === null) mkdirSync(join(dir, "mark", "x"), { recursive: true });
    else writeFileSync(join(dir, "mark"), mark);
    appendRun({ at: "2026-12-25T00:00:00Z", runId, phase: "start", verb: "run", id: "t1", version: 1 });
  }
  writeFileSync(join(runsDir(), "a-file"), "x");
  appendFileSync(runsLog(), "null\n{half\n");
  const log: string[] = [];
  const began = performance.now();
  const host = toolboxHost({ log: (l) => void log.push(l) });
  expect(performance.now() - began).toBeLessThan(500);
  await host.settled();
  expect(ends().map((l) => [l.runId, l.interrupted]).sort()).toEqual(Object.keys(marks).sort().map((id) => [id, true]));
  for (const runId of Object.keys(marks)) {
    expect(readdirSync(join(runsDir(), runId))).toEqual([]);
    expect(log.join("\n")).toContain(`run ${runId}: its mark is gone or damaged`);
  }
  expect(existsSync("/etc/passwd")).toBe(true);
});

test("an open run without a folder is closed once; an ended one is left alone", async () => {
  const line = { at: "2026-12-25T00:00:00Z", id: "t1", version: 1 };
  for (const runId of ["open", "ended"]) appendRun({ ...line, runId, phase: "start", verb: "run" });
  appendRun({ ...line, runId: "ended", phase: "end", ok: true });
  for (let boot = 0; boot < 2; boot++) await toolboxHost({ log: () => {} }).settled();
  expect(ends().map((l) => [l.runId, l.interrupted])).toEqual([["ended", undefined], ["open", true]]);
});
