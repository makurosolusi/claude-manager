// Fails a test that leaves an agent-browser process behind: only pids this rig recorded, only while their command line is under the rig's own temp home.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const PID_FILE_RE = /\.pid$/;
const SIGTERM_WAIT_MS = 200;

const commandOf = (pid: number): string => Bun.spawnSync(["ps", "-p", String(pid), "-o", "command="], { stdout: "pipe", stderr: "ignore" }).stdout.toString();

/** The pids named by the `*.pid` files of agent-browser's runtime dir (one per daemon). */
export function recordedPids(runDir: string): number[] {
  if (!existsSync(runDir)) return [];
  return readdirSync(runDir).filter((f) => PID_FILE_RE.test(f))
    .map((f) => Number.parseInt(readFileSync(join(runDir, f), "utf8").trim(), 10)).filter((p) => Number.isInteger(p) && p > 0);
}

/** The recorded pids that still run an agent-browser command line under `home` (a reused pid with any other command line is not ours). */
export const leakedUnder = (home: string, pids: readonly number[]): number[] =>
  pids.filter((pid) => { const cmd = commandOf(pid); return cmd.includes("agent-browser") && cmd.includes(home); });

/** Stops the leaked pids by their exact number (SIGTERM, then SIGKILL) and throws one error naming them, so the test that left them fails. */
export function failOnLeak(home: string, pids: readonly number[]): void {
  const leaked = leakedUnder(home, pids);
  if (!leaked.length) return;
  for (const pid of leaked) { try { process.kill(pid, "SIGTERM"); } catch { /* already gone */ } }
  Bun.sleepSync(SIGTERM_WAIT_MS);
  for (const pid of leakedUnder(home, leaked)) { try { process.kill(pid, "SIGKILL"); } catch { /* already gone */ } }
  throw new Error(`test left agent-browser running under its temp home (pids ${leaked.join(", ")}): close the session by its id in afterAll/afterEach`);
}
