import { CliError } from "../cli.error.ts";
import type { Config } from "../config/config.store.ts";
import { SESSION_ID_RE } from "../policy/policy.agents.ts";
import { delegateScope, delegationOf } from "../policy/policy.delegation.ts";
import { nodePolicyFs } from "../policy/policy.eval.ts";
import {
  DEFAULT_GRANT_TTL_MIN, GRANT_TTL_MAX_MIN, GRANTS_MAX_CHARS, GRANTS_VERSION, grantScope, grantsPath, NO_GRANT_ROWS, readGrants,
} from "../policy/policy.grants.ts";
import { CAPABILITIES, isCapability } from "../policy/policy.presets.ts";
import type { Capability, Grant } from "../policy/policy.types.ts";
import { appendApprovalAudit, type ApprovalAuditLine } from "./approvals.audit.ts";
import type { HostHandlers } from "./host.socket.ts";
import type { HostEvent } from "./host.types.ts";
import { writeWorkersJson } from "./workers.unsafe.ts";

// Manager grants (v0.7.0), host side: the single writer of `host/grants/<managerId>.json`, which the policy hook reads
// (`findGrant`). Every write goes through one serial queue; expired grants are pruned on each write.

/** Grants one manager may set per rolling hour. */
export const GRANTS_PER_HOUR = 30;
/** Unexpired grants one manager may hold at once. */
export const GRANTS_ACTIVE_MAX = 20;
/** A grant's reason, as the manager writes it (the MCP tool has the same limit). */
export const GRANT_REASON_MAX = 300;
/** Capabilities in one grant (the MCP tool has the same limit; enforced here too, since any socket client can call `grants.set`). */
export const GRANT_CAPS_MAX = 4;
/** Worker type and id: identifier-like and short, so a grant audit line (with its reason) fits `AUDIT_LINE_MAX_BYTES`. */
const NAME_RE = /^[A-Za-z0-9_.:-]{1,40}$/;
const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const notFound = (what: string) => new CliError(`${what} not found`, 1, "not_found");
const conflict = (what: string) => new CliError(what, 1, "conflict");
const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));
/** Characters `s` takes inside the grants file's JSON (without its quotes). */
const escapedLength = (s: string) => JSON.stringify(s).length - 2;
export const POLICY_OFF = "the policy is off, so grants have no effect; ask the owner to turn the policy on";

export interface HostGrantsDeps {
  loadConfig: () => Config | Promise<Config>;
  /** Ids of the managers the host knows; any other id is a 404. */
  managers: () => string[];
  emit: (e: HostEvent) => void;
  log: (line: string) => void;
  /** Defaults to `appendApprovalAudit`. */
  audit?: (line: ApprovalAuditLine) => string | null;
  now?: () => Date;
}

function name(v: unknown, field: string): string {
  if (typeof v !== "string" || !NAME_RE.test(v)) throw new CliError(`${field} must be 1 to 40 letters, digits or _.:-`);
  return v;
}

function capsOf(v: unknown): Capability[] {
  if (!Array.isArray(v) || !v.length || v.length > GRANT_CAPS_MAX) throw new CliError(`caps must list 1 to ${GRANT_CAPS_MAX} capabilities`);
  const bad = v.find((c) => !isCapability(c));
  if (bad !== undefined) throw new CliError(`unknown capability ${JSON.stringify(bad)}; known: ${CAPABILITIES.join(", ")}`);
  if (new Set(v).size !== v.length) throw new CliError("caps lists a capability twice");
  return v as Capability[];
}

/** Who acts: the manager itself over its MCP server (no `by`, or "mcp"), else the owner as `owner` or `owner:<device>`. */
function byOf(v: unknown, managerId: string): string {
  if (v === undefined || v === "mcp") return `manager:${managerId}`;
  if (typeof v === "string" && (v === `manager:${managerId}` || /^owner(:[A-Za-z0-9_.:-]{1,64})?$/.test(v))) return v;
  throw new CliError('by must be "mcp", "manager:<managerId>", "owner" or "owner:<device>"');
}

/** The manager grants service behind the `grants.*` verbs. */
export class HostGrants {
  private queue: Promise<unknown> = Promise.resolve();
  /** Set times per manager within the last hour, for GRANTS_PER_HOUR. Memory only: a host restart resets the window. */
  private recent = new Map<string, number[]>();

  constructor(private readonly d: HostGrantsDeps) {}

  handlers(): HostHandlers {
    return {
      "grants.set": (args) => this.set(args),
      "grants.list": (args) => this.list(args),
      "grants.revoke": (args) => this.revoke(args),
    };
  }

  /** `grants.set`: validates against the manager's delegated scope and the limits, then appends the grant. */
  async set(args: unknown): Promise<{ grant: Grant }> {
    const a = isRecord(args) ? args : {};
    const managerId = this.known(a.managerId);
    const agentType = name(a.agentType, "agentType");
    if (NO_GRANT_ROWS.includes(agentType)) throw new CliError(`"${agentType}" is reserved: grants never target the owner's session or a manager`);
    const agentId = a.agentId === undefined ? undefined : name(a.agentId, "agentId");
    const caps = capsOf(a.caps);
    const reason = typeof a.reason === "string" ? a.reason.trim() : "";
    // Measured as stored (JSON-escaped), so GRANTS_ACTIVE_MAX grants with the longest reasons always fit GRANTS_MAX_CHARS.
    if (!reason || escapedLength(reason) > GRANT_REASON_MAX) {
      throw new CliError(`reason must be 1 to ${GRANT_REASON_MAX} characters (quotes, backslashes and control characters count double or more)`);
    }
    const by = byOf(a.by, managerId);
    const config = await this.d.loadConfig();
    if (!config.policy?.enabled) throw conflict(POLICY_OFF);
    const delegation = delegationOf(config.policy);
    // The host does not see the manager's permission mode, so `push` is accepted whenever delegation is on; the hook
    // honours it only when the session really runs in bypassPermissions (`findGrant` checks the cap against its scope).
    const scope = grantScope(delegateScope(config.policy), managerId, true);
    const outside = caps.filter((c) => !scope.includes(c));
    if (outside.length) throw new CliError(`outside the delegated scope: ${outside.join(", ")}; ask the owner with request_policy_change (permanent: true)`);
    const ttlCap = Math.min(delegation.maxTtlMin, GRANT_TTL_MAX_MIN);
    const ttlMin = a.ttlMin === undefined ? Math.min(DEFAULT_GRANT_TTL_MIN, ttlCap) : a.ttlMin;
    if (typeof ttlMin !== "number" || !Number.isFinite(ttlMin) || ttlMin <= 0) throw new CliError("ttlMin must be a positive number of minutes");
    if (ttlMin > ttlCap) throw new CliError(`ttlMin ${ttlMin} is above the ${ttlCap}-minute limit`);
    return this.serial(() => {
      const now = this.now();
      const t = now.getTime();
      const recent = (this.recent.get(managerId) ?? []).filter((x) => t - x < HOUR_MS);
      if (recent.length >= GRANTS_PER_HOUR) throw conflict(`rate limit: at most ${GRANTS_PER_HOUR} grants per hour`);
      const active = this.active(managerId, t);
      if (active.length >= GRANTS_ACTIVE_MAX) throw conflict(`at most ${GRANTS_ACTIVE_MAX} active grants; revoke one first`);
      const grant: Grant = {
        id: crypto.randomUUID(), agentType, ...(agentId ? { agentId } : {}), caps,
        until: new Date(t + ttlMin * MINUTE_MS).toISOString(), reason, by, at: now.toISOString(),
      };
      this.write(managerId, [...active, grant]);
      this.recent.set(managerId, [...recent, t]);
      this.audit("grants.set", "grant", managerId, grant, by, now);
      this.d.emit({ type: "grants", managerId });
      return { grant };
    });
  }

  /** `grants.list`: unexpired grants of one manager, or of every known manager when `managerId` is omitted. */
  list(args: unknown): { grants: (Grant & { managerId: string })[] } {
    const ids = isRecord(args) && args.managerId !== undefined ? [this.known(args.managerId)] : this.d.managers();
    const t = this.now().getTime();
    return { grants: ids.flatMap((managerId) => this.active(managerId, t).map((g) => ({ ...g, managerId }))) };
  }

  /** `grants.revoke`: one grant by `id` (404 unknown or expired) or every one with `all: true`. */
  async revoke(args: unknown): Promise<{ revoked: number }> {
    const a = isRecord(args) ? args : {};
    const managerId = this.known(a.managerId);
    const by = byOf(a.by, managerId);
    const id = a.id === undefined ? undefined : name(a.id, "id");
    if ((id === undefined) === (a.all !== true)) throw new CliError("give either id or all: true");
    return this.serial(() => {
      const now = this.now();
      const active = this.active(managerId, now.getTime());
      const gone = id === undefined ? active : active.filter((g) => g.id === id);
      if (id !== undefined && !gone.length) throw notFound(`grant ${id}`);
      this.write(managerId, active.filter((g) => !gone.includes(g)));
      for (const g of gone) this.audit("grants.revoke", "revoke", managerId, g, by, now);
      if (gone.length) this.d.emit({ type: "grants", managerId });
      return { revoked: gone.length };
    });
  }

  /** Deletes a forgotten manager's grants file. Never throws: the manager is already gone, so a failure is logged. */
  forget(managerId: string): Promise<void> {
    return this.serial(() => {
      writeWorkersJson(grantsPath(managerId), null);
      this.d.emit({ type: "grants", managerId });
    }).catch((err: unknown) => this.d.log(`grants of forgotten manager ${managerId}: ${msg(err)}`));
  }

  private now(): Date {
    return this.d.now?.() ?? new Date();
  }

  private known(id: unknown): string {
    if (typeof id !== "string" || !SESSION_ID_RE.test(id) || !this.d.managers().includes(id)) throw notFound(`manager ${String(id)}`);
    return id;
  }

  private active(managerId: string, t: number): Grant[] {
    return readGrants(nodePolicyFs, managerId).filter((g) => Date.parse(g.until) > t);
  }

  /** Atomic 0600 write (removal when empty); 409 when the file would pass the hook's size cap (it would read as no grant). */
  private write(managerId: string, grants: Grant[]): void {
    const file = { version: GRANTS_VERSION, grants };
    if (grants.length && JSON.stringify(file).length + 1 > GRANTS_MAX_CHARS) throw conflict("the grants file is full; revoke a grant first");
    writeWorkersJson(grantsPath(managerId), grants.length ? file : null);
  }

  private audit(tool: string, decision: "grant" | "revoke", managerId: string, g: Grant, by: string, now: Date): void {
    const failure = (this.d.audit ?? appendApprovalAudit)({
      ts: now.toISOString(), approval_id: g.id, manager_id: managerId, tool, kind: "grant", decision, by, latency_ms: 0,
      agent_type: g.agentType, ...(g.agentId ? { agent_id: g.agentId } : {}), caps: g.caps, until: g.until, reason: g.reason,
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
