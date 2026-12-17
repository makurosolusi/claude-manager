import { childKiller, startTicker, type Killable, type SetTimer } from "./nodes.child.ts";
import { KILL_GRACE_MS, tunnelArgv } from "./nodes.ssh.ts";
import { backoffDelay, defaultSetTimer, STABLE_MS, TICK_MS, WAKE_GAP_MS, slurp } from "./nodes.supervisor.stream.ts";
import type { TunnelState } from "./nodes.view.types.ts";
import { createLabelSync, type CheckLabel, type RegisterLabel } from "./remotes.label.sync.ts";
import { killOrphanTunnel, latencyMoved, probeDashboard, type ProbeResult } from "./remotes.probe.ts";
import type { RemoteRow } from "./remotes.service.ts";
import { exitReason, notListeningReason, NOT_LISTENING_WARN_AFTER, pushHistory, viewOf, type SupervisedView, type ViewSource } from "./remotes.supervisor.view.ts";

export { isTunnelCommand, killOrphanTunnel, latencyMoved, type ProbeResult } from "./remotes.probe.ts";
export type { SupervisedView } from "./remotes.supervisor.view.ts";

/** How long a fresh tunnel may take before its dashboard answers. */
export const TUNNEL_DEADLINE_MS = 20_000;
/** Probe interval while a tunnel comes up. */
export const PROBE_EVERY_MS = 1_000;
/** Probe interval of a connected tunnel; two misses in a row end it. */
export const REPROBE_MS = 30_000;
/** An outage this long turns the state to `down` and raises the host notice. */
export const OUTAGE_NOTICE_MS = 10 * 60_000;
/** Longest wait for a killed tunnel ssh to exit (KILL comes at KILL_GRACE_MS) before its replacement binds the same port. */
export const OLD_EXIT_WAIT_MS = KILL_GRACE_MS + 500;
/** Host notice code naming the remotes out for OUTAGE_NOTICE_MS or longer. */
export const DOWN_NOTICE = "remotes.down";

/** The tunnel's ssh child; tests fake it. */
export interface TunnelChild extends Killable { pid: number; stderr: ReadableStream<Uint8Array> }

/** A tunnel to supervise: a remote's dashboard tunnel, or (with `remoteHost`) one custom port forward whose `name` is `node:local`. */
export type SupervisedRow = RemoteRow & { remoteHost?: string };

export interface RemotesSupervisorDeps {
  rows(): SupervisedRow[];
  savePid(name: string, pid: number | null): void;
  onChange(views: SupervisedView[]): void;
  notice(code: string, message: string): void;
  withdraw(code: string): void;
  spawn?: (argv: string[]) => TunnelChild;
  probe?: (port: number) => Promise<ProbeResult>;
  /** Host notice code of the "out for 10 minutes" notice; default DOWN_NOTICE. A second supervisor (forwards) needs its own, or each would withdraw the other's. */
  noticeCode?: string;
  /** What the notice calls the tunnel; default "Dashboard tunnel". */
  what?: string;
  /** Spreads the reconnects after a wake over this many ms (random per tunnel) so many forwards do not all authenticate at once; default 0. */
  wakeJitterMs?: number;
  /** A free laptop port to offer when `port` is held by another program; its answer reaches the view as `suggested`. */
  suggest?: (port: number) => Promise<number | null>;
  /** Kills a tunnel ssh left by an earlier host when `pid` still runs our `-L 127.0.0.1:<port>:` command. */
  killOrphan?: (pid: number, localPort: number) => void;
  /** The ssh command of one tunnel; default `tunnelArgv` (TCP listener). A forward's host passes the socket form. */
  argv?: (alias: string, localPort: number, remotePort: number, remoteHost?: string) => string[];
  now?: () => number;
  setTimer?: SetTimer;
  random?: () => number;
  log?: (line: string) => void;
  /** Registers the remote's <label>.localhost (`nodes label` over ssh): on every (re)connect, and when the steady probe finds it missing (remotes.label.sync.ts). */
  registerLabel?: RegisterLabel;
  /** Asks the dashboard behind the tunnel whether it accepts the stored label; default one OPTIONS request over the tunnel. */
  checkLabel?: CheckLabel;
}

interface Entry extends ViewSource {
  alias: string; attempt: number; gen: number; misses: number; notListening: number; connectedAt: number | null; stored: string | null; verdict: { label: string | null; ok: boolean } | null;
  child?: TunnelChild; cancel: (() => void)[];
}

const defaultSpawn = (argv: string[]): TunnelChild => Bun.spawn(argv, { stdin: "ignore", stdout: "ignore", stderr: "pipe" }) as unknown as TunnelChild;

/** Keeps one `ssh -N -L` tunnel per row (a remote's dashboard, or one port forward) that is on: probes it, reconnects with backoff and after a sleep. */
export function startRemotesSupervisor(d: RemotesSupervisorDeps): { dispose(): void; views(): SupervisedView[]; kick(): void } {
  const spawn = d.spawn ?? defaultSpawn;
  const probe = d.probe ?? probeDashboard;
  const argv = d.argv ?? tunnelArgv;
  const now = d.now ?? Date.now;
  const setTimer = d.setTimer ?? defaultSetTimer;
  const random = d.random ?? Math.random;
  const log = d.log ?? (() => {});
  const noticeCode = d.noticeCode ?? DOWN_NOTICE;
  const what = d.what ?? "Dashboard tunnel";
  const killOrphan = d.killOrphan ?? ((pid, port) => killOrphanTunnel(pid, port, log));
  const killer = childKiller(setTimer, log);
  const syncLabel = createLabelSync({ registerLabel: d.registerLabel, checkLabel: d.checkLabel, now, log });
  const entries = new Map<string, Entry>();
  let noticed = "";
  let disposed = false;

  const views = (): SupervisedView[] => [...entries.values()].map(viewOf);
  const changed = () => { try { d.onChange(views()); } catch (err) { log(`remote tunnel: change hook failed: ${(err as Error).message}`); } };
  const savePid = (name: string, pid: number | null) => { try { d.savePid(name, pid); } catch (err) { log(`${name}: could not record tunnel pid: ${(err as Error).message}`); } };
  const clearTimers = (e: Entry) => e.cancel.splice(0).forEach((c) => c());
  const thing = (e: Entry): string => (e.remoteHost === undefined ? "dashboard" : "forward");
  const outageState = (e: Entry): TunnelState => (e.outageSince !== null && now() - e.outageSince >= OUTAGE_NOTICE_MS ? "down" : "reconnecting");

  /** One notice naming every remote out for 10 min or more; replaced when the set changes, withdrawn when empty. */
  function updateNotice(): void {
    const out = [...entries.values()].filter((e) => e.state === "down").map((e) => e.name).sort().join(", ");
    if (out === noticed) return;
    if (noticed) d.withdraw(noticeCode);
    noticed = out;
    if (out) d.notice(noticeCode, `${what} to ${out} has been down for over ${OUTAGE_NOTICE_MS / 60_000} minutes; claude-manager keeps retrying.`);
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

  function fail(e: Entry, gen: number, reason: string, fixedMs?: number, inUse = false): void {
    if (disposed || e.gen !== gen) return;
    const wasStable = e.connectedAt !== null && now() - e.connectedAt >= STABLE_MS;
    stopEntry(e);
    e.connectedAt = null;
    if (wasStable) e.attempt = 0;
    const delay = fixedMs ?? backoffDelay(e.attempt++, random);
    e.outageSince ??= now();
    Object.assign(e, { reason, latencyMs: null, nextRetryAt: now() + delay, state: outageState(e), listening: null, notListening: 0, blocked: inUse ? "port-in-use" : null, suggested: null });
    if (inUse && d.suggest) suggestPort(e);
    log(`${e.name}: tunnel retry in ${Math.round(delay / 1000)}s: ${reason}`);
    e.cancel.push(setTimer(() => connect(e), delay));
    updateNotice();
    changed();
  }

  /** Asks for a free port to offer while the local one is held by another program; ignored once the entry is no longer blocked. */
  function suggestPort(e: Entry): void {
    d.suggest!(e.localPort).then((p) => { if (!disposed && e.blocked) { e.suggested = p; changed(); } }, (err: Error) => log(`${e.name}: no port to suggest: ${err.message}`));
  }

  function onProbe(e: Entry, gen: number, r: ProbeResult): void {
    if (e.gen !== gen) return;
    if (!r.ok) {
      if (e.state !== "connected") return; // still coming up: the next probe or the deadline decides
      pushHistory(e.history, null);
      if (++e.misses >= 2) return fail(e, gen, `${thing(e)} on ${e.alias} is not answering: ${r.error}`);
      changed();
    } else {
      e.misses = 0;
      const arrived = e.state !== "connected";
      if (arrived) {
        clearTimers(e);
        Object.assign(e, { state: "connected", reason: null, nextRetryAt: null, outageSince: null, connectedAt: now(), blocked: null, suggested: null });
        updateNotice();
      }
      if (r.listening !== undefined) noteListening(e, r.listening);
      ensureLabel(e, gen, arrived);
      if (arrived || latencyMoved(e.latencyMs, r.latencyMs)) e.latencyMs = r.latencyMs;
      pushHistory(e.history, r.latencyMs);
      changed(); // every steady probe (30 s) pushes: the sparkline gets a point even when the latency barely moves
    }
    clearTimers(e); // connected: the only pending timer is the re-probe this replaces
    schedule(e, gen, REPROBE_MS);
  }

  /** A forward's far end: warns after NOT_LISTENING_WARN_AFTER "nothing there" probes in a row; the tunnel itself stays up. */
  function noteListening(e: Entry, listening: boolean): void {
    e.notListening = listening ? 0 : e.notListening + 1;
    if (listening) Object.assign(e, { listening: true, reason: null });
    else if (e.notListening >= NOT_LISTENING_WARN_AFTER) Object.assign(e, { listening: false, reason: notListeningReason(e.remoteHost ?? "", e.remotePort) });
  }

  /** Registers the label on every (re)connect, and again when a steady probe finds the remote lost it (upgraded or reinstalled while the tunnel stayed up). */
  function ensureLabel(e: Entry, gen: number, arrived: boolean): void {
    syncLabel({ name: e.name, alias: e.alias, localPort: e.localPort, label: e.label ?? null, stored: e.stored }, arrived).then(
      (r) => {
        if (!r || disposed || e.gen !== gen) return;
        // The verdict outranks nodes.db's localhostNames, which scan reads every tick: a refused name stays hidden, an answering one shown.
        if (r.label !== null) e.stored = r.label;
        e.verdict = { label: r.label ?? e.stored, ok: r.label !== null };
        if ((e.label ?? null) !== r.label) { e.label = r.label; changed(); }
      },
      (err: Error) => log(`${e.name}: label check failed: ${err.message}`),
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
      child = spawn(argv(e.alias, e.localPort, e.remotePort, e.remoteHost));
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
      fail(e, gen, r.reason, r.fixedMs, r.inUse === true);
    }, (err: Error) => fail(e, gen, `ssh process error: ${err.message}`));
    e.cancel.push(setTimer(() => fail(e, gen, `${thing(e)} on ${e.alias} is not answering (is it running there?)`), TUNNEL_DEADLINE_MS));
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
        e = { name: r.name, alias: r.alias, localPort: r.localPort, remotePort: r.remotePort, state: "stopped", reason: null, nextRetryAt: null, outageSince: null, latencyMs: null, attempt: 0, gen: 0, misses: 0, notListening: 0, history: [], listening: null, blocked: null, suggested: null, remoteHost: r.remoteHost, connectedAt: null, cancel: [], label: r.localhostNames ? r.label : null, stored: r.label, verdict: null };
        entries.set(r.name, e);
        if (!r.tunnelOn) changed();
      }
      if (!r.tunnelOn) {
        if (e.state !== "stopped") { stopEntry(e); Object.assign(e, { state: "stopped", reason: null, nextRetryAt: null, outageSince: null, latencyMs: null, attempt: 0 }); changed(); }
        continue;
      }
      e.stored = r.label;
      const label = r.label !== null && (e.verdict?.label === r.label ? e.verdict.ok : r.localhostNames) ? r.label : null;
      if ((e.label ?? null) !== label) { e.label = label; changed(); }
      const moved = e.alias !== r.alias || e.localPort !== r.localPort || e.remotePort !== r.remotePort || e.remoteHost !== r.remoteHost;
      if (moved) Object.assign(e, { alias: r.alias, localPort: r.localPort, remotePort: r.remotePort, remoteHost: r.remoteHost });
      if (e.state === "stopped" || moved) { e.attempt = 0; connect(e, freed.get(e.localPort)); }
    }
    updateNotice();
  }

  function wake(): void {
    log("wake detected: reconnecting all tunnels");
    // A fresh start: the sleep is not an outage, so an old outageSince must not turn the state straight to down.
    const jitter = d.wakeJitterMs ?? 0;
    for (const e of entries.values()) {
      if (e.state === "stopped") continue;
      e.attempt = 0; e.connectedAt = null; e.outageSince = null;
      if (jitter <= 0) { connect(e); continue; }
      clearTimers(e);
      e.cancel.push(setTimer(() => connect(e), Math.round(random() * jitter)));
    }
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
      if (noticed) d.withdraw(noticeCode);
      noticed = "";
    },
  };
}
