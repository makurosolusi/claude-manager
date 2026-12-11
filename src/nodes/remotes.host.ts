import type { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import type { HostHandlers } from "../host/host.socket.ts";
import type { HostEvent } from "../host/host.types.ts";
import { nodesDir, openNodesDb } from "./nodes.db.ts";
import type { TunnelView } from "./nodes.view.types.ts";
import { runSsh, type RunSsh } from "./nodes.ssh.ts";
import { registerLabel } from "./remotes.register.ts";
import { remoteRows, setRemotePid } from "./remotes.service.ts";
import { startRemotesSupervisor, type RemotesSupervisorDeps } from "./remotes.supervisor.ts";

/** Changes within this window reach `remotes.subscribe` connections as one push. */
export const PUSH_COALESCE_MS = 250;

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
}

/**
 * Runs the dashboard tunnel supervisor in the host and serves `remotes.subscribe|kick|state`. A machine without nodes.db
 * starts nothing until a `remotes.kick` finds one. Never throws: failures are logged.
 */
export function startRemotes(d: RemotesHostDeps): { dispose(): void; handlers: HostHandlers } {
  const openDb = d.openDb ?? (() => (existsSync(join(nodesDir(), "nodes.db")) ? openNodesDb() : null));
  let db: Database | null = null;
  let sup: ReturnType<typeof startRemotesSupervisor> | undefined;
  let disposed = false;
  let pending: ReturnType<typeof setTimeout> | undefined;
  const listeners = new Set<(e: HostEvent) => void>();
  const current = (): TunnelView[] => sup?.views() ?? [];

  function flush(): void {
    pending = undefined;
    const event: HostEvent = { type: "remotes", remotes: current() };
    for (const push of listeners) push(event);
  }

  function attach(): void {
    if (disposed || sup) return;
    try {
      db ??= openDb();
      if (!db) return;
      const h = db;
      sup = startRemotesSupervisor({
        rows: () => remoteRows(h), savePid: (name, pid) => setRemotePid(h, name, pid),
        onChange: () => { if (!disposed && listeners.size) pending ??= setTimeout(flush, PUSH_COALESCE_MS); },
        notice: d.notice, withdraw: d.withdraw, log: d.log,
        registerLabel: (name, alias) => registerLabel({ db: h, ssh: d.ssh ?? ((a, r, o) => runSsh(a, r, o)), now: Date.now, host: hostname() }, name, alias, true),
        ...d.supervisor,
      });
    } catch (err) {
      d.log(`remotes host start failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  attach();

  const handlers: HostHandlers = {
    "remotes.subscribe": (_args, ctx) => {
      ctx.push({ type: "remotes", remotes: current() });
      listeners.add(ctx.push);
      ctx.onClose(() => listeners.delete(ctx.push));
      return { subscribed: true };
    },
    "remotes.kick": () => {
      if (sup) sup.kick();
      else attach();
      return { kicked: true };
    },
    "remotes.state": () => ({ remotes: current() }),
  };

  return {
    handlers,
    dispose() {
      disposed = true;
      clearTimeout(pending);
      listeners.clear();
      sup?.dispose();
      db?.close();
    },
  };
}
