import { childKiller, startTicker, type Killable, type SetTimer } from "./nodes.child.ts";
import { KILL_GRACE_MS, tunnelArgv } from "./nodes.ssh.ts";
import { AUTH_RETRY_MS, backoffDelay, defaultSetTimer, lastLine, STABLE_MS, TICK_MS, WAKE_GAP_MS, slurp } from "./nodes.supervisor.stream.ts";
import type { TunnelState, TunnelView } from "./nodes.view.types.ts";
import type { RemoteRow } from "./remotes.service.ts";

/** How long a fresh tunnel may take before its dashboard answers. */
export const TUNNEL_DEADLINE_MS = 20_000;
/** Probe interval while a tunnel comes up. */
export const PROBE_EVERY_MS = 1_000;
/** Probe interval of a connected tunnel; two misses in a row end it. */
export const REPROBE_MS = 30_000;
/** One probe's timeout. */
export const PROBE_TIMEOUT_MS = 3_000;
/** An outage this long turns the state to `down` and raises the host notice. */
export const OUTAGE_NOTICE_MS = 10 * 60_000;
/** Least latency change (ms, and share of the shown value) that is pushed; smaller moves are probe noise. */
export const LATENCY_PUSH_MS = 50;
export const LATENCY_PUSH_RATIO = 0.2;
/** Longest wait for a killed tunnel ssh to exit (KILL comes at KILL_GRACE_MS) before its replacement binds the same port. */
export const OLD_EXIT_WAIT_MS = KILL_GRACE_MS + 500;
/** Host notice code naming the remotes out for OUTAGE_NOTICE_MS or longer. */
export const DOWN_NOTICE = "remotes.down";

/** The tunnel's ssh child; tests fake it. */
export interface TunnelChild extends Killable { pid: number; stderr: ReadableStream<Uint8Array> }
/** Probe answer: the dashboard behind the tunnel replied (with latency) or not. */
export type ProbeResult = { ok: true; latencyMs: number } | { ok: false; error: string };

export interface RemotesSupervisorDeps {
  rows(): RemoteRow[];
  savePid(name: string, pid: number | null): void;
  onChange(views: TunnelView[]): void;
  notice(code: string, message: string): void;
  withdraw(code: string): void;
  spawn?: (argv: string[]) => TunnelChild;
  probe?: (port: number) => Promise<ProbeResult>;
  /** Kills a tunnel ssh left by an earlier host when `pid` still runs our `-L 127.0.0.1:<port>:` command. */
  killOrphan?: (pid: number, localPort: number) => void;
  now?: () => number;
  setTimer?: SetTimer;
  random?: () => number;
  log?: (line: string) => void;
  /** Registers the remote's <label>.localhost (`nodes label` over ssh) for a row without one; called once per connect. */
  registerLabel?: (name: string, alias: string) => Promise<{ label: string; ok: boolean; reason: string | null }>;
}

interface Entry extends TunnelView {
  alias: string; attempt: number; gen: number; misses: number; connectedAt: number | null;
  child?: TunnelChild; cancel: (() => void)[];
}

const defaultSpawn = (argv: string[]): TunnelChild => Bun.spawn(argv, { stdin: "ignore", stdout: "ignore", stderr: "pipe" }) as unknown as TunnelChild;

/** GET /favicon.ico through the tunnel: served before the dashboard's Host check, so any HTTP answer means it is reachable. */
export async function probeDashboard(port: number): Promise<ProbeResult> {
  const t = performance.now();
  try {
    await fetch(`http://127.0.0.1:${port}/favicon.ico`, { signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) }).then((r) => r.body?.cancel());
    return { ok: true, latencyMs: Math.round(performance.now() - t) };
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }
}

/** True when a `ps` command line is an ssh (argv[0] basename) forwarding laptop `localPort`. */
export function isTunnelCommand(command: string, localPort: number): boolean {
  const argv0 = command.trim().split(/\s+/)[0] ?? "";
  return argv0.split("/").pop() === "ssh" && command.includes(` -L 127.0.0.1:${localPort}:`);
}

/** Seams of `killOrphanTunnel`: the process's command line (null = gone), and the signal. */
export interface OrphanOps { command(pid: number): string | null; kill(pid: number): void }
const realOrphanOps: OrphanOps = {
  command: (pid) => { const ps = Bun.spawnSync(["ps", "-o", "command=", "-p", String(pid)]); return ps.exitCode === 0 ? ps.stdout.toString() : null; },
  kill: (pid) => process.kill(pid, "SIGTERM"),
};

/** Kills `pid` only when `ps` shows it is still our tunnel ssh for `localPort` (pids get reused). */
export function killOrphanTunnel(pid: number, localPort: number, log: (line: string) => void = () => {}, ops: OrphanOps = realOrphanOps): void {
  const command = ops.command(pid);
  if (command === null || !isTunnelCommand(command, localPort)) return;
  try { ops.kill(pid); log(`remote tunnel: killed orphaned ssh ${pid} on port ${localPort}`); } catch (err) { log(`remote tunnel: could not kill orphaned ssh ${pid}: ${(err as Error).message}`); }
}

/** A latency change shown to the owner: at least LATENCY_PUSH_MS and LATENCY_PUSH_RATIO of the shown value. */
export function latencyMoved(shown: number | null, fresh: number): boolean {
  if (shown === null) return true;
  const delta = Math.abs(fresh - shown);
  return delta >= LATENCY_PUSH_MS && delta >= shown * LATENCY_PUSH_RATIO;
}

/** Why the tunnel ssh ended, in the owner's words; auth failures retry on the fixed AUTH_RETRY_MS. */
function exitReason(code: number, err: string, e: Entry): { reason: string; fixedMs?: number } {
  if (/Permission denied/i.test(err)) return { reason: "ssh authentication failed (is the key loaded?)", fixedMs: AUTH_RETRY_MS };
  if (/Address already in use|cannot listen/i.test(err)) return { reason: `local port ${e.localPort} is used by another program` };
  const last = lastLine(err);
  return { reason: `ssh to ${e.alias} ended (exit ${code})${last ? `: ${last}` : ""}` };
}

/** Keeps one `ssh -N -L` dashboard tunnel per remote whose tunnel is on: probes it, reconnects with backoff and after a sleep. */
export function startRemotesSupervisor(d: RemotesSupervisorDeps): { dispose(): void; views(): TunnelView[]; kick(): void } {
  const spawn = d.spawn ?? defaultSpawn;
  const probe = d.probe ?? probeDashboard;
  const now = d.now ?? Date.now;
  const setTimer = d.setTimer ?? defaultSetTimer;
  const random = d.random ?? Math.random;
  const log = d.log ?? (() => {});
  const killOrphan = d.killOrphan ?? ((pid, port) => killOrphanTunnel(pid, port, log));
  const killer = childKiller(setTimer, log);
  const entries = new Map<string, Entry>();
  let noticed = "";
  let disposed = false;

  const views = (): TunnelView[] => [...entries.values()].map((e) => ({
    name: e.name, localPort: e.localPort, remotePort: e.remotePort, state: e.state, reason: e.reason, nextRetryAt: e.nextRetryAt, outageSince: e.outageSince, latencyMs: e.latencyMs, label: e.label ?? null,
  }));
  const changed = () => { try { d.onChange(views()); } catch (err) { log(`remote tunnel: change hook failed: ${(err as Error).message}`); } };
  const savePid = (name: string, pid: number | null) => { try { d.savePid(name, pid); } catch (err) { log(`${name}: could not record tunnel pid: ${(err as Error).message}`); } };
  const clearTimers = (e: Entry) => e.cancel.splice(0).forEach((c) => c());
  const outageState = (e: Entry): TunnelState => (e.outageSince !== null && now() - e.outageSince >= OUTAGE_NOTICE_MS ? "down" : "reconnecting");

  /** One notice naming every remote out for 10 min or more; replaced when the set changes, withdrawn when empty. */
  function updateNotice(): void {
    const out = [...entries.values()].filter((e) => e.state === "down").map((e) => e.name).sort().join(", ");
    if (out === noticed) return;
    if (noticed) d.withdraw(DOWN_NOTICE);
    noticed = out;
    if (out) d.notice(DOWN_NOTICE, `Dashboard tunnel to ${out} has been down for over ${OUTAGE_NOTICE_MS / 60_000} minutes; claude-manager keeps retrying.`);
  }

  function killChild(e: Entry): void {
    const c = e.child;
    e.child = undefined;
    if (!c) return;
    killer.kill(c, e.name);
    savePid(e.name, null);
  }

  function stopEntry(e: Entry): void {
    e.gen++;
    clearTimers(e);
    killChild(e);
  }

  function fail(e: Entry, gen: number, reason: string, fixedMs?: number): void {
    if (disposed || e.gen !== gen) return;
    const wasStable = e.connectedAt !== null && now() - e.connectedAt >= STABLE_MS;
    stopEntry(e);
    e.connectedAt = null;
    if (wasStable) e.attempt = 0;
    const delay = fixedMs ?? backoffDelay(e.attempt++, random);
    e.outageSince ??= now();
    Object.assign(e, { reason, latencyMs: null, nextRetryAt: now() + delay, state: outageState(e) });
    log(`${e.name}: tunnel retry in ${Math.round(delay / 1000)}s: ${reason}`);
    e.cancel.push(setTimer(() => connect(e), delay));
    updateNotice();
    changed();
  }

  function onProbe(e: Entry, gen: number, r: ProbeResult): void {
    if (e.gen !== gen) return;
    if (!r.ok) {
      if (e.state !== "connected") return; // still coming up: the next probe or the deadline decides
      if (++e.misses >= 2) return fail(e, gen, `dashboard on ${e.alias} is not answering: ${r.error}`);
    } else {
      e.misses = 0;
      const arrived = e.state !== "connected";
      if (arrived) {
        clearTimers(e);
        Object.assign(e, { state: "connected", reason: null, nextRetryAt: null, outageSince: null, connectedAt: now() });
        updateNotice();
        if (e.label == null) register(e, gen);
      }
      // A steady tunnel re-probes every 30 s: only a real latency move is worth a push.
      if (arrived || latencyMoved(e.latencyMs, r.latencyMs)) { e.latencyMs = r.latencyMs; changed(); }
    }
    clearTimers(e); // connected: the only pending timer is the re-probe this replaces
    schedule(e, gen, REPROBE_MS);
  }

  /**
   * A remote added before labels (or upgraded since) gets its label on connect: one `nodes label` call, no retry until the next connect.
   * A refusal (an older release does not know the verb) keeps 127.0.0.1; the reason is only logged as debug.
   */
  function register(e: Entry, gen: number): void {
    if (!d.registerLabel) return;
    d.registerLabel(e.name, e.alias).then(
      (r) => {
        if (disposed || e.gen !== gen) return;
        if (r.ok) { e.label = r.label; changed(); } else log(`debug: ${e.name}: keeping 127.0.0.1: ${r.reason}`);
      },
      (err: Error) => log(`debug: ${e.name}: keeping 127.0.0.1: ${err.message}`),
    );
  }

  function schedule(e: Entry, gen: number, ms: number): void {
    e.cancel.push(setTimer(() => {
      if (e.gen !== gen) return;
      void probe(e.localPort).then((r) => onProbe(e, gen, r), (err: Error) => onProbe(e, gen, { ok: false, error: err.message }));
      if (e.state !== "connected") schedule(e, gen, PROBE_EVERY_MS);
    }, ms));
  }

  /**
   * Restarts the tunnel; a still-running old ssh is killed and awaited first (bounded), or the new one would find its port busy.
   * `prev` = the ssh of a dropped row on the same port (a rename), already killed: it is awaited the same way.
   */
  function connect(e: Entry, prev?: TunnelChild): void {
    if (disposed) return;
    const old = e.child ?? prev;
    stopEntry(e);
    const gen = e.gen;
    Object.assign(e, { state: e.outageSince === null ? "connecting" : outageState(e), nextRetryAt: null, misses: 0 });
    if (!old) return spawnTunnel(e, gen);
    changed();
    let go = () => { go = () => {}; if (!disposed && e.gen === gen) spawnTunnel(e, gen); };
    e.cancel.push(setTimer(() => go(), OLD_EXIT_WAIT_MS));
    void old.exited.then(() => go(), () => go());
  }

  function spawnTunnel(e: Entry, gen: number): void {
    let child: TunnelChild;
    try {
      child = spawn(tunnelArgv(e.alias, e.localPort, e.remotePort));
    } catch (err) {
      return fail(e, gen, `could not start ssh for ${e.alias}: ${(err as Error).message}`);
    }
    e.child = child;
    savePid(e.name, child.pid);
    changed();
    const errText = slurp(child.stderr, log);
    child.exited.then(async (code) => {
      if (e.gen !== gen) return;
      const r = exitReason(code, (await errText).trim(), e);
      fail(e, gen, r.reason, r.fixedMs);
    }, (err: Error) => fail(e, gen, `ssh process error: ${err.message}`));
    e.cancel.push(setTimer(() => fail(e, gen, `dashboard on ${e.alias} is not answering (is it running there?)`), TUNNEL_DEADLINE_MS));
    schedule(e, gen, PROBE_EVERY_MS);
  }

  function scan(): void {
    const rows = new Map(d.rows().map((r) => [r.name, r]));
    const freed = new Map<number, TunnelChild>(); // ssh of dropped rows by port: a renamed row keeps the port while it exits
    for (const e of [...entries.values()]) if (!rows.has(e.name)) { if (e.child) freed.set(e.localPort, e.child); stopEntry(e); entries.delete(e.name); changed(); }
    for (const r of rows.values()) {
      let e = entries.get(r.name);
      if (!e) {
        // A pid at first sight was left by an earlier host: its ssh may still hold the port.
        if (r.pid !== null && r.pid !== freed.get(r.localPort)?.pid) { try { killOrphan(r.pid, r.localPort); } catch (err) { log(`${r.name}: orphan check failed: ${(err as Error).message}`); } savePid(r.name, null); }
        e = { name: r.name, alias: r.alias, localPort: r.localPort, remotePort: r.remotePort, state: "stopped", reason: null, nextRetryAt: null, outageSince: null, latencyMs: null, attempt: 0, gen: 0, misses: 0, connectedAt: null, cancel: [], label: r.localhostNames ? r.label : null };
        entries.set(r.name, e);
        if (!r.tunnelOn) changed();
      }
      if (!r.tunnelOn) {
        if (e.state !== "stopped") { stopEntry(e); Object.assign(e, { state: "stopped", reason: null, nextRetryAt: null, outageSince: null, latencyMs: null, attempt: 0 }); changed(); }
        continue;
      }
      const label = r.localhostNames ? r.label : null;
      if ((e.label ?? null) !== label) { e.label = label; changed(); }
      const moved = e.alias !== r.alias || e.localPort !== r.localPort || e.remotePort !== r.remotePort;
      if (moved) Object.assign(e, { alias: r.alias, localPort: r.localPort, remotePort: r.remotePort });
      if (e.state === "stopped" || moved) { e.attempt = 0; connect(e, freed.get(e.localPort)); }
    }
    updateNotice();
  }

  function wake(): void {
    log("wake detected: reconnecting all tunnels");
    // A fresh start: the sleep is not an outage, so an old outageSince must not turn the state straight to down.
    for (const e of entries.values()) if (e.state !== "stopped") { e.attempt = 0; e.connectedAt = null; e.outageSince = null; connect(e); }
  }

  function tick(): void {
    for (const e of entries.values()) {
      if (e.state === "reconnecting" && outageState(e) === "down") { e.state = "down"; changed(); }
    }
    scan();
  }

  const stopTick = startTicker({ now, setTimer, log, label: "remotes supervisor", intervalMs: TICK_MS, wakeGapMs: WAKE_GAP_MS, onWake: wake, onTick: tick });

  return {
    views,
    kick() { if (!disposed) { try { scan(); } catch (err) { log(`remotes rescan failed: ${(err as Error).message}`); } } },
    dispose() {
      disposed = true;
      stopTick();
      for (const e of entries.values()) stopEntry(e);
      entries.clear();
      // No grace on dispose: a pending KILL timer would die with the host and leave the ssh child behind.
      killer.flush();
      if (noticed) d.withdraw(DOWN_NOTICE);
      noticed = "";
    },
  };
}
