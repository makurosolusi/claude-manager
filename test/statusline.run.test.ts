import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { buildBinary } from "../scripts/build.ts";
import { isPrivacy, setPrivacy } from "../src/server/privacy.state.ts";
import { FALLBACK } from "../src/statusline/statusline.render.ts";
import { hookEnv } from "./hook.fixture.ts";
import { exeSuffix } from "../src/install/live.binary.ts";
import { projectKeyOf } from "../src/host/pins.ts";
import { posixOnly } from "./test.platform.ts";

// The compiled binary as Claude Code runs it.
const RUNS = 40;
const STRICT = process.env.CM_PERF_STRICT === "1";
/** The budget; the sanity bound only catches a real regression on a loaded machine. */
const P95_LIMIT_MS = STRICT ? 100 : 250;
let e: ReturnType<typeof hookEnv>;
let bin: string;
// Absolute on this machine: on Windows "/w/shop" resolves against the current drive, which differs between this process
// and the binary it spawns.
const SHOP = resolve("/w/shop");
const INPUT = { session_id: "s1", model: { display_name: "Opus" }, workspace: { project_dir: SHOP }, context_window: { used_percentage: 12 } };

async function run(stdin: string | "pipe", env: Record<string, string> = {}, command = [bin, "statusline"]) {
  const proc = Bun.spawn(command, { env: { ...e.env, COLUMNS: "160", ...env }, cwd: e.project, stdin: stdin === "pipe" ? "pipe" : new Blob([stdin]), stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  return { out, err, code };
}
/** Every file under the app dir, to see that nothing was written. */
const tree = () => readdirSync(e.app, { recursive: true }).map(String).sort();
const put = (rel: string, v: unknown) => {
  mkdirSync(join(e.app, rel, ".."), { recursive: true });
  writeFileSync(join(e.app, rel), typeof v === "string" ? v : JSON.stringify(v));
};

beforeAll(async () => {
  e = hookEnv();
  bin = join(e.root, `claude-manager${exeSuffix()}`); // Bun adds .exe on Windows
  await buildBinary(bin);
}, 180_000);
// Tests share one build, never each other's files: they must pass in any order.
beforeEach(() => { rmSync(e.app, { recursive: true, force: true }); mkdirSync(e.app, { recursive: true }); });
afterAll(() => e?.cleanup());

test("bad input: one plain line, exit 0, nothing on stderr", async () => {
  for (const bad of ["", "{", "null", "[]", "3", '"x"', "{}", '{"model":null}', "x".repeat(2_000_000)]) {
    expect(await run(bad)).toEqual({ out: `${FALLBACK}\n`, err: "", code: 0 });
  }
  const t = performance.now();
  expect(await run("pipe")).toEqual({ out: `${FALLBACK}\n`, err: "", code: 0 }); // stdin that never ends
  expect(performance.now() - t).toBeLessThan(5000);
}, 60_000);

test("reads the small files, shows only what is true, writes nothing", async () => {
  expect((await run(JSON.stringify(INPUT))).out).toBe("Opus · shop\nContext 12% █░░░░░░░░░\n");
  const until = new Date(Date.now() + 3600_000).toISOString();
  put("config.json", { statusLine: { mode: "standard" }, policy: { sleep: { until } }, dashboardPort: 5999 });
  put("policy-requests.json", { version: 1, requests: [{ status: "pending" }, { status: "answered" }, { status: "pending" }, null] });
  put("heartbeat/s1/a.json", { v: 1, ts: Date.now(), ev: "tool", type: "coder" });
  put("heartbeat/s1/b.json", { v: 1, ts: Date.now(), ev: "stop", type: "coder" });
  put("heartbeat/s1/_context.json", { size: 1 });
  put("heartbeat/s1/torn.json", "{");
  put("run/dashboards/1.json", { pid: process.pid, port: 5999, startedAt: "x", agentSession: null });
  put("run/dashboards/2.json", "junk");
  put(`brain/${projectKeyOf(SHOP)}/meta.json`, { lastCheckpointAt: new Date(Date.now() - 1000).toISOString() });
  const before = tree();
  const r = await run(JSON.stringify(INPUT));
  expect(Bun.stripANSI(r.out)).toMatch(/^Opus · shop · Sleep until \d\d:\d\d\nContext 12% █░+ · 1 worker · 2 need you · Notes saved\n$/);
  expect(r.out).toContain("\x1b]8;;http://127.0.0.1:5999/#/managers/needs-you\x07");
  expect((await run(JSON.stringify(INPUT), { NO_COLOR: "1" })).out).not.toContain("\x1b[");
  expect(tree()).toEqual(before);
  put("run/dashboards/1.json", { pid: process.pid, port: 5999, startedAt: "x", agentSession: null, privacy: true });
  expect((await run(JSON.stringify(INPUT))).out).not.toContain("shop");
  put("run/dashboards/1.json", { pid: 999_999, port: 5999, startedAt: "x", agentSession: null });
  expect((await run(JSON.stringify(INPUT))).out).not.toContain("]8;;");
  put("config.json", { statusLine: { mode: "minimal" }, dashboardPrivacy: true });
  expect(Bun.stripANSI((await run(JSON.stringify(INPUT))).out)).toBe("Opus · Context 12% · 2 need you\n");
  for (const f of ["config.json", "policy-requests.json"]) put(f, "{broken");
  expect((await run(JSON.stringify(INPUT))).out).toStartWith("Opus · shop\n");
}, 60_000);

// The /usr/bin/env form through /bin/sh; Windows wraps it in cmd.exe (hook.command.form.test.ts).
posixOnly("the /usr/bin/env command line").test("the installed command line runs through a shell, in a path with spaces and quotes", async () => {
  const proc = Bun.spawnSync(["bun", "-e", `const m = await import(${JSON.stringify(join(import.meta.dir, "../src/statusline/statusline.service.ts"))}); console.log(m.ownStatusLine("/x y/o'k/claude-manager").command)`], { env: { ...e.env, CLAUDE_MANAGER_HOME: join(e.root, "none") }, cwd: e.project });
  expect(proc.stdout.toString().trim()).toBe(`/usr/bin/env -u BUN_BE_BUN -u BUN_OPTIONS '/x y/o'\\''k/claude-manager' statusline`);
  expect((await run(JSON.stringify(INPUT), {}, ["/bin/sh", "-c", `/usr/bin/env -u BUN_BE_BUN '${bin}' statusline`])).out).toContain("Opus");
});

test("a manager session shows its division and team in the compiled binary, as it does from source", async () => {
  const add = await run("", {}, [bin, "divisions", "add", "frontend", "--template", "frontend"]);
  expect(add.code).toBe(0);
  const input = JSON.stringify({ agent: { name: "frontend-manager" }, model: { display_name: "Opus" }, workspace: { current_dir: e.project } });
  const out = Bun.stripANSI((await run(input, { NO_COLOR: "1" })).out);
  expect(out).toContain("Frontend (6 agents)");
  expect(out).toContain("Team: architect, coder, tester, reviewer, writer, Explore");
}, 60_000);

test("the dashboard records its privacy switch where the status line reads it", async () => {
  const { registerDashboard, recordPrivacy, listDashboards, unregisterDashboard } = await import("../src/server/dashboard.registry.ts");
  const saved = process.env.CLAUDE_MANAGER_HOME;
  const was = isPrivacy();
  process.env.CLAUDE_MANAGER_HOME = join(e.root, "reg");
  try {
    setPrivacy(false);
    recordPrivacy(true);
    expect(listDashboards()).toEqual([]);
    registerDashboard(5999);
    recordPrivacy(true);
    expect(listDashboards()[0]!.privacy).toBe(true);
    setPrivacy(true);
    expect(registerDashboard(5999).privacy).toBe(true);
    unregisterDashboard();
  } finally {
    setPrivacy(was);
    if (saved === undefined) delete process.env.CLAUDE_MANAGER_HOME;
    else process.env.CLAUDE_MANAGER_HOME = saved;
  }
});

test(`p95 <= ${P95_LIMIT_MS} ms on the compiled binary, with every fact present`, async () => {
  put("config.json", { statusLine: { mode: "standard" } });
  for (let i = 0; i < 50; i++) put(`heartbeat/s1/w${i}.json`, { v: 1, ts: Date.now(), ev: "tool", type: "coder" });
  await run(JSON.stringify(INPUT));
  const times: number[] = [];
  for (let i = 0; i < RUNS; i++) {
    const t = performance.now();
    const r = await run(JSON.stringify(INPUT));
    times.push(performance.now() - t);
    expect(r.code).toBe(0);
  }
  times.sort((a, b) => a - b);
  const p = (q: number) => times[Math.ceil(RUNS * q) - 1]!;
  console.log(`statusline perf: p50=${p(0.5).toFixed(1)}ms p95=${p(0.95).toFixed(1)}ms over ${RUNS} runs (asserting ${P95_LIMIT_MS}ms${STRICT ? ", strict" : ""})`);
  expect(p(0.95)).toBeLessThanOrEqual(P95_LIMIT_MS);
}, 60_000);
