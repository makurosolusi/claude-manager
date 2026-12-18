// One setup for CI and for local release checks: `bun scripts/ci.setup.ts`.
// Installs the root deps, then feedback-server's deps and its console bundle (the peers tests start the relay from
// feedback-server/src/app.ts, which imports `elysia` and the built console/dist/app.js). Idempotent: a second run only re-checks.
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "..");
const STEP_TIMEOUT_MS = 5 * 60_000;

interface Step { name: string; cwd: string; cmd: string[] }

/** The setup steps for the checkout at `root`, in order. */
export function setupSteps(root: string = ROOT): Step[] {
  const fb = join(root, "feedback-server");
  return [
    { name: "root deps", cwd: root, cmd: ["bun", "install", "--frozen-lockfile"] },
    { name: "feedback-server deps", cwd: fb, cmd: ["bun", "install", "--frozen-lockfile"] },
    { name: "feedback-server console bundle", cwd: fb, cmd: ["bun", "run", "build:console"] },
  ];
}

/** Runs every step, printing one line each with its time; returns the failing step's message or null. */
export async function runSetup(root: string = ROOT): Promise<string | null> {
  for (const s of setupSteps(root)) {
    const t = performance.now();
    const p = Bun.spawn(s.cmd, { cwd: s.cwd, stdout: "inherit", stderr: "inherit", stdin: "ignore", timeout: STEP_TIMEOUT_MS, killSignal: "SIGKILL" });
    const code = await p.exited;
    const secs = ((performance.now() - t) / 1000).toFixed(1);
    if (code !== 0) return `ci.setup: ${s.name} failed (${p.signalCode ?? `exit ${code}`}) after ${secs}s: ${s.cmd.join(" ")} in ${s.cwd}`;
    console.log(`ci.setup: ${s.name} ok (${secs}s)`);
  }
  return null;
}

if (import.meta.main) {
  const failure = await runSetup();
  if (failure) {
    console.error(failure);
    process.exit(1);
  }
}
