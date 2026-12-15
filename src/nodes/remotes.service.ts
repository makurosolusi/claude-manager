import type { Database } from "bun:sqlite";
import { CliError } from "../cli.error.ts";
import { immediate, principalId } from "./nodes.db.ts";
import { addNode, getNode, noteMachine, remoteStatus, signInWarning, STATUS_TIMEOUT_MS, type NodeRow, type NodesCtx, type RemoteStatus } from "./nodes.service.ts";
import { assertAlias, assertNodeName } from "./nodes.ssh.ts";
import { ipUrl, nameUrl } from "./remotes.label.ts";
import { registerLabel } from "./remotes.register.ts";

// A remote = a node plus the laptop→remote dashboard tunnel the host keeps for it. Shared by the `remotes` CLI and the dashboard API.

/** First laptop port for tunnels: DEFAULT_DASHBOARD_PORT (5757) + 101, literal so the host does not load the dashboard server. */
export const REMOTE_PORT_FIRST = 5858;
/** How many laptop ports tunnels may use, from REMOTE_PORT_FIRST. */
export const REMOTE_PORT_COUNT = 100;

/** One stored tunnel joined with its node's ssh alias; `label` is its <label>.localhost name (unique here), `localhostNames` whether the remote accepted it. */
export interface RemoteRow { name: string; alias: string; localPort: number; remotePort: number; tunnelOn: boolean; pid: number | null; localhostNames: boolean; label: string | null }
/** Whether a laptop port can be bound on 127.0.0.1 now; tests replace it. */
export type CanBind = (port: number) => boolean;

/** Binds 127.0.0.1:port and releases it at once; throws the bind error. */
export type Listen = (port: number) => void;
const bunListen: Listen = (port) => Bun.listen({ hostname: "127.0.0.1", port, socket: { data() {} } }).stop(true);
/** Bind errors that mean "this port is taken for us" (in use, or not ours to bind). */
const TAKEN_CODES = new Set(["EADDRINUSE", "EACCES"]);

/** True when 127.0.0.1:port can be bound now. In use or forbidden = false; any other error (no local binding at all) throws. */
export function canBind(port: number, listen: Listen = bunListen): boolean {
  try {
    listen(port);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code && TAKEN_CODES.has(code)) return false;
    throw new CliError(`cannot test laptop port ${port} for a tunnel (${code ?? "no code"}: ${(err as Error).message}); is binding local ports allowed here?`, 1, "server");
  }
}

/** Every tunnel with its node's alias, by name. */
export function remoteRows(db: Database): RemoteRow[] {
  return db.query<Omit<RemoteRow, "tunnelOn" | "localhostNames"> & { tunnelOn: number; localhostNames: number }, []>(
    "SELECT r.node AS name, n.alias, r.localPort, r.remotePort, r.tunnelOn, r.pid, r.localhostNames, r.label FROM remotes r JOIN nodes n ON n.name=r.node WHERE n.alias IS NOT NULL ORDER BY r.node",
  ).all().map((r) => ({ ...r, tunnelOn: r.tunnelOn === 1, localhostNames: r.localhostNames === 1 }));
}

/** One remote by node name, or null when the node has no tunnel. */
export const remoteOf = (db: Database, name: string): RemoteRow | null => remoteRows(db).find((r) => r.name === name) ?? null;

/** Records the tunnel's current ssh pid (null when none runs), so a later host can kill an orphan. */
export function setRemotePid(db: Database, name: string, pid: number | null): void {
  db.run("UPDATE remotes SET pid=? WHERE node=?", [pid, name]);
}

/** The first laptop port in the tunnel range that no remote holds and that can be bound now; `skip` = ports lost to a race. */
export function pickPort(db: Database, bindable: CanBind = (p) => canBind(p), skip: ReadonlySet<number> = new Set()): number {
  const held = new Set(db.query<{ localPort: number }, []>("SELECT localPort FROM remotes UNION SELECT localPort FROM forwards").all().map((r) => r.localPort));
  for (let p = REMOTE_PORT_FIRST; p < REMOTE_PORT_FIRST + REMOTE_PORT_COUNT; p++) {
    if (!held.has(p) && !skip.has(p) && bindable(p)) return p;
  }
  throw new CliError(`no free laptop port for a tunnel in ${REMOTE_PORT_FIRST}-${REMOTE_PORT_FIRST + REMOTE_PORT_COUNT - 1}`, 1, "conflict");
}

/**
 * Gives `node` a fresh laptop port via `write` (insert or update); another process taking the same port first (UNIQUE) moves on
 * to the next one. Never the remote's own dashboard port: a browser on 127.0.0.1:<that port> would count as local over there.
 */
function claimPort(db: Database, node: string, remotePort: number, write: (port: number) => void, bindable: CanBind): number {
  const lost = new Set<number>([remotePort]);
  for (;;) {
    const port = pickPort(db, bindable, lost);
    try {
      immediate(db, () => write(port));
      return port;
    } catch (e) {
      const m = (e as Error).message;
      if (/UNIQUE.*remotes\.localPort/i.test(m)) { lost.add(port); continue; }
      if (/UNIQUE.*remotes\.node/i.test(m)) throw new CliError(`node ${node} already has a tunnel`, 1, "conflict");
      throw new CliError(`could not store the tunnel of ${node}: ${m}`, 1, "server");
    }
  }
}

/** Stores a tunnel for `node` on a fresh laptop port (see `claimPort`). */
export function insertRemote(db: Database, node: string, remotePort: number, now: number, bindable: CanBind = (p) => canBind(p)): number {
  return claimPort(db, node, remotePort, (port) => db.run("INSERT INTO remotes (node, localPort, remotePort, tunnelOn, addedAt) VALUES (?,?,?,1,?)", [node, port, remotePort, now]), bindable);
}

/** The remote dashboard port from `nodes status --json`; null when an older claude-manager there does not say it. */
function reportedPort(st: RemoteStatus): number | null {
  const p = st.dashboard?.port;
  return Number.isInteger(p) && p! >= 1 && p! <= 65535 ? p! : null;
}

/** Whether the remote's dashboard says it accepts a <name>.localhost Host (older releases do not say, and refuse it). */
const reportsNames = (st: RemoteStatus): boolean => st.dashboard?.localhostNames === true;

/** `reportedPort`, or an error that asks for an upgrade. */
function dashboardPort(st: RemoteStatus, alias: string): number {
  const p = reportedPort(st);
  if (p === null) throw new CliError(`${alias} does not report its dashboard port; upgrade claude-manager on ${alias}`);
  return p;
}

/** Options of `addRemote` and `setTunnel`; tests replace the bind check. */
export interface RemoteOpts { bindable?: CanBind }

/** Turns a node's tunnel on (one status call refreshes the remote port; a node without one gets a laptop port) or off. */
export async function setTunnel(c: NodesCtx, name: string, on: boolean, o: RemoteOpts = {}): Promise<RemoteRow> {
  const n = getNode(c.db, name);
  if (!on) {
    if (!remoteOf(c.db, name)) throw new CliError(`node ${name} has no tunnel; add one with: claude-manager remotes add ${name}`, 1, "not_found");
    c.db.run("UPDATE remotes SET tunnelOn=0 WHERE node=?", [name]);
    return remoteOf(c.db, name)!;
  }
  const st = await remoteStatus(c, n.alias, STATUS_TIMEOUT_MS);
  const remotePort = dashboardPort(st, n.alias);
  const had = remoteOf(c.db, name);
  if (!had) {
    insertRemote(c.db, name, remotePort, c.now(), o.bindable);
    await noteMachine("machine.added", `remote ${name}`, c.now());
  } else if (had.localPort === remotePort) claimPort(c.db, name, remotePort, (port) => c.db.run("UPDATE remotes SET tunnelOn=1, remotePort=?, localPort=? WHERE node=?", [remotePort, port, name]), o.bindable ?? ((p) => canBind(p)));
  else c.db.run("UPDATE remotes SET tunnelOn=1, remotePort=? WHERE node=?", [remotePort, name]);
  await registerLabel(c, name, n.alias, reportsNames(st));
  return remoteOf(c.db, name)!;
}

/**
 * Makes `name` a remote: an unknown node is added first over `alias` (its status answer gives the dashboard port, no second
 * ssh call); a known one gets its tunnel turned on. A new node whose claude-manager is too old stays added, without tunnel, and the warning says why.
 */
export async function addRemote(c: NodesCtx, name: string, alias?: string, o: RemoteOpts = {}): Promise<{ remote: RemoteRow | null; warning: string | null }> {
  if (c.db.query("SELECT 1 FROM nodes WHERE name=?").get(name)) return { remote: await setTunnel(c, name, true, o), warning: null };
  if (!alias) throw new CliError(`node ${name} is new: give its ssh alias with --ssh <alias>`);
  const added = await addNode(c, name, alias, "remote"); // its one machine.added event covers the tunnel too
  let remotePort: number;
  try {
    remotePort = dashboardPort(added.status, alias);
  } catch (e) {
    return { remote: null, warning: [added.warning, `node added without a tunnel: ${(e as Error).message}`].filter(Boolean).join(" ") };
  }
  insertRemote(c.db, name, remotePort, c.now(), o.bindable);
  await registerLabel(c, name, alias, reportsNames(added.status));
  return { remote: remoteOf(c.db, name), warning: added.warning };
}

/** Lowest and highest laptop port `editRemote` accepts: no privileged ports. */
export const EDIT_PORT_MIN = 1024;
export const EDIT_PORT_MAX = 65535;
/** What `editRemote` changes; an absent field is kept. */
export interface RemoteEdit { newName?: string; alias?: string; localPort?: number }
/** Tables whose rows name a node, with that column: a rename moves all of them at once. */
const NODE_COLUMNS = [["nodes", "name"], ["remotes", "node"], ["inbox", "node"], ["sends", "node"], ["forwards", "node"]] as const;

/** Checks that `alias` reaches node `n` (joined to this laptop, same instance when both are known); gives its dashboard port (null when not reported) and sign-in warning. */
async function sameNode(c: NodesCtx, n: NodeRow, alias: string): Promise<{ port: number | null; names: boolean; warning: string | null }> {
  const st = await remoteStatus(c, alias, STATUS_TIMEOUT_MS);
  const me = principalId(c.db);
  if (!st.principals?.some((p) => p.id === me)) throw new CliError(`${alias} answers but has not joined this laptop as a node; is it the machine of ${n.name}?`, 1, "conflict");
  if (n.instanceId && st.instanceId && st.instanceId !== n.instanceId) throw new CliError(`${alias} is another node than ${n.name} (its instance id differs)`, 1, "conflict");
  return { port: reportedPort(st), names: reportsNames(st), warning: signInWarning(st, alias) };
}

/**
 * Changes a node's name, ssh alias or tunnel port. The name is this laptop's label only: the node keeps the name it joined with
 * (its role file, shared by every laptop that follows it), so a rename needs ssh only to register the new <label>.localhost on a remote that accepted the old one. A new alias must answer as the same node.
 * One write transaction re-checks the conflicts and moves the name through nodes, remotes, inbox and sends. Callers kick the host.
 */
export async function editRemote(c: NodesCtx, name: string, e: RemoteEdit, o: RemoteOpts = {}): Promise<{ name: string; alias: string; remote: RemoteRow | null; warning: string | null }> {
  const n = getNode(c.db, name);
  if (e.newName === undefined && e.alias === undefined && e.localPort === undefined) throw new CliError("nothing to change: give a new name, ssh alias or port");
  const had = remoteOf(c.db, name);
  const newName = e.newName === undefined || e.newName === name ? undefined : assertNodeName(e.newName);
  const alias = e.alias === undefined || e.alias === n.alias ? undefined : assertAlias(e.alias);
  const port = e.localPort === undefined || e.localPort === had?.localPort ? undefined : e.localPort;
  const noTunnel = () => new CliError(`node ${name} has no tunnel, so no port to change; add one: claude-manager remotes add ${name}`, 1, "not_found");
  if (port !== undefined) {
    if (!had) throw noTunnel();
    if (!Number.isInteger(port) || port < EDIT_PORT_MIN || port > EDIT_PORT_MAX) throw new CliError(`invalid port ${port}: expected ${EDIT_PORT_MIN}-${EDIT_PORT_MAX}`);
  }
  const conflicts = () => {
    if (newName !== undefined && c.db.query("SELECT 1 FROM nodes WHERE name=?").get(newName)) throw new CliError(`node ${newName} already exists`, 1, "conflict");
    if (port !== undefined && c.db.query("SELECT 1 FROM remotes WHERE localPort=? AND node<>?").get(port, name)) throw new CliError(`laptop port ${port} is used by another remote`, 1, "conflict");
    if (port !== undefined && c.db.query("SELECT 1 FROM forwards WHERE localPort=?").get(port)) throw new CliError(`laptop port ${port} is used by a port forward`, 1, "conflict");
  };
  conflicts();
  if (port !== undefined && !(o.bindable ?? ((p) => canBind(p)))(port)) throw new CliError(`laptop port ${port} is in use by another program`, 1, "conflict");
  const checked = alias === undefined ? null : await sameNode(c, n, alias);
  // Everything is checked again under the write lock: the ssh call gave other writers time to add, move or drop rows.
  const write = () => {
    getNode(c.db, name);
    conflicts();
    const cur = remoteOf(c.db, name);
    if (port !== undefined && !cur) throw noTunnel();
    const localPort = port ?? cur?.localPort;
    const remotePort = checked?.port ?? cur?.remotePort;
    if (cur && localPort === remotePort) throw new CliError(`laptop port ${localPort} is the dashboard port of ${name}; a browser on it would count as local there. Pick another port`, 1, "conflict");
    if (alias !== undefined) c.db.run("UPDATE nodes SET alias=? WHERE name=?", [alias, name]);
    if (cur) c.db.run("UPDATE remotes SET localPort=?, remotePort=? WHERE node=?", [localPort!, remotePort!, name]);
    if (newName !== undefined) for (const [table, col] of NODE_COLUMNS) c.db.run(`UPDATE ${table} SET ${col}=? WHERE ${col}=?`, [newName, name]);
  };
  try {
    immediate(c.db, write);
  } catch (err) {
    if (err instanceof CliError) throw err;
    const m = (err as Error).message;
    if (/UNIQUE/i.test(m)) throw new CliError(`could not edit ${name}: its new name or port was taken meanwhile (${m})`, 1, "conflict");
    throw new CliError(`could not store the edit of ${name}: ${m}`, 1, "server");
  }
  const now = newName ?? name;
  if (newName !== undefined) {
    // Running managers know machines by name: the old one is gone, the new one reachable.
    await noteMachine("machine.removed", `node ${name}`, c.now());
    await noteMachine("machine.added", `node ${newName}`, c.now());
  }
  // A new address or name re-registers the label (a rename gets the new name's label). Without a fresh status, only a remote that
  // accepted its old label is asked; an older one just keeps 127.0.0.1.
  if ((checked || newName !== undefined) && remoteOf(c.db, now)) await registerLabel(c, now, alias ?? n.alias, checked?.names ?? had?.localhostNames === true, newName !== undefined);
  return { name: now, alias: alias ?? n.alias, remote: remoteOf(c.db, now), warning: checked?.warning ?? null };
}

/** The laptop address of a remote's tunnel: http://<label>.localhost:<port>/ when the remote accepted its label, else http://127.0.0.1:<port>/. */
export const remoteUrl = (r: Pick<RemoteRow, "localPort" | "localhostNames" | "label">): string => (r.localhostNames && r.label ? nameUrl(r.label, r.localPort) : ipUrl(r.localPort));
/** The same tunnel by IP (http://127.0.0.1:<port>/), for browsers that cannot resolve *.localhost. */
export const remoteIpUrl = (r: Pick<RemoteRow, "localPort">): string => ipUrl(r.localPort);

/** This machine's own dashboard, for `nodes status --json`: the port it listens on (or would) and whether it runs. */
export async function localDashboard(): Promise<{ port: number; running: boolean; localhostNames: true }> {
  const [{ runningDashboard }, { loadConfigSync }, { DEFAULT_DASHBOARD_PORT }] = await Promise.all([
    import("../control/control.call.ts"), import("../config/config.store.ts"), import("../server/dashboard.api.ts"),
  ]);
  const entry = runningDashboard();
  // localhostNames: this release accepts a tunnelled Host of <name>.localhost (write.guard.ts isTunnelRequest).
  return { port: entry?.port ?? loadConfigSync().dashboardPort ?? DEFAULT_DASHBOARD_PORT, running: entry !== null, localhostNames: true };
}
