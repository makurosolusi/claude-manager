import type { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { markTick } from "../host/host.lag.ts";
import { loadConfigSync } from "../config/config.store.ts";
import type { AutoLinker } from "./nodes.autolink.ts";
import { nodesDir, openNodesDb } from "./nodes.db.ts";
import { nodesSettings } from "./nodes.config.ts";
import { startEscalation } from "./nodes.escalate.ts";
import { readRole } from "./nodes.role.ts";
import { startSupervisor, type SupervisorDeps } from "./nodes.supervisor.ts";
import type { IngestResult } from "./nodes.inbox.ts";
import type { OutboxItem } from "./nodes.types.ts";
import { startWake, type WakeRunner } from "./nodes.wake.ts";
import type { HostEvent } from "../host/host.types.ts";
import type { OpenLink } from "../messages/messages.apps.ts";
import { defaultPeerTarget, goesOnAs, peerInjector, type PeerRegistry } from "../host/peer.inject.ts";

/** How often the host notice is recomputed (it is also recomputed after every ingest). */
export const NOTICE_TICK_MS = 60_000;
const REPORTS = "nodes.reports";
const INCOMPATIBLE = "nodes.incompatible";
const AUTH = "nodes.auth";
/** Least gap between notice recomputes driven by ingest, so a flooding node cannot make the host query on every envelope. */
export const INGEST_REFRESH_MS = 1000;
const AUTH_ERR = /authentication failed/i;

export interface NodesHostDeps {
  notifyCommand: string[] | null;
  log: (line: string) => void;
  notice: (code: string, message: string) => void;
  withdraw: (code: string) => void;
  /** Test seam for the ssh child. */
  spawn?: SupervisorDeps["spawn"];
  /** Told to each node so it leaves its news to this machine's Central; see SupervisorDeps. */
  centralSpeaks?: SupervisorDeps["centralSpeaks"];
  /** The messages hub; see SupervisorDeps. */
  link?: OpenLink;
  /**
   * Reports newly stored from a node (the Telegram relay); returns the ids of the handed-over ones it filed. A throw is logged
   * and does not stop the notice refresh.
   */
  onReports?: (node: string, items: OutboxItem[]) => string[] | void;
  /** The host's managers, woken about a node report or reply (nodes.wake.ts); `paused` = budget-paused. Absent = no wakes. */
  peers?: { reg: PeerRegistry; paused: (id: string) => boolean };
  /** Links each node as one of the owner's own contacts (peers), once; absent = nodes are not linked. */
  autoLink?: AutoLinker;
}

/** What `startNodes` returns: `onHostEvent` feeds the wake runner's loop-guard reset. */
export interface NodesHost { dispose(): void; onHostEvent(e: HostEvent): void }

const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;

/** Notice lines per code from the laptop db; counts and node names only, never report text. */
function noticeLines(db: Database): Record<string, string> {
  const out: Record<string, string> = {};
  const reports = db.query<{ node: string; total: number; blockers: number }, []>(
    "SELECT node, COUNT(*) AS total, SUM(kind='blocker') AS blockers FROM inbox WHERE ackedAt IS NULL GROUP BY node ORDER BY node").all();
  if (reports.length) out[REPORTS] = `${reports.map((r) => `${r.node}: ${plural(r.total, "new report")}${r.blockers ? ` (${plural(r.blockers, "blocker")})` : ""}`).join("; ")}. Run \`claude-manager nodes digest\``;
  const nodes = db.query<{ name: string; alias: string | null; state: string; lastError: string | null }, []>("SELECT name, alias, state, lastError FROM nodes ORDER BY name").all();
  const bad = nodes.filter((n) => n.state === "incompatible");
  if (bad.length) out[INCOMPATIBLE] = `${bad.map((n) => n.name).join(", ")}: incompatible claude-manager version. Upgrade claude-manager there, then \`claude-manager nodes rm ${bad[0]!.name}\` and \`nodes add\` it again`;
  const auth = nodes.filter((n) => n.state === "backoff" && n.lastError && AUTH_ERR.test(n.lastError));
  if (auth.length) out[AUTH] = `${auth.map((n) => n.name).join(", ")}: ssh authentication failed. Load the key (\`ssh-add\`) and check \`ssh ${auth[0]!.alias ?? auth[0]!.name} true\``;
  return out;
}

/**
 * Runs the laptop supervisor (when nodes are registered) and the node escalation (when role.json exists) inside the host.
 * A machine with neither does nothing and never creates nodes.db. Never throws: failures are logged.
 */
export function startNodes(d: NodesHostDeps): NodesHost {
  const noop = { dispose() {}, onHostEvent() {} };
  if (process.platform === "win32") return noop;
  let db: Database | undefined;
  let wake: WakeRunner | undefined;
  let supervisor: { dispose(): void } | undefined;
  let escalation: { dispose(): void } | undefined;
  let nodeStarted = false;
  let disposed = false;
  let attaching = false;
  let lastIngestRefresh = 0;
  let pending: ReturnType<typeof setTimeout> | undefined;
  const shown = new Map<string, string>();

  const hasNodes = (h: Database) => h.query("SELECT 1 FROM nodes LIMIT 1").get() !== null;
  const dbFile = join(nodesDir(), "nodes.db");

  function show(lines: Record<string, string>): void {
    for (const code of [REPORTS, INCOMPATIBLE, AUTH]) {
      const msg = lines[code];
      if (shown.get(code) === msg) continue;
      d.withdraw(code);
      shown.delete(code);
      if (msg) { d.notice(code, msg); shown.set(code, msg); }
    }
  }

  function refresh(): void {
    markTick("nodes.refresh");
    // The supervisor reports its first states while it is being built; that re-entry must not start a second one.
    if (disposed || attaching) return;
    try {
      attaching = true;
      attach();
      attaching = false;
      if (supervisor && db) {
        show(noticeLines(db));
        // Fire and forget: the linker never throws and runs one round at a time, so a slow ssh does not hold the refresh.
        void d.autoLink?.link(db.query<{ name: string; alias: string }, []>("SELECT name, alias FROM nodes WHERE alias IS NOT NULL").all());
      }
    } catch (err) {
      attaching = false;
      d.log(`nodes host refresh failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  function refreshAfterIngest(): void {
    const wait = lastIngestRefresh + INGEST_REFRESH_MS - Date.now();
    if (wait <= 0) { lastIngestRefresh = Date.now(); refresh(); return; }
    // the trailing call keeps the notice current after a burst
    pending ??= setTimeout(() => { pending = undefined; lastIngestRefresh = Date.now(); refresh(); }, wait);
  }

  function onIngest(node: string, res: IngestResult): string[] {
    let filed: string[] = [];
    if (res.items.length && d.onReports) {
      try { filed = d.onReports(node, res.items) ?? []; } catch (err) { d.log(`nodes host: report hook failed for ${node}: ${err instanceof Error ? err.message : String(err)}`); }
    }
    if (res.items.length) wake?.onIngest(node, res.items);
    refreshAfterIngest();
    return filed;
  }

  /** Starts whichever parts this machine now qualifies for; a first `nodes add` after boot is picked up here. */
  function attach(): void {
    const role = nodeStarted ? null : readRole();
    if (role) {
      db ??= openNodesDb();
      escalation = startEscalation({ db, settings: nodesSettings(loadConfigSync()), notifyCommand: d.notifyCommand, now: Date.now, log: d.log, nodeName: role.nodeName });
      nodeStarted = true;
    }
    if (!supervisor && (db || existsSync(dbFile))) {
      db ??= openNodesDb();
      const peers = d.peers;
      if (peers && !wake) wake = startWake({ db, inject: peerInjector(peers.reg, peers.paused), defaultTarget: () => defaultPeerTarget(peers.reg.list()),
        known: (id) => peers.reg.list().some((m) => m.id === id), goesOn: (id) => goesOnAs(peers.reg.list(), id), now: Date.now, log: d.log });
      if (!hasNodes(db)) return;
      supervisor = startSupervisor({ db, log: d.log, spawn: d.spawn, centralSpeaks: d.centralSpeaks, link: d.link, nodes: () => db!.query<{ name: string; alias: string }, []>("SELECT name, alias FROM nodes WHERE alias IS NOT NULL").all(), onIngest, onState: refresh });
    }
  }

  const timer = setInterval(refresh, NOTICE_TICK_MS);
  timer.unref?.();
  refresh();

  return {
    onHostEvent: (e) => wake?.onHostEvent(e),
    dispose() {
      disposed = true;
      clearInterval(timer);
      clearTimeout(pending);
      wake?.dispose();
      supervisor?.dispose();
      escalation?.dispose();
      for (const code of shown.keys()) d.withdraw(code);
      shown.clear();
      db?.close();
    },
  };
}
