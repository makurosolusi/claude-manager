import type { Overlay } from "../../policy/policy.overlays.ts";
import type { Capability, DelegationConfig } from "../../policy/policy.types.ts";
import { ownerHeld } from "./policy.legacy.ts";
import { CAPABILITIES, MAIN_ROW, RESERVED_ROWS } from "../../policy/policy.presets.ts";
import type { PolicyResponse, PolicyRow } from "../../server/policy.types.ts";

export type Verdict = "allowed" | "ask" | "blocked" | "default";
export const VERDICT_LABEL: Record<Verdict, string> = { allowed: "Allowed", ask: "Ask the manager", blocked: "Blocked", default: "Claude default" };
export const VERDICT_ORDER: readonly Verdict[] = ["allowed", "ask", "blocked", "default"];
const OF = { allow: "allowed", ask: "ask", deny: "blocked", default: "default" } as const;

/** Worker roles only (not the main session or the catch-all row), with their capabilities grouped by verdict; empty groups are left out. */
export function workerRules(rows: readonly PolicyRow[]): { role: string; groups: { verdict: Verdict; caps: Capability[] }[] }[] {
  return rows
    .filter((r) => r.kind === "preset" || r.kind === "custom")
    .map((r) => ({
      role: r.row,
      groups: VERDICT_ORDER.map((verdict) => ({ verdict, caps: CAPABILITIES.filter((c) => OF[r.cells[c].decision] === verdict) })).filter((g) => g.caps.length > 0),
    }));
}

/**
 * What only the owner can do, from the manager's own row (as `selectRow` picks it: its role's row unless
 * `mainUsesAgentRow` is off, else main). A row that isn't loaded or missing allows nothing.
 */
export function ownerText(policy: Pick<PolicyResponse, "rows" | "config"> | undefined, agent: string): string {
  const find = (name: string) => policy?.rows.find((r) => r.row === name);
  const own = policy?.config?.mainUsesAgentRow !== false && !RESERVED_ROWS.includes(agent) ? find(agent) : undefined;
  const cells = (own ?? find(MAIN_ROW))?.cells;
  const held = ownerHeld((cap) => cells?.[cap].decision ?? "default");
  return `${held.length ? `Only you can: ${held.join(", ")}. ` : ""}Publish, deploy and release need your decision on timing.`;
}

/** What this manager may grant: the global caps, narrowed by its own entry when the owner set one. */
export function grantScope(d: Pick<DelegationConfig, "caps"> & { managers?: Record<string, Capability[]> }, managerId: string): Capability[] {
  const own = d.managers?.[managerId];
  return own ? d.caps.filter((c) => own.includes(c)) : d.caps;
}

type ManagerOverlay = Overlay & { managerId?: string };
/** Temporary permissions this manager gave: tagged with its id, or recorded `by` it (full id, or the short id the log keeps). */
export const overlaysOf = (overlays: readonly Overlay[], managerId: string): Overlay[] =>
  overlays.filter((o) => {
    const by = o.by.startsWith("manager:") ? o.by.slice("manager:".length) : null;
    return (o as ManagerOverlay).managerId === managerId || (by !== null && by.length >= 8 && managerId.startsWith(by));
  });
