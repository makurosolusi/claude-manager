import { closeSync, openSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { CliError } from "../cli.error.ts";
import { signalGroup } from "../machine/process.group.ts";
import { hookCommand } from "../policy/policy.hook.ts";
import { pidAlive } from "../storage/file.lock.owner.ts";
import { hostCall, pingHost } from "./host.client.ts";
import { ensureHost, HOST_HEAR_MS, HOST_KILL_WAIT_MS, isHostProcess, makeHostLeave, startBlocker, type WedgeDeps } from "./host.ensure.ts";
import { HANDOFF_TIMEOUT_MS, SHUTDOWN_STOP_TIMEOUT_MS } from "./host.daemon.ts";
import { within } from "./chat.lines.ts";
import { chatRoot, childPaths, sameProcess } from "./chat.stdio.ts";
import type { BootReport, ChildMeta, RestartReport } from "./host.handoff.types.ts";
import { mcpConfigPath } from "./manager.spawn.ts";
import { HOST_SESSION_ENV } from "./host.owned.ts";
import { ensureHostDir } from "./host.paths.ts";
import { clearHandoffSummary, clearRestarting, markRestarting, takeHandoffSummary, writeLastRestart } from "./host.restart.files.ts";
import { hostLog, readPid } from "./host.state.ts";
import type { ManagerRecord, PingResult } from "./host.types.ts";

// Stopping a running host process and starting the next one: never two hosts for one state dir at once.

const POLL_MS = 100;
const PROBE_TIMEOUT_MS = 1000;

/** How long a stop waits for the host process to exit: past the host's own 20 s shutdown deadline (SHUTDOWN_STOP_TIMEOUT_MS). */
export const HOST_STOP_WAIT_MS = 25_000;
/**
 * After SIGTERM, how long before SIGKILL: past the host's own shutdown deadline plus the state save, so a host that
 * takes the TERM as its stop request (a graceful stop) is never cut off mid-flush, also one too old to show a sign.
 */
export const HOST_TERM_GRACE_MS = SHUTDOWN_STOP_TIMEOUT_MS + 5000;

/** Waits until `pid` is gone; throws a 409 CliError naming the pid after `timeoutMs`. */
export async function waitHostExit(pid: number, isAlive: (pid: number) => boolean = pidAlive, timeoutMs = HOST_STOP_WAIT_MS): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (isAlive(pid)) {
    if (Date.now() > deadline) {
      throw new CliError(`host pid ${pid} is still stopping after ${timeoutMs / 1000} s; managers may still be suspending. Check \`claude-manager host status\`, or run \`kill ${pid}\` if it is stuck.`, 1, "conflict");
    }
    await Bun.sleep(POLL_MS);
  }
}

/** What `endHost` needs of the system; tests pass fakes or short waits. */
export interface EndHostDeps {
  alive: (pid: number) => boolean;
  /** Still the host (`… host serve`)? Checked before each signal, so a recycled pid is never signalled. */
  isHost: (pid: number) => boolean;
  signal: (pid: number, sig: NodeJS.Signals) => void;
  /** How long it may take to be gone, or to show that it heard the stop (`leaving`). */
  graceMs: number;
  /** test-only: how long one that heard may take to be gone (else as `makeHostLeave`). */
  leaveMs?: number;
  killWaitMs: number;
}
const REAL_END: EndHostDeps = {
  alive: pidAlive, isHost: (pid) => isHostProcess(pid), signal: (pid, sig) => void signalGroup(pid, sig),
  graceMs: HOST_TERM_GRACE_MS, killWaitMs: HOST_KILL_WAIT_MS,
};

/** True once `pid` is gone, false when it still runs after `ms`. */
async function exitsWithin(pid: number, alive: (pid: number) => boolean, ms: number): Promise<boolean> {
  try {
    await waitHostExit(pid, alive, ms);
    return true;
  } catch (err) {
    if (err instanceof CliError) return false;
    throw err;
  }
}

/**
 * Ends host `pid`, which does not answer, for good (`host stop`; a restart uses `replaceHost`). The steps are
 * `makeHostLeave`'s, with SIGTERM, a graceful stop that ends its chats, in place of the handover signal: one that is
 * already leaving is only waited for (a SIGTERM then means "exit now"), and one that neither exits nor shows a sign within
 * `graceMs` gets SIGKILL (Windows: both are `taskkill /T /F`). Throws, naming the pid, when even SIGKILL failed. Chats
 * that a handover or a SIGKILL leaves running are the caller's to stop (`stopLeftChildren`).
 */
export async function endHost(pid: number, d: EndHostDeps = REAL_END): Promise<void> {
  const kill = (p: number, leave: NodeJS.Signals) => {
    const sig = leave === "SIGKILL" ? leave : "SIGTERM";
    hostLog(`stop: host pid ${p} does not answer and still runs; sending ${sig}`);
    d.signal(p, sig);
  };
  await makeHostLeave(pid, { kill, alive: d.alive, isHost: d.isHost, hearMs: d.graceMs, leaveMs: d.leaveMs });
  await waitHostExit(pid, (p) => d.alive(p) && d.isHost(p), d.killWaitMs);
}

/**
 * A restart signals the host process alone (Unix), never its group. Windows has no handover signal: the tree is ended
 * with `taskkill /T /F`, chats included, and the next host lists them as cut.
 */
const REAL_REPLACE: WedgeDeps = {
  kill: process.platform === "win32" ? (pid, sig) => void signalGroup(pid, sig) : (pid, sig) => void process.kill(pid, sig),
  alive: pidAlive, isHost: (pid) => isHostProcess(pid),
};

/**
 * Gets host `pid` out of the way of the next one without cutting its chats: never SIGTERM, which ends them. `stopping`
 * (it took a `shutdown` request): waits up to `waitMs` for it to exit; past that its deadline is over. A host still
 * there is made to leave (`makeHostLeave`). Throws, naming the pid, when even SIGKILL failed.
 */
export async function replaceHost(pid: number, stopping: boolean, waitMs: number, d: WedgeDeps = REAL_REPLACE): Promise<void> {
  if (stopping && (await exitsWithin(pid, d.alive, waitMs))) return;
  const how = await makeHostLeave(pid, stopping ? { ...d, leaveMs: 0 } : d);
  hostLog(`restart: replacing host pid ${pid}, ${stopping ? `still running ${waitMs / 1000} s after it was asked to stop` : "not answering"}: ${how}`);
  await waitHostExit(pid, (p) => d.alive(p) && (d.isHost?.(p) ?? true), HOST_KILL_WAIT_MS);
}

/** The pid in host.pid when that process is alive and is the host (one that stopped answering, e.g. while stopping). */
export function silentHostPid(): number | null {
  const pid = readPid();
  return pid !== null && pidAlive(pid) && isHostProcess(pid) ? pid : null;
}

/** How long a handing-off host may take to exit before it is ended: past its own handoff deadline. */
export const HANDOFF_EXIT_WAIT_MS = HANDOFF_TIMEOUT_MS + 5000;
/** After the new host answers, how long to wait for its boot report (the adoption of the old host's children). */
export const BOOT_REPORT_WAIT_MS = 10_000;
/** How long a caller inside a host chat waits for its detached restart helper. */
export const RESTART_HELPER_WAIT_MS = HANDOFF_EXIT_WAIT_MS + HOST_HEAR_MS + HOST_KILL_WAIT_MS + 30_000;

/** A finished host restart: the new pid and what happened to the children. */
export interface RestartOutcome { pid: number; report: RestartReport }
/** `host restart` as a whole: the host, then the dashboard service (left running while `openShells` terminals are open in it). */
export interface EngineRestart extends RestartOutcome { serviceRestarted: boolean; openShells: number | null }

/** What `restartHostReport` needs of the system; tests pass fakes. */
export interface RestartHostDeps {
  ping: () => Promise<PingResult | null>;
  call: typeof hostCall;
  /** Gets the old host out of the way (`replaceHost`), waiting up to `waitMs` for a host that took the shutdown request. */
  end: (pid: number, stopping: boolean, waitMs: number) => Promise<void>;
  start: () => Promise<{ pid: number; stoppedByOwner?: true }>;
  /** Why `start` would be refused (`startBlocker`), checked before the old host is stopped; fakes may leave it out. */
  blocker?: () => string | null;
  silentPid: () => number | null;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
}
const REAL_RESTART: RestartHostDeps = {
  ping: () => pingHost({ timeoutMs: PROBE_TIMEOUT_MS }), call: hostCall,
  end: (pid, stopping, waitMs) => replaceHost(pid, stopping, waitMs),
  start: () => ensureHost({ allowStart: true, deliberate: true }), blocker: startBlocker,
  silentPid: silentHostPid, now: Date.now, sleep: (ms) => Bun.sleep(ms),
};
/** For a restart nobody asked for: a `host stop` made while the old host is ending stays in force. */
export const BACKGROUND_RESTART: RestartHostDeps = { ...REAL_RESTART, start: () => ensureHost({ allowStart: true, explicit: false, deliberate: true }) };

/** The new host's boot report, once its adoption settled; undefined past BOOT_REPORT_WAIT_MS. */
async function bootReport(d: RestartHostDeps): Promise<BootReport | undefined> {
  for (const end = d.now() + BOOT_REPORT_WAIT_MS; ; await d.sleep(POLL_MS)) {
    const boot = (await d.ping())?.boot;
    if (boot || d.now() >= end) return boot;
  }
}

/** The parts of a restart's lost work: turns sent and never echoed (after re-queue), output written and never published, children cut. */
export interface LossCounts { unechoed: number; unpublished: number; cut: number }

/** Work lost across a restart: (sent − echoed) + (written − published) + cut. Never a constant: 0 only when all three are. */
export const workLost = (c: LossCounts): number => Math.max(0, c.unechoed) + Math.max(0, c.unpublished) + Math.max(0, c.cut);

/**
 * The report: kept = adopted live, resumed = resumed by the new host, cut = stopped mid-work (from the old host's
 * summary). Loss: the new host measures sent − echoed after re-queue and written − published as `boot.lost`; a handed-off
 * child it neither adopted nor resumed lost all its unread output. Without the old host's summary (an old host, or a
 * handoff past its deadline) every child it ran counts as cut.
 */
export function buildReport(ms: number, running: number, handoff: { handedOff: string[]; cut: string[] } | null, boot: BootReport | undefined, oneTimeCut: boolean): RestartReport {
  const reattached = boot?.reattached ?? 0, resumed = boot?.resumed ?? 0;
  const cut = handoff ? handoff.cut.length : running;
  const missing = handoff ? Math.max(0, handoff.handedOff.length - reattached - resumed) : 0;
  // `boot.lost` carries both measured kinds combined (BootReport has one field); it is counted once, under unechoed.
  const lost = workLost({ unechoed: boot?.lost ?? 0, unpublished: missing, cut });
  return { ms, reattached, resumed, cut, workLost: lost, ...(oneTimeCut ? { oneTimeCut } : {}) };
}

/**
 * Restarts the host so it runs the live binary (`host restart`, install/update's last step). A host that speaks the
 * handoff protocol (`ping.handoff`) leaves its chat children running and the new one adopts them; an older host stops
 * them (a one-time cut, so the first upgrade still works). While it runs, the `restarting` marker lets MCP tools and
 * hooks retry instead of failing. A host that no longer answers hands over or is ended, its chats left
 * running (`replaceHost`): never two hosts at once.
 * Returns null when no host ran, or the owner stopped it meanwhile (`BACKGROUND_RESTART`). A restart that could not start the next host is refused before the old one is
 * stopped (CliError naming the pid that keeps running). `report.ms` runs from `since` (the CLI passes its own start
 * time, so it is what the owner waits) to the new host's first ping.
 */
export async function restartHostReport(d: RestartHostDeps = REAL_RESTART, since?: number): Promise<RestartOutcome | null> {
  const t0 = since ?? d.now();
  const live = await d.ping();
  const pid = live?.pid ?? d.silentPid();
  if (pid === null) return null;
  const blocked = d.blocker?.();
  if (blocked) throw new CliError(`host restart refused, the running host (pid ${pid}) was not stopped and keeps running: ${blocked}`, 1, "conflict");
  const handoff = live?.handoff === 1;
  ensureHostDir();
  markRestarting();
  try {
    clearHandoffSummary();
    const running = live ? (await d.call<{ managers: ManagerRecord[] }>({ verb: "list", args: {} })).managers.filter((m) => m.pid !== null).length : 0;
    if (live) await d.call({ verb: "shutdown", args: handoff ? { handoff: true } : {} });
    await d.end(pid, live !== null, handoff ? HANDOFF_EXIT_WAIT_MS : HOST_STOP_WAIT_MS);
    const next = await d.start();
    if (next.stoppedByOwner) return null;
    const ms = d.now() - t0;
    const summary = takeHandoffSummary(); // a silent host that heard the signal writes one too; null without a handoff
    const report = buildReport(ms, running, summary, await bootReport(d), !handoff && running > 0);
    writeLastRestart({ at: new Date(d.now()).toISOString(), pid: next.pid, report }); // the dashboard shows it, whoever restarted
    return { pid: next.pid, report };
  } finally {
    clearRestarting();
  }
}

/** "Restarted in 2.4 s · 5 kept running · 1 resumed · work lost 0". */
export function restartLine(r: RestartReport): string {
  const line = `Restarted in ${(r.ms / 1000).toFixed(1)} s · ${r.reattached} kept running · ${r.resumed} resumed · work lost ${r.workLost}`;
  return r.oneTimeCut ? `${line} (one-time cut: the old host could not hand its chats over)` : line;
}

/**
 * `host restart` from inside a chat the host runs: a detached helper (its own session, without the chat's marker) does
 * the restart, so a terminal chat cut after its quiet-wait can't kill the process doing it. Waits for its JSON answer.
 */
export async function restartViaHelper(env: NodeJS.ProcessEnv = process.env, waitMs = RESTART_HELPER_WAIT_MS): Promise<EngineRestart> {
  const dir = ensureHostDir();
  const out = join(dir, `restart-helper-${process.pid}.out`), err = join(dir, `restart-helper-${process.pid}.err`);
  const { command, args } = hookCommand(process.execPath, false, ["host", "restart", "--json"]);
  const { [HOST_SESSION_ENV]: _chat, ...rest } = env;
  const [o, e] = [openSync(out, "w", 0o600), openSync(err, "w", 0o600)];
  let proc: ReturnType<typeof Bun.spawn>;
  try {
    proc = Bun.spawn([command, ...args], { detached: true, stdin: "ignore", stdout: o, stderr: e, env: rest });
  } finally {
    closeSync(o);
    closeSync(e);
  }
  hostLog(`restart: running from helper pid ${proc.pid} (asked from inside a host chat)`);
  // `within` clears its timer once the helper exits: a bare sleep in the race kept this CLI alive for the whole wait.
  const code = await within(proc.exited, waitMs);
  try {
    if (code === "timeout") throw new CliError(`host restart: the helper (pid ${proc.pid}) is still running after ${waitMs / 1000} s; check claude-manager host status`, 1, "conflict");
    const text = readFileSync(out, "utf8").trim().split("\n").at(-1) ?? "";
    if (code !== 0 || !text) throw new CliError(`host restart: the helper (pid ${proc.pid}) failed (exit ${code}): ${readFileSync(err, "utf8").trim().slice(-500)}`);
    return JSON.parse(text) as EngineRestart;
  } finally {
    if (code !== "timeout") for (const f of [out, err]) rmSync(f, { force: true });
  }
}

/** After SIGTERM, how long a left-over chat child gets before SIGKILL. */
export const LEFT_CHILD_TERM_WAIT_MS = 5000;

/** What `stopLeftChildren` needs of the system; tests replace parts. */
export interface LeftChildDeps {
  ids: () => string[];
  meta: (id: string) => ChildMeta | null;
  /** Still the process `meta` names (same start time) and its argv carries `marker`. */
  same: (meta: ChildMeta, marker: string) => boolean;
  signal: (pid: number, sig: NodeJS.Signals) => void;
  alive: (pid: number) => boolean;
  graceMs: number;
}

const errCode = (err: unknown) => (err as NodeJS.ErrnoException)?.code;

function chatIds(): string[] {
  try {
    return readdirSync(chatRoot());
  } catch (err) {
    if (errCode(err) === "ENOENT") return [];
    throw new Error(`listing ${chatRoot()} failed: ${(err as Error).message}`, { cause: err });
  }
}

function readMeta(id: string): ChildMeta | null {
  try {
    return JSON.parse(readFileSync(childPaths(id).meta, "utf8")) as ChildMeta;
  } catch (err) {
    if (errCode(err) !== "ENOENT") hostLog(`stop: manager ${id}: meta.json unreadable, its child is left alone: ${(err as Error).message}`);
    return null;
  }
}

/**
 * `host stop` with no host running: stops the chat children a handoff left behind (a restart whose new host never came
 * up), so their workers don't run unsupervised. Only a process proven ours is signalled: its `meta.json` pid and start
 * time match and its argv carries the manager's `--mcp-config`, so an owner's own `claude --resume <id>` is never hit.
 * Returns the ids stopped.
 */
export async function stopLeftChildren(o: Partial<LeftChildDeps> = {}): Promise<string[]> {
  const d: LeftChildDeps = {
    ids: chatIds, meta: readMeta, same: sameProcess, signal: (pid, sig) => void signalGroup(pid, sig), alive: pidAlive, graceMs: LEFT_CHILD_TERM_WAIT_MS, ...o,
  };
  const hits = d.ids().flatMap((id) => {
    const meta = d.meta(id);
    return meta && d.same(meta, mcpConfigPath(id)) ? [{ id, pid: meta.pid }] : [];
  });
  for (const h of hits) d.signal(h.pid, "SIGTERM");
  for (const end = Date.now() + d.graceMs; hits.some((h) => d.alive(h.pid)) && Date.now() < end;) await Bun.sleep(POLL_MS);
  for (const h of hits) {
    if (d.alive(h.pid)) d.signal(h.pid, "SIGKILL");
    hostLog(`stop: no host running; stopped the left-over chat child ${h.pid} of manager ${h.id}`);
  }
  return hits.map((h) => h.id);
}
