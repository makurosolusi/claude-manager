import type { Database } from "bun:sqlite";
import { connect, createServer } from "node:net";
import { CliError } from "../cli.error.ts";
import { loadConfigSync } from "../config/config.store.ts";
import { immediate } from "./nodes.db.ts";
import { getNode } from "./nodes.service.ts";
import { assertRemoteHost, DEFAULT_REMOTE_HOST } from "./nodes.ssh.ts";
import type { ForwardInput, ForwardPatch, PortCheck } from "./nodes.view.types.ts";

// Custom port forwards of a remote: the stored rows (table `forwards`) and the checks of a laptop port. The host runs one supervised ssh -L per row.

/** The dashboard's default port (DEFAULT_DASHBOARD_PORT in dashboard.api.ts, literal so this module does not load the server). */
const DASHBOARD_PORT_DEFAULT = 5757;
/** How many ports above a busy one `nextFreePort` looks at. */
export const SUGGEST_RANGE = 100;
/** Longest forward label. */
export const LABEL_MAX = 60;
/** Longest wait for a connect test: a loopback port that does not answer at once is held by something. */
const CONNECT_TEST_MS = 1_000;
const LOCAL_FAMILIES = ["127.0.0.1", "::1"] as const;
/** Bind errors that mean "taken for us"; and the ones that mean "this machine has no such address family". */
const TAKEN_CODES = new Set(["EADDRINUSE", "EACCES"]);
const NO_FAMILY_CODES = new Set(["EADDRNOTAVAIL", "EAFNOSUPPORT"]);

/** One stored forward joined with its node's ssh alias. */
export interface ForwardRow { node: string; alias: string; localPort: number; remoteHost: string; remotePort: number; label: string | null; pid: number | null; paused: boolean }
/** Whether a laptop port is free on both loopback families; tests replace it. */
export type PortFree = (port: number) => Promise<boolean>;
/** Seams of `addForward`. */
export interface ForwardOpts { portFree?: PortFree; dashboardPort?: () => number }

/** Parses "3000:3000" (laptop port : remote port) or a JSON-ish pair; throws a usage-style CliError. */
export function parseForward(spec: string): { localPort: number; remotePort: number } {
  const m = /^(\d{1,5}):(\d{1,5})$/.exec(spec.trim());
  if (!m) throw new CliError(`invalid forward ${JSON.stringify(spec)}: expected <local>:<remote>, like 3000:3000`);
  return { localPort: assertPort(Number(m[1])), remotePort: assertPort(Number(m[2])) };
}

/** A port 1-65535, or a CliError. */
export function assertPort(p: unknown): number {
  if (typeof p !== "number" || !Number.isInteger(p) || p < 1 || p > 65535) throw new CliError(`invalid port ${JSON.stringify(p)}: expected 1-65535`);
  return p;
}

/** Binds `host:port` and releases it; false when taken; true also when the machine has no such family (IPv6 off). */
function bindFree(port: number, host: string): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.once("error", (err: NodeJS.ErrnoException) => {
      if (err.code && TAKEN_CODES.has(err.code)) resolve(false);
      else if (err.code && NO_FAMILY_CODES.has(err.code)) resolve(true);
      else reject(new CliError(`cannot test laptop port ${port} (${err.code ?? "no code"}: ${err.message}); is binding local ports allowed here?`, 1, "server"));
    });
    srv.listen({ host, port, exclusive: true }, () => srv.close(() => resolve(true)));
  });
}

/** True when something accepts a connection on `host:port`: a server that bound with SO_REUSEADDR passes the bind test but not this one. */
function answers(port: number, host: string): Promise<boolean> {
  return new Promise((resolve) => {
    const s = connect({ host, port });
    const done = (v: boolean) => { clearTimeout(t); s.destroy(); resolve(v); };
    const t = setTimeout(() => done(true), CONNECT_TEST_MS);
    s.once("connect", () => done(true));
    s.once("error", (err: NodeJS.ErrnoException) => done(err.code !== "ECONNREFUSED" && !(err.code && NO_FAMILY_CODES.has(err.code))));
  });
}

/** Free only when 127.0.0.1 and ::1 both bind and refuse a connect: the page's link is http://localhost:<port>, which a browser may send to either. */
export const portFree: PortFree = async (port) => {
  for (const host of LOCAL_FAMILIES) if (await answers(port, host) || !(await bindFree(port, host))) return false;
  return true;
};

/** The first free port above `from` (up to SUGGEST_RANGE of them, never one in `taken`), or null. */
export async function nextFreePort(from: number, free: PortFree = portFree, taken: ReadonlySet<number> = new Set()): Promise<number | null> {
  for (let p = from + 1; p <= Math.min(65535, from + SUGGEST_RANGE); p++) if (!taken.has(p) && await free(p)) return p;
  return null;
}

/** Every laptop port the forwards and the dashboard tunnels of nodes.db hold. */
export function heldPorts(db: Database): Set<number> {
  const rows = db.query<{ localPort: number }, []>("SELECT localPort FROM remotes UNION SELECT localPort FROM forwards").all();
  return new Set(rows.map((r) => r.localPort));
}

/** The stored forwards (of `node` when given), by node and port; a node without an ssh alias has none. */
export function forwardRows(db: Database, node?: string): ForwardRow[] {
  const rows = db.query<Omit<ForwardRow, "paused"> & { paused: number }, [string | null]>(
    "SELECT f.node, n.alias, f.localPort, f.remoteHost, f.remotePort, f.label, f.pid, f.paused FROM forwards f JOIN nodes n ON n.name=f.node WHERE n.alias IS NOT NULL AND (?1 IS NULL OR f.node=?1) ORDER BY f.node, f.localPort",
  ).all(node ?? null);
  return rows.map((r) => ({ ...r, paused: r.paused === 1 }));
}

/** Records the forward's current ssh pid (null when none runs), so a later host can kill an orphan. */
export function setForwardPid(db: Database, node: string, localPort: number, pid: number | null): void {
  db.run("UPDATE forwards SET pid=? WHERE node=? AND localPort=?", [pid, node, localPort]);
}

/** The reason `localPort` may not carry a forward of `node`, or null: held by another remote or forward, the laptop's dashboard, or the remote's own dashboard port. */
function conflict(db: Database, node: string, localPort: number, dashboard: number): string | null {
  if (db.query("SELECT 1 FROM forwards WHERE localPort=?").get(localPort)) return `laptop port ${localPort} is already a forward`;
  if (db.query("SELECT 1 FROM remotes WHERE localPort=?").get(localPort)) return `laptop port ${localPort} is the dashboard tunnel of a remote`;
  if (localPort === dashboard) return `laptop port ${localPort} is this computer's dashboard`;
  if (db.query("SELECT 1 FROM remotes WHERE node=? AND remotePort=?").get(node, localPort)) return `laptop port ${localPort} is the dashboard port of ${node}; a browser on it would count as local there`;
  return null;
}

/** Trims a label: null when empty; refuses control characters and anything over LABEL_MAX. */
function cleanLabel(label: unknown): string | null {
  if (label === undefined || label === null) return null;
  if (typeof label !== "string") throw new CliError("label must be text");
  const t = label.trim();
  if (/[\u0000-\u001f\u007f]/.test(t) || t.length > LABEL_MAX) throw new CliError(`invalid label: at most ${LABEL_MAX} characters, no control characters`);
  return t || null;
}

/** Whether a laptop port is free for a forward, with the next free one; a port in `held` (by a remote or forward) counts as busy. */
export async function checkPort(held: ReadonlySet<number>, port: number, free: PortFree = portFree): Promise<PortCheck> {
  assertPort(port);
  const isFree = !held.has(port) && await free(port);
  return { port, free: isFree, suggested: isFree ? null : await nextFreePort(port, free, held) };
}

/** Stores a forward of `node`; refuses a busy or reserved laptop port with a suggestion. Callers kick the host. */
export async function addForward(db: Database, node: string, input: ForwardInput, o: ForwardOpts = {}): Promise<ForwardRow> {
  const n = getNode(db, node);
  const localPort = assertPort(input.localPort);
  const remotePort = assertPort(input.remotePort);
  const remoteHost = assertRemoteHost(input.remoteHost ?? DEFAULT_REMOTE_HOST);
  const label = cleanLabel(input.label);
  const dashboard = o.dashboardPort?.() ?? loadConfigSync().dashboardPort ?? DASHBOARD_PORT_DEFAULT;
  const refuse = (why: string) => new CliError(`${why}; pick another laptop port`, 1, "conflict");
  const early = conflict(db, node, localPort, dashboard);
  if (early) throw refuse(early);
  const free = o.portFree ?? portFree;
  if (!(await free(localPort))) {
    const next = await nextFreePort(localPort, free, heldPorts(db));
    throw new CliError(`laptop port ${localPort} is in use by another program${next === null ? "" : `; ${next} is free`}`, 1, "conflict");
  }
  try {
    immediate(db, () => {
      const again = conflict(db, node, localPort, dashboard); // another writer may have taken it while the port was tested
      if (again) throw refuse(again);
      db.run("INSERT INTO forwards (node, localPort, remoteHost, remotePort, label, addedAt) VALUES (?,?,?,?,?,?)", [node, localPort, remoteHost, remotePort, label, Date.now()]);
    });
  } catch (err) {
    if (err instanceof CliError) throw err;
    throw new CliError(`could not store the forward ${localPort}:${remotePort} of ${node}: ${(err as Error).message}`, 1, "server");
  }
  return { node, alias: n.alias, localPort, remoteHost, remotePort, label, pid: null, paused: false };
}

/**
 * Changes a stored forward (laptop port, remote port or host, label, paused); only the given fields. A new laptop port gets the checks of
 * `addForward` (held by another forward or remote, the dashboards, in use by a program) and drops the recorded ssh pid, as the host restarts the forward.
 * Throws not_found when there is no such forward. Callers kick the host.
 */
export async function editForward(db: Database, node: string, localPort: number, patch: ForwardPatch, o: ForwardOpts = {}): Promise<ForwardRow> {
  assertPort(localPort);
  const sets: string[] = [];
  const args: (string | number | null)[] = [];
  const set = (col: string, v: string | number | null) => { sets.push(`${col}=?`); args.push(v); };
  if (patch.localPort !== undefined) set("localPort", assertPort(patch.localPort));
  if (patch.remotePort !== undefined) set("remotePort", assertPort(patch.remotePort));
  if (patch.remoteHost !== undefined) set("remoteHost", assertRemoteHost(typeof patch.remoteHost === "string" ? patch.remoteHost : ""));
  if (patch.label !== undefined) set("label", cleanLabel(patch.label));
  if (patch.paused !== undefined) {
    if (typeof patch.paused !== "boolean") throw new CliError("paused must be true or false");
    set("paused", patch.paused ? 1 : 0);
  }
  if (!sets.length) throw new CliError("nothing to change: give localPort, remotePort, remoteHost, label or paused");
  const missing = () => new CliError(`node ${node} has no forward on laptop port ${localPort}; see: claude-manager remotes forward list ${node}`, 1, "not_found");
  if (!db.query("SELECT 1 FROM forwards WHERE node=? AND localPort=?").get(node, localPort)) throw missing();
  const moved = patch.localPort !== undefined && patch.localPort !== localPort;
  const dashboard = o.dashboardPort?.() ?? loadConfigSync().dashboardPort ?? DASHBOARD_PORT_DEFAULT;
  const refuse = (why: string) => new CliError(`${why}; pick another laptop port`, 1, "conflict");
  if (moved) {
    const early = conflict(db, node, patch.localPort!, dashboard);
    if (early) throw refuse(early);
    const free = o.portFree ?? portFree;
    if (!(await free(patch.localPort!))) {
      const next = await nextFreePort(patch.localPort!, free, heldPorts(db));
      throw new CliError(`laptop port ${patch.localPort} is in use by another program${next === null ? "" : `; ${next} is free`}`, 1, "conflict");
    }
    set("pid", null);
  }
  try {
    immediate(db, () => {
      if (moved) { const again = conflict(db, node, patch.localPort!, dashboard); if (again) throw refuse(again); }
      const done = db.run(`UPDATE forwards SET ${sets.join(", ")} WHERE node=? AND localPort=?`, [...args, node, localPort]);
      if (done.changes === 0) throw missing();
    });
  } catch (err) {
    if (err instanceof CliError) throw err;
    throw new CliError(`could not change the forward ${localPort} of ${node}: ${(err as Error).message}`, 1, "server");
  }
  return forwardRows(db, node).find((f) => f.localPort === (patch.localPort ?? localPort))!;
}

/** Removes the forward on laptop port `localPort` of `node`; throws not_found when there is none. Callers kick the host, which stops its ssh. */
export function removeForward(db: Database, node: string, localPort: number): void {
  assertPort(localPort);
  const gone = db.run("DELETE FROM forwards WHERE node=? AND localPort=?", [node, localPort]);
  if (gone.changes === 0) throw new CliError(`node ${node} has no forward on laptop port ${localPort}; see: claude-manager remotes forward list ${node}`, 1, "not_found");
}
