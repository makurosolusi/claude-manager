import { KILLABLE, type KillResult, type KillTarget, type ProcRow } from "../server/machine.types.ts";
import { scanProcesses } from "./process.context.ts";

/** A `startedAt` further than this from the fresh scan's means the pid was reused. */
export const STARTED_AT_TOLERANCE_MS = 3000;
/** SIGKILL follows SIGTERM after this long, and only for a process with the same fingerprint. */
export const KILL_GRACE_MS = 3000;
const INIT_PID = 1;

/** Injectable pieces so tests never signal a real process they didn't spawn. */
export interface KillOpts {
  scan?: () => Promise<ProcRow[]>;
  signal?: (pid: number, sig: "SIGTERM" | "SIGKILL") => void;
  sleep?: (ms: number) => Promise<void>;
  log?: (line: string) => void;
}

const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));
const isEsrch = (err: unknown) => (err as NodeJS.ErrnoException)?.code === "ESRCH";
const sameStart = (a: string, b: string) => Math.abs(Date.parse(a) - Date.parse(b)) <= STARTED_AT_TOLERANCE_MS;
/** The same process still holds the pid: same class and the same start time. */
const samePrint = (a: ProcRow, b: ProcRow | undefined) => !!b && b.cls === a.cls && sameStart(a.startedAt, b.startedAt);

/** Why `t` may not be signalled given its fresh row; null when it may. */
function refusal(t: KillTarget, row: ProcRow): string | null {
  if (!row.killable || !KILLABLE.includes(row.cls)) return `pid ${t.pid} is ${row.cls} and can't be stopped here: ${row.why}`;
  if (Number.isNaN(Date.parse(t.startedAt)) || !sameStart(t.startedAt, row.startedAt)) {
    return `pid ${t.pid} now belongs to a process started at ${row.startedAt}, not ${t.startedAt}; reload the list`;
  }
  return null;
}

/**
 * Stops processes the page listed (PLAN/18 §6 Kill): a fresh scan, refuse unless KILLABLE with a matching startedAt,
 * SIGTERM to the pid (never a group), then after KILL_GRACE_MS a SIGKILL only where the same fingerprint still holds.
 */
export async function killTargets(targets: KillTarget[], opts: KillOpts = {}): Promise<KillResult[]> {
  const { scan = () => scanProcesses(), signal = (pid, sig) => process.kill(pid, sig), sleep = Bun.sleep, log = console.info } = opts;
  let rows: ProcRow[];
  try {
    rows = await scan();
  } catch (err) {
    return targets.map((t) => ({ pid: t.pid, outcome: "refused", message: `could not re-scan processes: ${msg(err)}` }));
  }
  const byPid = new Map(rows.map((r) => [r.pid, r]));
  const results = new Map<number, KillResult>();
  const sent: ProcRow[] = [];
  const seen = new Set<number>();
  for (const t of targets) {
    if (seen.has(t.pid)) continue;
    seen.add(t.pid);
    // A pid of 0, 1 or below would signal a process group or init; never valid here.
    if (!Number.isInteger(t.pid) || t.pid <= INIT_PID || t.pid === process.pid) {
      results.set(t.pid, { pid: t.pid, outcome: "refused", message: `pid ${t.pid} is not a process this page can stop` });
      continue;
    }
    const row = byPid.get(t.pid);
    if (!row) {
      results.set(t.pid, { pid: t.pid, outcome: "gone", message: `pid ${t.pid} is not running` });
      continue;
    }
    const why = refusal(t, row);
    if (why) {
      results.set(t.pid, { pid: t.pid, outcome: "refused", message: why });
      continue;
    }
    try {
      signal(t.pid, "SIGTERM");
      sent.push(row);
      log(`machine: stopped pid ${t.pid} (${row.cls})`);
    } catch (err) {
      results.set(t.pid, isEsrch(err) ? { pid: t.pid, outcome: "gone", message: `pid ${t.pid} exited before it was signalled` }
        : { pid: t.pid, outcome: "refused", message: `SIGTERM to pid ${t.pid} failed: ${msg(err)}` });
    }
  }
  if (sent.length) await finish(sent, results, { scan, signal, sleep, log });
  return [...seen].map((pid) => results.get(pid)!);
}

/** After the grace period, SIGKILL what still runs with the same fingerprint; the rest stopped on SIGTERM. */
async function finish(sent: ProcRow[], results: Map<number, KillResult>, o: Required<KillOpts>): Promise<void> {
  await o.sleep(KILL_GRACE_MS);
  let fresh: Map<number, ProcRow>;
  try {
    fresh = new Map((await o.scan()).map((r) => [r.pid, r]));
  } catch (err) {
    for (const r of sent) results.set(r.pid, { pid: r.pid, outcome: "stopped", message: `sent SIGTERM; could not check it exited (${msg(err)})` });
    return;
  }
  for (const r of sent) {
    if (!samePrint(r, fresh.get(r.pid))) {
      results.set(r.pid, { pid: r.pid, outcome: "stopped", message: `pid ${r.pid} stopped on SIGTERM` });
      continue;
    }
    try {
      o.signal(r.pid, "SIGKILL");
      o.log(`machine: killed pid ${r.pid} (${r.cls})`);
      results.set(r.pid, { pid: r.pid, outcome: "killed", message: `pid ${r.pid} ignored SIGTERM and was killed` });
    } catch (err) {
      results.set(r.pid, isEsrch(err) ? { pid: r.pid, outcome: "stopped", message: `pid ${r.pid} stopped on SIGTERM` }
        : { pid: r.pid, outcome: "refused", message: `SIGKILL to pid ${r.pid} failed: ${msg(err)}` });
    }
  }
}
