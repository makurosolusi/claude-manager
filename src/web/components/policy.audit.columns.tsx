import { CircleAlert, CircleCheck, CircleHelp, CircleX, type LucideIcon } from "lucide-react";
import type { AuditRow } from "../../server/policy.types.ts";
import type { Column } from "@/components/data.table.tsx";
import { RelativeTime } from "@/components/relative.time.tsx";
import { RoleBadge } from "@/components/role.badge.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import type { RoleMeta, ToneKey } from "@/lib/color.tokens.ts";

export const DECISION_TONE: Record<string, ToneKey> = { allow: "success", ask: "warning", deny: "danger", error: "neutral" };
const DECISION_ICON: Record<string, LucideIcon> = { allow: CircleCheck, ask: CircleHelp, deny: CircleX, error: CircleAlert };
/** Rows written before v2.0.0 mark a manager's answer to an ask with this rule prefix; new rows never have it. */
export const LEGACY_MANAGER_PREFIX = "escalated:";
/** Rule text without the legacy marker (the original rule that said ask). */
export const originalRule = (rule: string): string => (rule.startsWith(LEGACY_MANAGER_PREFIX) ? rule.slice(LEGACY_MANAGER_PREFIX.length) : rule);
/** A worker's Ask sent to its manager (v2.0.0): stored as deny, shown as "deny (to manager)". */
export const TO_MANAGER_PREFIX = "to-manager:";
/** Neutral label for a row the manager handles: legacy "<decision> (manager)", or "<decision> (to manager)"; else null. */
export const managerLabel = (r: Pick<AuditRow, "rule" | "decision">): string | null =>
  r.rule.startsWith(LEGACY_MANAGER_PREFIX) ? `${r.decision} (manager)` : r.rule.startsWith(TO_MANAGER_PREFIX) ? `${r.decision} (to manager)` : null;
/** A worker call allowed by the owner's order in its session (v2.1.1). */
export const ORDER_WORKER_PREFIX = "order-worker:";
/** Decision badge; a row the manager handles keeps a neutral label. */
const DecisionBadge = ({ r }: { r: AuditRow }) => r.rule.startsWith(ORDER_WORKER_PREFIX)
  ? <ToneBadge tone="success" icon={CircleCheck}>allow (your order)</ToneBadge>
  : managerLabel(r)
  ? <ToneBadge tone="neutral" icon={DECISION_ICON[r.decision] ?? CircleAlert}>{managerLabel(r)}</ToneBadge>
  : <ToneBadge tone={DECISION_TONE[r.decision] ?? "neutral"} icon={DECISION_ICON[r.decision] ?? CircleAlert}>{r.decision}</ToneBadge>;
const Dash = () => <span className="text-fg-subtle">—</span>;

/** Audit table columns; at 390 only Time, Role and Decision remain. */
export function auditColumns(roles?: readonly RoleMeta[]): Column<AuditRow>[] {
  return [
    { id: "time", header: "Time", primary: true, cell: (r) => <RelativeTime iso={r.ts} />, width: "w-28", hideable: false },
    { id: "role", header: "Agent", cell: (r) => <RoleBadge role={r.role} roles={roles} />, width: "w-36" },
    { id: "tool", header: "Tool", cell: (r) => <span className="font-mono text-xs">{r.tool}</span>, width: "w-40", hideBelow: "md" },
    { id: "cap", header: "Capability", cell: (r) => (r.cap ? <span className="font-mono text-xs">{r.cap}</span> : <Dash />), width: "w-32", hideBelow: "md" },
    { id: "decision", header: "Decision", cell: (r) => <DecisionBadge r={r} />, width: "w-28" },
    { id: "rule", header: "Rule", fill: true, cell: (r) => <span className="block truncate font-mono text-xs text-muted-foreground" title={originalRule(r.rule)}>{originalRule(r.rule)}</span>, hideBelow: "lg" },
  ];
}
