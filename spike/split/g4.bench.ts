// SPIKE: do not merge
// G4/G5: hook latency (split vs compiled) and the atomic current.js flip, in a temp HOME.
// usage: bun spike/split/g4.bench.ts <workdir> <pinned-bun> <compiled-exe|-> [runs=200] [flip]
import { copyFileSync, cpSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { wrapHook } from "../../src/install/hook.command.form.ts";
import { installApp, pointCurrent, SPLIT_FLAGS } from "./split.stub.ts";

// test-only: same shape as test/hook.fixture.ts makeSnapshot (inlined: that file imports bun:test helpers).
const makeSnapshot = () => ({
  version: 3, compiledBy: "test", configSha: "test", protect: "ask", matrix: { main: {}, unknown: {}, coder: { edit: "allow", web: "ask", shell: "deny", secrets: "deny" } },
  testCommands: ["bun test"], delegate: { caps: ["push", "delete", "secrets"], maxTtlMin: 120 },
});

const [work, bun, compiled, runsArg = "200", mode = "lat"] = Bun.argv.slice(2);
if (!work || !bun || !compiled) throw new Error("usage: g4.bench.ts <workdir> <bun> <compiled-exe|-> [runs] [lat|flip|first]");
const RUNS = Number(runsArg);
const win = process.platform === "win32";
const home = join(work, "home");
const project = join(work, "project");
const appHome = join(home, ".claude-manager");
for (const d of [appHome, project, join(work, "runtime")]) mkdirSync(d, { recursive: true });
writeFileSync(join(appHome, "policy.compiled.json"), JSON.stringify(makeSnapshot()));
const env: Record<string, string> = {
  PATH: process.env.PATH ?? "", HOME: home, USERPROFILE: home, CLAUDE_MANAGER_HOME: appHome, CLAUDE_CONFIG_DIR: join(home, ".claude"), CLAUDE_PROJECT_DIR: project,
  ...(win ? { SystemRoot: process.env.SystemRoot ?? "C:\\Windows" } : {}),
};
// Same payload as test/hook.perf.test.ts: an allowed Edit (the hot path), plus the heartbeat write it implies.
const stdin = Buffer.from(JSON.stringify({ session_id: "s", agent_id: "a", agent_type: "coder", tool_name: "Edit", tool_input: { file_path: join(project, "a.ts") }, cwd: project }));

/** One hook run as Claude Code would spawn it; returns ms, exit code and the permission decision. */
function once(h: { command: string; args: string[] }) {
  const t0 = performance.now();
  const r = Bun.spawnSync([h.command, ...h.args], { cwd: project, env, stdin, stdout: "pipe", stderr: "pipe", timeout: 30_000 });
  const ms = performance.now() - t0;
  let decision = "none";
  try {
    decision = JSON.parse(r.stdout.toString()).hookSpecificOutput.permissionDecision;
  } catch {
    // not JSON
  }
  return { ms, code: r.exitCode, decision, stderr: r.stderr.toString() };
}
const pct = (xs: number[], p: number) => [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.ceil(xs.length * p) - 1)]!;
const stats = (xs: number[]) => `p50=${pct(xs, 0.5).toFixed(1)}ms p95=${pct(xs, 0.95).toFixed(1)}ms min=${Math.min(...xs).toFixed(1)} max=${Math.max(...xs).toFixed(1)} n=${xs.length}`;

const build = join(work, "build");
const appDir = join(work, "app");
const exe = join(work, "runtime", win ? "bun.exe" : "bun");
if (mode !== "first") {
  // SPIKE_PREBUILT: a bundle built elsewhere (the Windows PC has no node_modules to build from).
  const src = process.env.SPIKE_PREBUILT ?? build;
  if (!process.env.SPIKE_PREBUILT) await (await import("./split.lib.ts")).buildApp(build);
  installApp(appDir, "v1", src);
  copyFileSync(bun, exe);
}
const splitCmd = wrapHook(exe, [...SPLIT_FLAGS, join(appDir, "current.js"), "hook", "pre-tool-use"]);

if (mode === "lat") {
  const cmds: [string, { command: string; args: string[] }][] = [["split", splitCmd]];
  if (compiled !== "-") cmds.push(["compiled", wrapHook(compiled, ["hook", "pre-tool-use"])]);
  const times: Record<string, number[]> = {};
  for (const [name, h] of cmds) {
    for (let i = 0; i < 5; i++) once(h); // warm the file cache
    times[name] = [];
  }
  // Interleaved, so machine noise hits both equally.
  for (let i = 0; i < RUNS; i++) {
    for (const [name, h] of cmds) {
      const r = once(h);
      if (r.decision !== "allow") throw new Error(`${name} run ${i}: code ${r.code} decision ${r.decision} ${r.stderr.slice(0, 200)}`);
      times[name]!.push(r.ms);
    }
  }
  for (const [name] of cmds) console.log(`G4 ${name.padEnd(8)} ${stats(times[name]!)}`);
  if (times.compiled) console.log(`G4 split/compiled p50 ratio ${(pct(times.split!, 0.5) / pct(times.compiled, 0.5)).toFixed(2)}, p95 ratio ${(pct(times.split!, 0.95) / pct(times.compiled, 0.95)).toFixed(2)}`);
} else if (mode === "flip") {
  // v2 is a copy of v1 whose version differs only in its folder name; current.js is switched 20 times while 500 hooks run.
  cpSync(process.env.SPIKE_PREBUILT ?? build, join(appDir, "v2"), { recursive: true });
  const FLIPS = 20;
  let failures = 0;
  const times: number[] = [];
  const failureNotes: string[] = [];
  let flips = 0;
  const every = Math.floor(RUNS / FLIPS);
  for (let i = 0; i < RUNS; i++) {
    if (i % every === 0 && flips < FLIPS) {
      flips++;
      pointCurrent(appDir, flips % 2 ? "v2" : "v1");
    }
    const r = once(splitCmd);
    times.push(r.ms);
    if (r.decision !== "allow" || r.code !== 0) {
      failures++;
      if (failureNotes.length < 5) failureNotes.push(`run ${i}: code=${r.code} ${r.stderr.trim().slice(0, 160)}`);
    }
  }
  console.log(`G5 ${RUNS} hook runs, ${flips} flips (rename over current.js): failures=${failures} ${stats(times)}`);
  for (const n of failureNotes) console.log(`G5 failure ${n}`);
  // Hard case: a flip racing with a running hook (flip from a second process while hooks spawn back to back).
  const flipper = Bun.spawn([process.execPath, "-e", `const {pointCurrent}=require(${JSON.stringify(join(import.meta.dir, "split.stub.ts"))});let i=0;const end=Date.now()+${Math.round(RUNS * 1.2 * 30)};while(Date.now()<end){pointCurrent(${JSON.stringify(appDir)},i++%2?"v1":"v2")}`], { stdout: "ignore", stderr: "pipe" });
  let racy = 0;
  const racyNotes: string[] = [];
  const RACY_RUNS = Math.min(RUNS, 200);
  for (let i = 0; i < RACY_RUNS; i++) {
    const r = once(splitCmd);
    if (r.decision !== "allow" || r.code !== 0) {
      racy++;
      if (racyNotes.length < 5) racyNotes.push(`run ${i}: code=${r.code} ${r.stderr.trim().slice(0, 160)}`);
    }
  }
  flipper.kill(9);
  console.log(`G5b ${RACY_RUNS} hook runs against a tight flip loop in another process: failures=${racy}`);
  for (const n of racyNotes) console.log(`G5b failure ${n}`);
} else if (mode === "first") {
  // First hook run after a fresh runtime extract: a new copy of bun(.exe) (unscanned by Defender) runs once, timed.
  const fresh = join(work, `fresh-${Date.now()}`);
  mkdirSync(fresh, { recursive: true });
  const freshExe = join(fresh, win ? "bun.exe" : "bun");
  copyFileSync(bun, freshExe);
  const h = wrapHook(freshExe, [...SPLIT_FLAGS, join(appDir, "current.js"), "hook", "pre-tool-use"]);
  const a = once(h);
  const b = once(h);
  const c = once(h);
  console.log(`G5c first run after fresh runtime copy: ${a.ms.toFixed(0)} ms (code ${a.code}, ${a.decision}); second ${b.ms.toFixed(0)} ms; third ${c.ms.toFixed(0)} ms`);
  rmSync(fresh, { recursive: true, force: true });
}
