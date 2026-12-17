import type { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import type { HostHandlers } from "../host/host.socket.ts";
import type { HostEvent } from "../host/host.types.ts";
import { nodesDir, openNodesDb } from "./nodes.db.ts";
import type { ForwardView, TunnelView } from "./nodes.view.types.ts";
import { forwardArgv, runSsh, type RunSsh } from "./nodes.ssh.ts";
import { forwardRows, heldPorts, nextFreePort, setForwardPid } from "./remotes.forwards.ts";
import { probeForward } from "./forward.probe.ts";
import { startForwardProxies, type ForwardProxies, type ProxyView } from "./forward.proxy.ts";
import { forwardSocket, prepareForwardSocket, removeForwardSocket } from "./forward.socket.ts";
import { killOrphanTunnel } from "./remotes.probe.ts";
import { registerLabel } from "./remotes.register.ts";
import { remoteRows, setRemotePid } from "./remotes.service.ts";
import { startRemotesSupervisor, type RemotesSupervisorDeps, type SupervisedRow, type SupervisedView } from "./remotes.supervisor.ts";

/** Changes within this window reach `remotes.subscribe` connections as one push. */
export const PUSH_COALESCE_MS = 250;

/** Host notice code of forwards out for 10 minutes or more (its own: the dashboard tunnels' notice would be withdrawn by it). */
export const FORWARDS_DOWN_NOTICE = "remotes.forwards.down";
/** Reconnects after a wake spread over this long: one ssh login per forward would otherwise hit the agent (1Password, Secretive) at once. */
export const FORWARD_WAKE_JITTER_MS = 5_000;
/** Forward entries are keyed `<node>:<localPort>` (a node name has no colon). */
const forwardKey = (node: string, localPort: number): string => `${node}:${localPort}`;

/**
 * The forward a supervisor view of a `node:local` entry describes; the label and paused flag are the stored ones (the supervisor does not
 * carry them). The proxy owns the laptop port, so its stats and its "port in use" verdict are merged in: a blocked forward is not usable.
 */
function forwardView(v: SupervisedView, stored: { label: string | null; paused: boolean } | undefined, px: ProxyView | undefined): ForwardView {
  const cut = v.name.lastIndexOf(":");
  const blocked = px?.blocked ?? v.blocked ?? null;
  const base: ForwardView = {
    node: v.name.slice(0, cut), localPort: v.localPort, remoteHost: v.remoteHost ?? "", remotePort: v.remotePort, label: stored?.label ?? null,
    state: v.state, reason: v.reason, nextRetryAt: v.nextRetryAt, listening: v.listening ?? null, blocked, suggested: px?.suggested ?? v.suggested ?? null,
    paused: stored?.paused ?? false, stats: px?.stats ?? null,
  };
  if (!px?.blocked) return base;
  return { ...base, state: "reconnecting", reason: `laptop port ${v.localPort} is used by another program`, nextRetryAt: px.nextRetryAt };
}

export interface RemotesHostDeps {
  log: (line: string) => void;
  notice: (code: string, message: string) => void;
  withdraw: (code: string) => void;
  /** test-only: opens nodes.db (default: the real one, only once it exists). */
  openDb?: () => Database | null;
  /** test-only: the ssh runner for `nodes label` (default: real ssh). */
  ssh?: RunSsh;
  /** test-only: supervisor seams (spawn, probe, clock, timers). */
  supervisor?: Partial<RemotesSupervisorDeps>;
  /** test-only: the forwards' TCP proxies (default: real listeners on each forward's laptop port). */
  proxies?: ForwardProxies;
}

/**
 * Runs the dashboard tunnel supervisor in the host and serves `remotes.subscribe|kick|state`. A machine without nodes.db
 * starts nothing until a `remotes.kick` finds one. Never throws: failures are logged.
 */
export function startRemotes(d: RemotesHostDeps): { dispose(): void; handlers: HostHandlers } {
  const openDb = d.openDb ?? (() => (existsSync(join(nodesDir(), "nodes.db")) ? openNodesDb() : null));
  let db: Database | null = null;
  let sup: ReturnType<typeof startRemotesSupervisor> | undefined;
  let fsup: ReturnType<typeof startRemotesSupervisor> | undefined;
  let proxies: ForwardProxies | undefined;
  let disposed = false;
  let pending: ReturnType<typeof setTimeout> | undefined;
  const listeners = new Set<(e: HostEvent) => void>();
  const current = (): TunnelView[] => sup?.views() ?? [];
  const currentForwards = (): ForwardView[] => {
    if (!fsup || !db || disposed) return fsup?.views().map((v) => forwardView(v, undefined, undefined)) ?? []; // after dispose the db is closed
    const stored = new Map(forwardRows(db).map((f) => [forwardKey(f.node, f.localPort), f]));
    return fsup?.views().map((v) => forwardView(v, stored.get(v.name), proxies?.view(v.name))) ?? [];
  };

  function flush(): void {
    pending = undefined;
    const event: HostEvent = { type: "remotes", remotes: current(), forwards: currentForwards() };
    for (const push of listeners) push(event);
  }

  function attach(): void {
    if (disposed || sup) return;
    try {
      db ??= openDb();
      if (!db) return;
      const h = db;
      const onChange = () => { if (!disposed && listeners.size) pending ??= setTimeout(flush, PUSH_COALESCE_MS); };
      sup = startRemotesSupervisor({
        rows: () => remoteRows(h), savePid: (name, pid) => setRemotePid(h, name, pid), onChange,
        notice: d.notice, withdraw: d.withdraw, log: d.log,
        registerLabel: (name, alias) => registerLabel({ db: h, ssh: d.ssh ?? ((a, r, o) => runSsh(a, r, o)), now: Date.now, host: hostname() }, name, alias, true),
        ...d.supervisor,
      });
      proxies = d.proxies ?? startForwardProxies({ suggest: (port) => nextFreePort(port, undefined, heldPorts(h)), onChange, log: d.log });
      const px = proxies;
      let socketPorts = new Set<number>();
      fsup = startRemotesSupervisor({
        rows: () => {
          const rows = forwardRows(h);
          const ports = new Set(rows.map((f) => f.localPort));
          for (const gone of socketPorts) if (!ports.has(gone)) removeForwardSocket(gone); // removed or moved forward: its socket file is dead
          socketPorts = ports;
          px.sync(rows.map((f) => ({ key: forwardKey(f.node, f.localPort), localPort: f.localPort, paused: f.paused })));
          return rows.map((f): SupervisedRow => ({ name: forwardKey(f.node, f.localPort), alias: f.alias, localPort: f.localPort, remotePort: f.remotePort, remoteHost: f.remoteHost, tunnelOn: !f.paused, pid: f.pid, localhostNames: false, label: null }));
        },
        argv: (alias, local, remotePort, remoteHost) => forwardArgv(alias, prepareForwardSocket(local), remotePort, remoteHost),
        killOrphan: (pid, local) => { killOrphanTunnel(pid, local, d.log, undefined, [` -L 127.0.0.1:${local}:`, ` -L ${forwardSocket(local)}:`]); px.retryPort(local); }, // the sync in rows() ran before this kill, so the orphan's hold on the port showed as "in use"
        savePid: (key, pid) => { const cut = key.lastIndexOf(":"); setForwardPid(h, key.slice(0, cut), Number(key.slice(cut + 1)), pid); },
        onChange, notice: d.notice, withdraw: d.withdraw, log: d.log,
        probe: (port) => probeForward({ path: forwardSocket(port) }), noticeCode: FORWARDS_DOWN_NOTICE, what: "Port forward", wakeJitterMs: FORWARD_WAKE_JITTER_MS,
        suggest: (port) => nextFreePort(port, undefined, heldPorts(h)),
        ...d.supervisor,
      });
    } catch (err) {
      d.log(`remotes host start failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  attach();

  const handlers: HostHandlers = {
    "remotes.subscribe": (_args, ctx) => {
      ctx.push({ type: "remotes", remotes: current(), forwards: currentForwards() });
      listeners.add(ctx.push);
      ctx.onClose(() => listeners.delete(ctx.push));
      return { subscribed: true };
    },
    "remotes.kick": () => {
      if (sup) { sup.kick(); fsup?.kick(); }
      else attach();
      return { kicked: true };
    },
    "remotes.state": () => ({ remotes: current(), forwards: currentForwards() }),
  };

  return {
    handlers,
    dispose() {
      disposed = true;
      clearTimeout(pending);
      listeners.clear();
      sup?.dispose();
      fsup?.dispose();
      proxies?.dispose();
      db?.close();
    },
  };
}
