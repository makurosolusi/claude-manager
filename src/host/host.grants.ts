import { CliError } from "../cli.error.ts";
import type { Config } from "../config/config.store.ts";
import { loadManifest } from "../install/install.manifest.ts";
import { SESSION_ID_RE } from "../policy/policy.agents.ts";
import { delegationOf } from "../policy/policy.delegation.ts";
import { nodePolicyFs } from "../policy/policy.eval.paths.ts";
import {
  delegationProblem, MANAGER_BY_PREFIX, managerOf, type Overlay, OVERLAY_REASON_MAX, readOverlays, updateOverlays,
} from "../policy/policy.overlays.ts";
import { CAPABILITIES, isCapability, MAIN_ROW } from "../policy/policy.presets.ts";
import type { Capability } from "../policy/policy.types.ts";
import { appendApprovalAudit, type ApprovalAuditLine } from "./approvals.audit.ts";
import type { HostHandlers } from "./host.socket.ts";
import type { HostEvent } from "./host.types.ts";
import { DEFAULT_AGENT } from "./manager.spawn.ts";

// Overlay verbs on the host (v2.0.0): `grants.set/list/revoke` read and write `host/overlays.json` (policy.overlays.ts),
// the file the hook reads. A manager grant is valid only inside the owner's delegation scope and TTL.

/** Grant length when the manager names none (capped at the delegation's maxTtlMin). */
export const DEFAULT_GRANT_TTL_MIN = 120;
const NAME_RE = /^[A-Za-z0-9_.:-]{1,64}$/;
const MINUTE_MS = 60_000;
const notFound = (what: string) => new CliError(`${what} not found`, 1, "not_found");
const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));
export const POLICY_OFF = "the policy is off, so grants have no effect; ask the owner to turn the policy on";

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
  mainRows?: () => Promise<string[]>;
}

/** main, the host managers' agent row and every installed main agent (`install --main-agent`): rows main sessions read. */
export async function mainSessionRows(): Promise<string[]> {
  const installs = Object.values((await loadManifest()).installs);
  return [MAIN_ROW, DEFAULT_AGENT, ...installs.flatMap((r) => (r.mainAgent ? [r.mainAgent] : []))];
}

function capsOf(v: unknown): Capability[] {
  if (!Array.isArray(v) || !v.length) throw new CliError("caps must list at least one capability");
  const bad = v.find((c) => !isCapability(c));
  if (bad !== undefined) throw new CliError(`unknown capability ${JSON.stringify(bad)}; known: ${CAPABILITIES.join(", ")}`);
  return [...new Set(v as Capability[])];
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
    const row = a.row ?? a.agentType;
    if (typeof row !== "string" || !NAME_RE.test(row)) throw new CliError("agentType must be 1 to 64 letters, digits or _.:-");
    // A manager grant on a row a main session reads would lift the manager itself (or the owner's own session).
    if ((await (this.d.mainRows ?? mainSessionRows)()).includes(row)) {
      throw new CliError(`agentType "${row}" is a main-session row; managers grant only worker rows. Ask the owner with request_policy_change`);
    }
    if (this.d.agentOf?.(managerId) === row) throw new CliError(`agentType "${row}" is the row this manager runs as; a manager never grants itself. Ask the owner with request_policy_change`);
    const caps = capsOf(a.caps);
    const reason = typeof a.reason === "string" ? a.reason.trim().slice(0, OVERLAY_REASON_MAX) : "";
    const config = await this.d.loadConfig();
    if (!config.policy?.enabled) throw new CliError(POLICY_OFF, 1, "conflict");
    const scope = delegationOf(config.policy);
    const ttlMin = a.ttlMin === undefined ? Math.min(DEFAULT_GRANT_TTL_MIN, scope.maxTtlMin) : a.ttlMin;
    if (typeof ttlMin !== "number" || !Number.isFinite(ttlMin) || ttlMin <= 0) throw new CliError("ttlMin must be a positive number of minutes");
    return this.serial(() => {
      const now = this.now();
      const until = new Date(now.getTime() + ttlMin * MINUTE_MS).toISOString();
      const added = caps.map((cap): Overlay => ({
        id: crypto.randomUUID(), row, cap, until, by: `${MANAGER_BY_PREFIX}${managerId}`, ...(reason ? { reason } : {}),
      }));
      for (const o of added) {
        const why = delegationProblem(o, scope, now);
        if (why) throw new CliError(`${why}; ask the owner with request_policy_change`);
      }
      updateOverlays(nodePolicyFs, (list) => [...list, ...added], now);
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
    return this.serial(() => {
      const now = this.now();
      const gone = this.active().filter((o) => mine(o) && (id === undefined || o.id === id));
      if (id !== undefined && !gone.length) throw notFound(`overlay ${id}`);
      const ids = new Set(gone.map((o) => o.id));
      updateOverlays(nodePolicyFs, (list) => list.filter((o) => !ids.has(o.id)), now);
      for (const o of gone) this.audit("grants.revoke", "revoke", managerOf(o) ?? "-", o, now, by);
      for (const m of new Set(gone.map((o) => managerOf(o) ?? ""))) this.d.emit({ type: "grants", managerId: m });
      return { revoked: gone.length };
    });
  }

  /** Drops a forgotten manager's overlays. Never throws: the manager is already gone, so a failure is logged. */
  forget(managerId: string): Promise<void> {
    return this.serial(() => {
      updateOverlays(nodePolicyFs, (list) => list.filter((o) => managerOf(o) !== managerId), this.now());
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
  private serial<T>(fn: () => T): Promise<T> {
    const run = this.queue.then(fn);
    // The queue only orders writes: a failed one was already reported to its caller through `run`.
    this.queue = run.then(() => undefined, () => undefined);
    return run;
  }
}
