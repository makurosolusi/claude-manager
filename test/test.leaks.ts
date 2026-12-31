import { readdirSync, readFileSync } from "node:fs";
import { commandSummary } from "../src/policy/secret.redact.ts";

// test-only: processes a test left running under its temp HOME. Host children outlive the host by design (handoff), so
// a test that starts a real host or child must stop it; this finds the ones it didn't, by argv or environment.

export interface LeftProc {
  pid: number;
  pgid: number;
  /** For the failure message: argv only, never the environment (it holds tokens), secrets redacted, cut. */
  command: string;
}

const COMMAND_MAX = 200;

const errCode = (err: unknown) => (err as NodeJS.ErrnoException)?.code;

// Bun 1.4.2's spawnSync can miss its child's exit and spin forever (seen in full runs: `ps` gone or a zombie, bun at 100%
// CPU in spawnSync, its `timeout` never firing). The guard used to run a sync `ps` at every temp-HOME cleanup (~4000 per
// run), which made that rare hang hit almost every full run. So the guard spawns `ps` async, and only when this process
// spawned anything since the HOME was made: a process can only be left under a HOME by a spawn.
const realSpawn = Bun.spawn;
let spawns = 0;
for (const k of ["spawn", "spawnSync"] as const) {
  const orig = Bun[k] as (...a: unknown[]) => unknown;
  (Bun as unknown as Record<string, unknown>)[k] = (...a: unknown[]) => (spawns++, orig.apply(Bun, a));
}
/** How many processes this test process has spawned so far (Bun.spawn / Bun.spawnSync; the guard's own `ps` excluded). */
export const spawnCount = (): number => spawns;

/** Every process (except this one and its own `ps`) whose argv or environment mentions `dir`. Windows: none. */
export async function procsUnder(dir: string): Promise<LeftProc[]> {
  if (!dir || process.platform === "win32") return [];
  const out: LeftProc[] = [];
  if (process.platform === "linux") {
    for (const name of readdirSync("/proc").filter((n) => /^\d+$/.test(n))) {
      const pid = Number(name);
      if (pid === process.pid) continue;
      try {
        const cmd = readFileSync(`/proc/${pid}/cmdline`, "utf8").replaceAll("\0", " ").trim();
        const env = readFileSync(`/proc/${pid}/environ`, "utf8");
        const pgid = Number(readFileSync(`/proc/${pid}/stat`, "utf8").split(") ")[1]!.split(" ")[2]);
        if (cmd.includes(dir) || env.includes(dir)) out.push({ pid, pgid, command: commandSummary(cmd, COMMAND_MAX) });
      } catch (err) {
        if (errCode(err) !== "ENOENT" && errCode(err) !== "EACCES" && errCode(err) !== "ESRCH") throw err; // gone, or not ours
      }
    }
    return out;
  }
  // macOS: -E appends the environment the process started with. Match on that, but report from a listing without it.
  const found = (await ps("-axEww")).filter((p) => p.command.includes(dir) && !p.command.startsWith("ps "));
  if (!found.length) return [];
  const argv = new Map((await ps("-axww")).filter((p) => p.command !== "<defunct>").map((p) => [p.pid, p.command]));
  // One missing from the second listing, or already dead there and only not collected yet, ended by itself in between: nothing was left running.
  return found.flatMap((p) => (argv.has(p.pid) ? [{ ...p, command: commandSummary(argv.get(p.pid)!, COMMAND_MAX) }] : []));
}

/** Every process as `ps` lists it, without this one and the `ps` itself. */
async function ps(flags: string): Promise<LeftProc[]> {
  const r = realSpawn(["ps", flags, "-o", "pid=,pgid=,command="], { stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr, code] = await Promise.all([new Response(r.stdout).text(), new Response(r.stderr).text(), r.exited]);
  if (code !== 0) throw new Error(`ps exited ${code}: ${stderr.trim()}`);
  return stdout.split("\n").flatMap((line) => {
    const m = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line);
    const pid = Number(m?.[1]);
    return m && pid !== process.pid && pid !== r.pid ? [{ pid, pgid: Number(m[2]), command: m[3]! }] : [];
  });
}

const signal = (p: LeftProc, sig: NodeJS.Signals) => {
  try {
    // A group leader (a detached child) takes its whole group; never a group this test process belongs to.
    if (p.pgid === p.pid && p.pgid !== process.pid) process.kill(-p.pgid, sig);
    else process.kill(p.pid, sig);
  } catch (err) {
    if (errCode(err) !== "ESRCH") throw err;
  }
};

/**
 * Stops whatever still runs under `dir` (SIGTERM, then SIGKILL after `graceMs`) and returns what it found, so the caller
 * can fail the suite: a leftover is a test that did not stop what it started.
 */
export async function reapUnder(dir: string, graceMs = 2000): Promise<LeftProc[]> {
  const found = await procsUnder(dir);
  if (!found.length) return [];
  for (const p of found) signal(p, "SIGTERM");
  for (const end = Date.now() + graceMs; (await procsUnder(dir)).length && Date.now() < end; ) await Bun.sleep(50);
  for (const p of await procsUnder(dir)) signal(p, "SIGKILL");
  return found;
}
