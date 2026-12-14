import { readdirSync, readFileSync } from "node:fs";

// test-only: processes a test left running under its temp HOME. Host children outlive the host by design (handoff), so
// a test that starts a real host or child must stop it; this finds the ones it didn't, by argv or environment.

export interface LeftProc {
  pid: number;
  pgid: number;
  command: string;
}

const errCode = (err: unknown) => (err as NodeJS.ErrnoException)?.code;

/** Every process (except this one and its own `ps`) whose argv or environment mentions `dir`. Windows: none. */
export function procsUnder(dir: string): LeftProc[] {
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
        if (cmd.includes(dir) || env.includes(dir)) out.push({ pid, pgid, command: cmd });
      } catch (err) {
        if (errCode(err) !== "ENOENT" && errCode(err) !== "EACCES" && errCode(err) !== "ESRCH") throw err; // gone, or not ours
      }
    }
    return out;
  }
  // macOS: -E appends the environment the process started with.
  const r = Bun.spawnSync(["ps", "-axEww", "-o", "pid=,pgid=,command="], { stdout: "pipe", stderr: "pipe" });
  if (r.exitCode !== 0) throw new Error(`ps exited ${r.exitCode}: ${r.stderr.toString().trim()}`);
  for (const line of r.stdout.toString().split("\n")) {
    const m = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line);
    if (!m || !m[3]!.includes(dir)) continue;
    const pid = Number(m[1]);
    if (pid === process.pid || pid === r.pid || m[3]!.startsWith("ps ")) continue;
    out.push({ pid, pgid: Number(m[2]), command: m[3]!.split(" HOME=")[0]!.slice(0, 200) });
  }
  return out;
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
  const found = procsUnder(dir);
  if (!found.length) return [];
  for (const p of found) signal(p, "SIGTERM");
  for (const end = Date.now() + graceMs; procsUnder(dir).length && Date.now() < end; ) await Bun.sleep(50);
  for (const p of procsUnder(dir)) signal(p, "SIGKILL");
  return found;
}
