import { useEffect, useState } from "react";
import type { Approval } from "../../host/approvals.ts";
import type { RequestView } from "../../server/policy.requests.api.ts";
import { TemporaryLine } from "@/components/policy.request.card.tsx";
import { RelativeTime } from "@/components/relative.time.tsx";
import { useWriteMode } from "@/lib/agent.write.ts";
import { decidedByManager, whoAnswered } from "@/lib/approval.summary.ts";
import { listApprovalHistory } from "@/lib/managers.client.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    approval: (tool: string, status: string, who: string) => `${tool} ${status} by ${who}`,
    policy: (status: string, changes: string) => `Policy request ${status}: ${changes}`,
    empty: "No answered items yet. Replies you send show here.", history: "History",
    status: { allowed: "allowed", denied: "denied", approved: "approved", expired: "expired", cancelled: "cancelled" } as Record<string, string>,
  },
  {
    approval: (tool, status, who) => `${tool} ${status} oleh ${who}`,
    policy: (status, changes) => `Permintaan aturan izin ${status}: ${changes}`,
    empty: "Belum ada yang dijawab. Balasan yang Anda kirim tampil di sini.", history: "Riwayat",
    status: { allowed: "diizinkan", denied: "ditolak", approved: "disetujui", expired: "kedaluwarsa", cancelled: "dibatalkan" },
  },
);

/** `temporary` is set for a policy request answered "Allow for 24 h": its row shows "Allowed until … · Revoke now" while the window is open. */
export interface HistoryRow { id: string; text: string; at: string | undefined; temporary?: NonNullable<RequestView["temporary"]> }

/** Answered approvals and policy requests, newest first. */
export function historyRows(approvals: readonly Approval[], requests: readonly RequestView[], names: Record<string, string>): HistoryRow[] {
  const t = SAY();
  const status = (s: string) => t.status[s] ?? s;
  const answered = (a: Approval) => {
    const manager = decidedByManager(a.by, names);
    return manager ? `${a.tool} ${status(a.status)} · ${manager}` : t.approval(a.tool, status(a.status), whoAnswered(a.by, names));
  };
  const rows: HistoryRow[] = [
    ...approvals.filter((a) => a.status !== "pending").map((a) => ({ id: a.id, text: answered(a), at: a.answeredAt })),
    ...requests.filter((r) => r.status !== "pending").map((r) => ({ id: r.id, text: t.policy(status(r.status), r.changes.map((c) => `${c.row}.${c.capability} → ${c.decision}`).join(", ")), at: r.answeredAt, ...(r.temporary ? { temporary: r.temporary } : {}) })),
  ];
  return rows.sort((a, b) => (Date.parse(b.at ?? "") || 0) - (Date.parse(a.at ?? "") || 0)).slice(0, 100);
}

/** The answered list: fetches the host's resolved approvals when `enabled` (`listApprovalHistory`), merged with the page's policy requests. */
export function AnswersList({ requests, names, enabled = true }: { requests: readonly RequestView[]; names: Record<string, string>; enabled?: boolean }) {
  const [approvals, setApprovals] = useState<Approval[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const readOnly = useWriteMode() === false;
  useEffect(() => {
    if (!enabled || approvals) return;
    listApprovalHistory().then((r) => setApprovals(r.items), (e: unknown) => setError((e as Error).message));
  }, [enabled, approvals]);
  const rows = historyRows(approvals ?? [], requests, names);
  return (
    <>
      {error && <p role="alert" className="mt-2 text-xs text-tone-danger-fg">{error}</p>}
      {!rows.length && !error && <p className="mt-2 text-sm text-muted-foreground">{SAY().empty}</p>}
      <ul className="mt-2 flex flex-col divide-y">
        {rows.map((r) => (
          <li key={r.id} className="flex items-start justify-between gap-3 py-2 text-sm">
            <span className="flex min-w-0 flex-col gap-1">
              <span className="break-words">{r.text}</span>
              {r.temporary && <TemporaryLine temporary={r.temporary} readOnly={readOnly} />}
            </span>
            <span className="shrink-0 text-xs text-muted-foreground"><RelativeTime iso={r.at ?? null} clock /></span>
          </li>
        ))}
      </ul>
    </>
  );
}

/** History disclosure (kept until the last importer moves to Logs): loads the list when first opened. */
export function NeedsHistory({ requests, names }: { requests: readonly RequestView[]; names: Record<string, string> }) {
  const [opened, setOpened] = useState(false);
  return (
    <details className="rounded-lg border bg-card p-4" onToggle={(e) => e.currentTarget.open && setOpened(true)}>
      <summary className="min-h-6 max-sm:py-3 cursor-pointer rounded-sm text-[13px] font-medium text-muted-foreground outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring">{SAY().history}</summary>
      <AnswersList requests={requests} names={names} enabled={opened} />
    </details>
  );
}
