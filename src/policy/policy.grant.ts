import { CliError } from "../cli.error.ts";
import { type Config, loadConfigSync } from "../config/config.store.ts";
import { projectRootOf } from "../host/pins.ts";
import { appendEvent } from "../events/events.log.ts";
import { appendDecision } from "./decisions.log.ts";
import { delegationOf } from "./policy.delegation.ts";
import { delegationProblem, MANAGER_BY_PREFIX, type Overlay, OVERLAY_REASON_MAX } from "./policy.overlays.ts";
import { CAPABILITIES, isCapability } from "./policy.presets.ts";
import type { Capability } from "./policy.types.ts";

// One manager grant: the rules both `grant_worker` (host, src/host/host.grants.ts) and `claude-manager grant`
// (interactive, src/commands/grant.command.ts) enforce, and the decision record each writes. An overlay never lifts an
// owner Deny; `decide` enforces that.

/** Grant length when the manager names none (capped at the delegation's maxTtlMin). */
export const DEFAULT_GRANT_TTL_MIN = 120;
export const POLICY_OFF = "the policy is off, so grants have no effect; ask the owner to turn the policy on";
const NAME_RE = /^[A-Za-z0-9_.:-]{1,64}$/;
const MINUTE_MS = 60_000;

export interface GrantRequest {
  /** Overlays are scoped to this session (`manager:<id>`): its workers' hook calls carry it as `session_id`. */
  managerId: string;
  row: unknown;
  caps: unknown;
  ttlMin?: unknown;
  reason?: unknown;
  /** Rows a main session reads (main, manager, installed main agents): never granted. */
  mainRows: string[];
  /** The row the granting session runs as, when known: never granted. */
  ownRow?: string;
  /** How to escalate instead, lowercase, appended to a refusal ("ask the owner with request_policy_change"). */
  escalate: string;
}

function capsOf(v: unknown): Capability[] {
  if (!Array.isArray(v) || !v.length) throw new CliError("caps must list at least one capability");
  const bad = v.find((c) => !isCapability(c));
  if (bad !== undefined) throw new CliError(`unknown capability ${JSON.stringify(bad)}; known: ${CAPABILITIES.join(", ")}`);
  return [...new Set(v as Capability[])];
}

/** The overlays (one per cap) of a valid grant at `now`; throws a CliError naming the rule it breaks. Writes nothing. */
export function grantOverlays(g: GrantRequest, config: Config, now: Date): Overlay[] {
  const row = g.row;
  const then = `${g.escalate.charAt(0).toUpperCase()}${g.escalate.slice(1)}`;
  if (typeof row !== "string" || !NAME_RE.test(row)) throw new CliError("agentType must be 1 to 64 letters, digits or _.:-");
  // A manager grant on a row a main session reads would lift the manager itself (or the owner's own session).
  if (g.mainRows.includes(row)) throw new CliError(`agentType "${row}" is a main-session row; managers grant only worker rows. ${then}`);
  if (g.ownRow === row) throw new CliError(`agentType "${row}" is the row this manager runs as; a manager never grants itself. ${then}`);
  const caps = capsOf(g.caps);
  const reason = typeof g.reason === "string" ? g.reason.trim().slice(0, OVERLAY_REASON_MAX) : "";
  if (!config.policy?.enabled) throw new CliError(POLICY_OFF, 1, "conflict");
  const scope = delegationOf(config.policy);
  const ttlMin = g.ttlMin === undefined ? Math.min(DEFAULT_GRANT_TTL_MIN, scope.maxTtlMin) : g.ttlMin;
  if (typeof ttlMin !== "number" || !Number.isFinite(ttlMin) || ttlMin <= 0) throw new CliError("ttlMin must be a positive number of minutes");
  const until = new Date(now.getTime() + ttlMin * MINUTE_MS).toISOString();
  const added = caps.map((cap): Overlay => ({
    id: crypto.randomUUID(), row, cap, until, by: `${MANAGER_BY_PREFIX}${g.managerId}`, ...(reason ? { reason } : {}),
  }));
  for (const o of added) {
    const why = delegationProblem(o, scope, now);
    if (why) throw new CliError(`${why}; ${g.escalate}`);
  }
  return added;
}

/** Who granted, for the decision log: the project, and the host manager id and/or the Claude Code session. */
export interface GrantActor { project: string; managerId?: string; sessionId?: string }

/** What a grant does outside `protect manager`: nothing, so the manager doesn't send its worker to retry. */
function effectNote(): string {
  const protect = loadConfigSync().policy?.protect;
  if (!protect || protect === "manager") return "";
  return ` It has no effect while protection is ${protect}: ${protect === "ask" ? "the owner answers" : "nothing is asked, and a cell the owner set stays"}.`;
}

/** Appends the `granted` decision for overlays just written; returns the reply text (a failed append is said, the grant stands). */
export function recordGrant(
  who: GrantActor, g: { worker: string; caps: unknown[]; ttlMin: unknown; overlayIds: string[]; reason: unknown; riskCheck: unknown; summary?: unknown }, granted: string,
): string {
  granted += effectNote();
  try {
    appendDecision({
      ...who, worker: g.worker, decision: "granted", reason: g.reason, riskCheck: g.riskCheck, summary: g.summary,
      grant: { caps: g.caps, ...(typeof g.ttlMin === "number" ? { ttlMin: g.ttlMin } : {}), overlayId: g.overlayIds.join(",") },
    });
    // Fire and forget: recordGrant is sync for its callers; a failed event never changes the grant or its reply.
    void appendEvent("grant.added", projectRootOf(who.project), `${g.worker} ${g.caps.join(",")}${typeof g.ttlMin === "number" ? ` for ${g.ttlMin}m` : ""}`)
      .catch((err: unknown) => console.warn(`grant: the grant.added event was not recorded: ${err instanceof Error ? err.message : String(err)}`));
    return `${granted} Recorded for the owner.`;
  } catch (err) {
    return `${granted} But the decision was NOT recorded (${err instanceof Error ? err.message : String(err)}); say so in your report.`;
  }
}
