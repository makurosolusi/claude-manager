// Local pre-release check: `bun scripts/release.preflight.ts`.
// Clones HEAD into a fresh temp dir (so nothing local - node_modules, an old console bundle, uncommitted files - can hide a
// CI failure), then runs the same setup, typecheck, build and feedback-server-touching tests CI runs, and prints PASS/FAIL with timings.
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const REPO = resolve(import.meta.dir, "..");
const STEP_TIMEOUT_MS = 10 * 60_000;

interface Result { name: string; ok: boolean; secs: number }

async function run(name: string, cmd: string[], cwd: string, results: Result[]): Promise<boolean> {
  const t = performance.now();
  console.log(`\n== preflight: ${name}: ${cmd.join(" ")}`);
  const p = Bun.spawn(cmd, { cwd, stdout: "inherit", stderr: "inherit", stdin: "ignore", timeout: STEP_TIMEOUT_MS, killSignal: "SIGKILL" });
  const ok = (await p.exited) === 0 && !p.signalCode;
  results.push({ name, ok, secs: (performance.now() - t) / 1000 });
  return ok;
}

/** The peers tests start feedback-server's relay in-process, so they are the ones that break when its setup is missing. */
export function relayTestFiles(dir: string): string[] {
  const test = join(dir, "test");
  return readdirSync(test).filter((f) => /^peers\..*\.test\.tsx?$/.test(f)).sort().map((f) => join("test", f));
}

/** Runs the whole check against a clone of HEAD; true when every step passed. The clone is removed on a pass and kept (path printed) on a fail. */
export async function runPreflight(repo: string = REPO): Promise<boolean> {
  const results: Result[] = [];
  const start = performance.now();
  const dir = mkdtempSync(join(tmpdir(), "cm-preflight-"));
  const clone = join(dir, "repo");
  const git = (args: string[], cwd: string, name: string) => run(name, ["git", ...args], cwd, results);
  const steps: (() => Promise<boolean>)[] = [
    async () => (await run("init clone", ["git", "init", "--quiet", clone], dir, results)),
    () => git(["fetch", "--quiet", "--no-tags", repo, "HEAD"], clone, "fetch HEAD"),
    () => git(["checkout", "--quiet", "--detach", "FETCH_HEAD"], clone, "checkout HEAD"),
    () => run("ci.setup", ["bun", "scripts/ci.setup.ts"], clone, results),
    () => run("typecheck", ["bun", "run", "typecheck"], clone, results),
    () => run("build", ["bun", "run", "build"], clone, results),
    () => run("peers tests", ["bun", "test", ...relayTestFiles(clone)], clone, results),
  ];
  let pass = true;
  for (const step of steps) {
    if (!(await step())) { pass = false; break; }
  }
  console.log("\nPreflight summary");
  for (const r of results) console.log(`  ${r.ok ? "PASS" : "FAIL"}  ${r.name.padEnd(14)} ${r.secs.toFixed(1)}s`);
  console.log(`${pass ? "PASS" : "FAIL"} preflight in ${((performance.now() - start) / 1000).toFixed(1)}s`);
  if (pass && existsSync(dir)) rmSync(dir, { recursive: true, force: true });
  else if (!pass) console.log(`clone kept for inspection: ${clone}`);
  return pass;
}

if (import.meta.main) process.exit((await runPreflight()) ? 0 : 1);
