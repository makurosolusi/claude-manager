import { CliError } from "../cli.error.ts";
import type { Config } from "../config/config.store.ts";
import { loadManifest } from "../install/install.manifest.ts";
import { SESSION_ID_RE } from "../policy/policy.agents.ts";
import { nodePolicyFs } from "../policy/policy.eval.paths.ts";
import { grantOverlays } from "../policy/policy.grant.ts";
import { MANAGER_BY_PREFIX, managerOf, type Overlay, readOverlays, updateOverlays } from "../policy/policy.overlays.ts";
import { MAIN_ROW } from "../policy/policy.presets.ts";
import { appendApprovalAudit, type ApprovalAuditLine } from "./approvals.audit.ts";
import type { HostHandlers } from "./host.socket.ts";
import type { HostEvent } from "./host.types.ts";
import { divisionManagerAgents } from "../config/config.divisions.ts";
import { DEFAULT_AGENT } from "./manager.spawn.ts";

// Overlay verbs on the host (v2.0.0): `grants.set/list/revoke` read and write `host/overlays.json` (policy.overlays.ts),
// the file the hook reads. A manager grant is valid only inside the owner's delegation scope and TTL (policy.grant.ts).

export { DEFAULT_GRANT_TTL_MIN, POLICY_OFF } from "../policy/policy.grant.ts";
const NAME_RE = /^[A-Za-z0-9_.:-]{1,64}$/;
const notFound = (what: string) => new CliError(`${what} not found`, 1, "not_found");
const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));

export interface HostGrantsDeps {
  loadConfig: () => Config | Promise<Config>;
  /** Ids of the managers the host knows; any other id is a 404. */
  managers: () => string[];
  /** The agent row a manager runs as (`--agent <row>`), so it can never grant that row to its own workers. */
  agentOf?: (managerId: string) => string | undefined;
  emit: (e: HostEvent) => void;
  log: (line: string) => void;
  /** Defaults to `appendApprovalAudit`. */
  audit?: (line: ApprovalAuditLine) => string | null;
  now?: () => Date;
  /** Rows a main session reads, which no manager may grant; defaults to `mainSessionRows`. */
  mainRows?: (config: Config) => Promise<string[]>;
}

/** main, the host managers' agent row and every installed main agent (`install --main-agent`): rows main sessions read. */
export async function mainSessionRows(config?: Config): Promise<string[]> {
  const installs = Object.values((await loadManifest()).installs);
  return [MAIN_ROW, DEFAULT_AGENT, ...divisionManagerAgents(config), ...installs.flatMap((r) => (r.mainAgent ? [r.mainAgent] : []))];
}

/** Who revokes: the manager itself (no `by`, or "mcp"), else the owner as `owner` or `owner:<device>`. */
function byOf(v: unknown, managerId: string | undefined): string {
  if ((v === undefined || v === "mcp") && managerId) return `${MANAGER_BY_PREFIX}${managerId}`;
  if (typeof v === "string" && /^owner(:[A-Za-z0-9_.:-]{1,64})?$/.test(v)) return v;
  throw new CliError('by must be "mcp" (with managerId), "owner" or "owner:<device>"');
}

/** The overlay service behind the `grants.*` verbs. */
export class HostGrants {
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly d: HostGrantsDeps) {}

  handlers(): HostHandlers {
    return {
      "grants.set": (args) => this.set(args),
      "grants.list": (args) => this.list(args),
      "grants.revoke": (args) => this.revoke(args),
    };
  }

  /**
   * `grants.set`: one manager overlay per cap on worker row `agentType`, each checked against the delegation scope and
   * TTL. A main-session row (main, manager, an installed main agent) is refused.
   */
  async set(args: unknown): Promise<{ overlays: Overlay[] }> {
    const a = isRecord(args) ? args : {};
    const managerId = this.known(a.managerId);
    const config = await this.d.loadConfig();
    const mainRows = await (this.d.mainRows ?? mainSessionRows)(config);
    const req = {
      managerId, row: a.row ?? a.agentType, caps: a.caps, ttlMin: a.ttlMin, reason: a.reason, mainRows,
      ownRow: this.d.agentOf?.(managerId), escalate: "ask the owner with request_policy_change",
    };
    grantOverlays(req, config, this.now()); // refuse before queueing; checked again at write time
    return this.serial(async () => {
      const now = this.now();
      const added = grantOverlays(req, config, now);
      await updateOverlays(nodePolicyFs, (list) => [...list, ...added], now);
      for (const o of added) this.audit("grants.set", "grant", managerId, o, now);
      this.d.emit({ type: "grants", managerId });
      return { overlays: added };
    });
  }

  /** `grants.list`: active overlays; one manager's own with `managerId`, else every source. */
  list(args: unknown): { overlays: Overlay[] } {
    const managerId = isRecord(args) && args.managerId !== undefined ? this.known(args.managerId) : undefined;
    return { overlays: this.active().filter((o) => managerId === undefined || managerOf(o) === managerId) };
  }

  /**
   * `grants.revoke`: one overlay by `id` (404 unknown or expired) or all with `all: true`. With `managerId`, only that
   * manager's (a manager, `by` "mcp", always names itself); the owner without it may revoke any overlay.
   */
  async revoke(args: unknown): Promise<{ revoked: number }> {
    const a = isRecord(args) ? args : {};
    const managerId = a.managerId === undefined ? undefined : this.known(a.managerId);
    const by = byOf(a.by, managerId);
    const id = a.id;
    if (id !== undefined && (typeof id !== "string" || !NAME_RE.test(id))) throw new CliError("id must be an overlay id");
    if ((id === undefined) === (a.all !== true)) throw new CliError("give either id or all: true");
    const mine = (o: Overlay) => managerId === undefined || managerOf(o) === managerId;
    return this.serial(async () => {
      const now = this.now();
      const gone = this.active().filter((o) => mine(o) && (id === undefined || o.id === id));
      if (id !== undefined && !gone.length) throw notFound(`overlay ${id}`);
      const ids = new Set(gone.map((o) => o.id));
      await updateOverlays(nodePolicyFs, (list) => list.filter((o) => !ids.has(o.id)), now);
      for (const o of gone) this.audit("grants.revoke", "revoke", managerOf(o) ?? "-", o, now, by);
      for (const m of new Set(gone.map((o) => managerOf(o) ?? ""))) this.d.emit({ type: "grants", managerId: m });
      return { revoked: gone.length };
    });
  }

  /** Drops a forgotten manager's overlays. Never throws: the manager is already gone, so a failure is logged. */
  forget(managerId: string): Promise<void> {
    return this.serial(async () => {
      await updateOverlays(nodePolicyFs, (list) => list.filter((o) => managerOf(o) !== managerId), this.now());
      this.d.emit({ type: "grants", managerId });
    }).catch((err: unknown) => this.d.log(`overlays of forgotten manager ${managerId}: ${msg(err)}`));
  }

  private now(): Date {
    return this.d.now?.() ?? new Date();
  }

  private known(id: unknown): string {
    if (typeof id !== "string" || !SESSION_ID_RE.test(id) || !this.d.managers().includes(id)) throw notFound(`manager ${String(id)}`);
    return id;
  }

  private active(): Overlay[] {
    const t = this.now().getTime();
    return readOverlays(nodePolicyFs).filter((o) => Date.parse(o.until) > t);
  }

  private audit(tool: string, decision: "grant" | "revoke", managerId: string, o: Overlay, now: Date, by = o.by): void {
    const failure = (this.d.audit ?? appendApprovalAudit)({
      ts: now.toISOString(), approval_id: o.id, manager_id: managerId, tool, kind: "grant", decision, by, latency_ms: 0,
      agent_type: o.row, caps: [o.cap], until: o.until, ...(o.reason ? { reason: o.reason } : {}),
    });
    if (failure) this.d.log(failure);
  }

  /** Runs `fn` after every earlier write; its error reaches only its own caller. */
  private serial<T>(fn: () => T | Promise<T>): Promise<T> {
    const run = this.queue.then(fn);
    // The queue only orders writes: a failed one was already reported to its caller through `run`.
    this.queue = run.then(() => undefined, () => undefined);
    return run;
  }
}
