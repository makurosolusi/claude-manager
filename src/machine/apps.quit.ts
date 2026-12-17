import type { AppQuitResult, AppQuitTarget } from "../server/machine.types.ts";
import { groupApps } from "./apps.group.ts";
import { parseFront, parseLsappinfoList, type LsApp } from "./apps.parse.ts";
import { protectedReason } from "./apps.protect.ts";
import { auditQuit, type QuitWho } from "./apps.quit.audit.ts";
import { STARTED_AT_TOLERANCE_MS } from "./process.kill.ts";
import { listPsRows, type PsRow, type RowsResult } from "./process.scan.ts";
import { spawnRunner, type Runner } from "./system.stats.ts";

/** After a quit, the app gets this long before it counts as having ignored it (and Force quit is offered). */
export const QUIT_WAIT_MS = 10_000;
/** An ignored quit stays on record for this long; after that Force quit needs a new quit first. */
export const PENDING_MS = 10 * 60_000;
const INIT_PID = 1;
const MODES = ["show", "quit", "force"] as const;

/** Injectable pieces: tests never signal a real process or open a real app. */
export interface QuitOpts {
  run?: Runner;
  rows?: () => Promise<RowsResult>;
  signal?: (pid: number, sig: "SIGTERM" | "SIGKILL") => void;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  platform?: string;
  selfPids?: readonly number[];
  who?: QuitWho;
}

// A quit that was ignored: asn:pid:bundleId -> when. In memory only, so a host restart forgets it (Force quit then needs a new quit).
const pending = new Map<string, number>();
const keyOf = (t: Pick<AppQuitTarget, "asn" | "pid" | "bundleId">) => `${t.asn}:${t.pid}:${t.bundleId}`;
/** Forgets every ignored quit (tests only). */
export const resetPendingQuits = () => pending.clear();

const refuse = (message: string): AppQuitResult => ({ outcome: "refused", message });
const isEsrch = (err: unknown) => (err as NodeJS.ErrnoException)?.code === "ESRCH";
const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));

interface Fresh { app: LsApp; rows: PsRow[]; apps: LsApp[]; frontAsn: string | null; startedAt: number }

/** A fresh look at the target: the same asn, bundle id and pid in lsappinfo, an executable that still matches, and the same start time. Else the reason it isn't the app the owner saw. */
async function lookup(t: AppQuitTarget, o: Required<Pick<QuitOpts, "run" | "rows" | "now">>): Promise<Fresh | string> {
  const [list, front, ps] = await Promise.all([o.run(["lsappinfo", "list"]), o.run(["lsappinfo", "front"]), o.rows()]);
  if (ps.error || !ps.rows.length) return "could not re-scan processes; reload the list";
  const apps = parseLsappinfoList(list);
  const app = apps.find((a) => a.pid === t.pid && a.asn === t.asn.toLowerCase() && a.bundleId === t.bundleId);
  if (!app) return "that app is not running as listed; reload the list";
  const main = ps.rows.find((r) => r.pid === t.pid);
  if (!main || !main.command.startsWith(app.execPath)) return "the program behind that pid changed; reload the list";
  const startedAt = o.now() - main.ageSec * 1000;
  if (Number.isNaN(Date.parse(t.startedAt)) || Math.abs(Date.parse(t.startedAt) - startedAt) > STARTED_AT_TOLERANCE_MS) return "that pid now belongs to a process started at another time; reload the list";
  return { app, rows: ps.rows, apps, frontAsn: parseFront(front), startedAt };
}

/** Shows, quits or force quits the app `t` names, and audits the attempt (refusals too). Never throws. */
export async function quitApp(t: AppQuitTarget, opts: QuitOpts = {}): Promise<AppQuitResult> {
  const result = await attempt(t, opts).catch((err: unknown) => refuse(`could not check the app: ${msg(err)}`));
  const warn = auditQuit(opts.who ?? { agent: false, id: null }, String(t.mode), t.bundleId, t.pid, result.outcome);
  if (warn) console.warn(`machine: ${warn}`);
  return result;
}

async function attempt(t: AppQuitTarget, opts: QuitOpts): Promise<AppQuitResult> {
  if ((opts.platform ?? process.platform) !== "darwin") return refuse("closing apps works on macOS only");
  if (!MODES.includes(t.mode) || t.confirm !== true) return refuse("not confirmed");
  if (!Number.isInteger(t.pid) || t.pid <= INIT_PID || t.pid === process.pid) return refuse(`pid ${t.pid} is not an app this page can close`);
  if (typeof t.asn !== "string" || typeof t.bundleId !== "string" || !t.bundleId || typeof t.startedAt !== "string") return refuse("the app is not identified");
  const o = { run: opts.run ?? spawnRunner, rows: opts.rows ?? (() => listPsRows()), now: opts.now ?? Date.now };
  const sleep = opts.sleep ?? Bun.sleep;
  const signal = opts.signal ?? ((pid, sig) => process.kill(pid, sig)); // a positive pid only: never a group
  const selfPids = opts.selfPids ?? [process.pid, process.ppid];

  const fresh = await lookup(t, o);
  if (typeof fresh === "string") return refuse(fresh);
  if (t.mode === "show") {
    try {
      await o.run(["open", "-b", t.bundleId]);
      return { outcome: "shown", message: `${fresh.app.name} is in front; save your work and quit it yourself` };
    } catch (err) {
      return refuse(`could not show ${fresh.app.name}: ${msg(err)}`);
    }
  }
  const group = groupApps(fresh.apps, fresh.rows, new Map()).find((g) => g.app.pid === t.pid);
  const why = group ? protectedReason(group, { frontAsn: fresh.frontAsn, selfPids }) : "the app's processes could not be read";
  if (why) return refuse(`${fresh.app.name} is protected: ${why}`);

  const key = keyOf(t);
  if (t.mode === "force") {
    const since = pending.get(key);
    if (t.confirmForce !== true) return refuse("Force quit needs a second confirmation");
    if (since === undefined || o.now() - since < QUIT_WAIT_MS || o.now() - since > PENDING_MS) return refuse("Force quit is only for an app that ignored a quit; quit it first");
    return send(signal, t, "SIGKILL", `${fresh.app.name} was force quit`, "killed", () => pending.delete(key));
  }
  const sent = send(signal, t, "SIGTERM", "", "quit", () => undefined);
  if (sent.outcome !== "quit") return sent;
  const sentAt = o.now();
  await sleep(QUIT_WAIT_MS);
  const after = await lookup(t, o).catch(() => "unchecked");
  if (typeof after === "string" && after !== "unchecked") return { outcome: "quit", message: `${fresh.app.name} quit` };
  if (typeof after === "string") return { outcome: "quit", message: `asked ${fresh.app.name} to quit; could not check that it did` };
  pending.set(key, sentAt);
  return { outcome: "still-running", message: `${fresh.app.name} did not quit; it may be asking to save. Show it, or Force quit (unsaved work is lost)` };
}

function send(signal: NonNullable<QuitOpts["signal"]>, t: AppQuitTarget, sig: "SIGTERM" | "SIGKILL", done: string, outcome: "quit" | "killed", after: () => void): AppQuitResult {
  try {
    signal(t.pid, sig);
    after();
    return { outcome, message: done };
  } catch (err) {
    return isEsrch(err) ? { outcome: "gone", message: `pid ${t.pid} exited before it was signalled` } : refuse(`${sig} to pid ${t.pid} failed: ${msg(err)}`);
  }
}
