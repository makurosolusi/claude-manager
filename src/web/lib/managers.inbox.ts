import type { Approval } from "../../host/approvals.ts";
import type { ExitReason, ManagerRecord } from "../../host/host.types.ts";
import type { PolicyRequest } from "../../policy/policy.types.ts";

// Manager status badges and the "Needs you" inbox, derived from host records.

export type Tone = "ok" | "info" | "warn" | "bad" | "muted";
export interface Badge {
  label: string;
  tone: Tone;
  /** Why it ended, for crashed and crash-loop. */
  reason?: string;
}

const CRASH: Partial<Record<ExitReason, string>> = { crash: "crashed", "crash-loop": "crash-loop", "crash-unsafe": "crashed", "startup-failed": "crashed" };

/** Status label and tone for a manager row: working, needs_you, idle, suspended, exited, crashed or crash-loop. */
export function managerBadge(m: Pick<ManagerRecord, "status" | "exit">): Badge {
  switch (m.status) {
    case "working": return { label: "working", tone: "info" };
    case "starting": return { label: "starting", tone: "info" };
    case "needs_you": return { label: "needs_you", tone: "warn" };
    case "waiting": return { label: "idle", tone: "ok" };
    case "stuck": return { label: "stuck", tone: "warn" };
    case "suspended": return { label: "suspended", tone: "muted" };
    case "exited": {
      const crash = m.exit ? CRASH[m.exit.reason] : undefined;
      if (!crash) return { label: "exited", tone: "muted" };
      return { label: crash, tone: "bad", reason: m.exit?.detail ?? m.exit?.reason };
    }
  }
}

export interface InboxItem {
  kind: "approval" | "policy" | "manager";
  id: string;
  managerId: string | null;
  title: string;
  createdAt: string;
  /** The one button the card shows. */
  action: { verb: "review" | "open"; label: string };
}

/** Title and button of a pending approval: a terminal prompt is answered in the TUI, so it only opens the terminal. */
const approvalItem = (a: Approval): Pick<InboxItem, "title" | "action"> =>
  a.kind === "terminal"
    ? { title: "Waiting in terminal", action: { verb: "open", label: "Open terminal" } }
    : { title: `${a.tool} wants approval`, action: { verb: "review", label: "Review" } };

/** Everything waiting for the owner, oldest first: pending approvals, pending policy requests, and needs_you managers with neither. */
export function needsYou(approvals: readonly Approval[], policyRequests: readonly PolicyRequest[], managers: readonly ManagerRecord[]): InboxItem[] {
  const withApproval = new Set<string>();
  const items: InboxItem[] = [];
  for (const a of approvals) {
    if (a.status !== "pending") continue;
    withApproval.add(a.managerId);
    items.push({ kind: "approval", id: a.id, managerId: a.managerId, createdAt: a.createdAt, ...approvalItem(a) });
  }
  for (const r of policyRequests) {
    if (r.status !== "pending") continue;
    items.push({ kind: "policy", id: r.id, managerId: r.managerId ?? null, title: r.reasons.at(-1) ?? "Policy change requested", createdAt: r.createdAt, action: { verb: "review", label: "Review" } });
  }
  for (const m of managers) {
    if (m.status !== "needs_you" || withApproval.has(m.id)) continue;
    items.push({ kind: "manager", id: m.id, managerId: m.id, title: "Needs your attention", createdAt: m.lastEventAt ?? m.createdAt, action: { verb: "open", label: "Open" } });
  }
  return items.sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
}
