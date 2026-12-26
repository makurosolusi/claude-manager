import { ArrowRight } from "lucide-react";
import { ApprovalCard } from "@/components/approval.card.tsx";
import { EmptyState } from "@/components/empty.state.tsx";
import { PolicyRequestCard } from "@/components/policy.request.card.tsx";
import { hashHref } from "@/lib/hash.route.ts";
import { PolicyRequestGroup } from "@/components/policy.request.group.tsx";
import { managerLabel, pendingId, slotsOf, type NeedsGroup } from "@/lib/needs.group.ts";
import { someManager } from "@/lib/plain.names.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  { thisProject: "this project", empty: "Nothing is waiting for you", line: "When a manager or an agent needs your answer, it shows here.", policy: "Policy requests", open: "Open" },
  { thisProject: "proyek ini", empty: "Tidak ada yang menunggu Anda", line: "Saat manager atau agent membutuhkan jawaban Anda, tampilnya di sini.", policy: "Permintaan aturan izin", open: "Buka" },
);

const projectOf = (id: string | null, cwds: Record<string, string>) => (id ? cwds[id]?.split("/").filter(Boolean).at(-1) : undefined) ?? SAY().thisProject;

interface Props {
  groups: NeedsGroup[];
  /** Manager id → cwd, for the group titles. */
  cwds: Record<string, string>;
  /** Manager id → its name; it wins over the folder. Absent until the managers list arrives. */
  names?: Record<string, string>;
  deviceNames: Record<string, string>;
  readOnly?: boolean;
}

/** Pending items grouped per manager, oldest first; each group links to its session. */
export function NeedsView({ groups, cwds, names, deviceNames, readOnly }: Props) {
  const label = (id: string) => names?.[id] ?? (names || cwds[id] ? managerLabel(id, cwds[id]) : someManager());
  const t = SAY();
  if (!groups.length) return <EmptyState bot="manager" title={t.empty} line={t.line} />;
  return (
    <div className="flex flex-col gap-6">
      {groups.map((g) => (
        <section key={g.managerId ?? "policy"} aria-label={g.managerId ? label(g.managerId) : t.policy} className="flex flex-col gap-3">
          <div className="flex items-center justify-between gap-3">
            <h2 className="min-w-0 truncate text-[13px] font-medium text-muted-foreground">{g.managerId ? label(g.managerId) : t.policy}</h2>
            {g.managerId && (
              <a href={hashHref(`/managers/${encodeURIComponent(g.managerId)}`)} className="inline-flex min-h-11 items-center gap-1 rounded-sm text-xs text-muted-foreground outline-hidden hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring sm:min-h-6">
                {t.open} <ArrowRight aria-hidden className="size-3.5" />
              </a>
            )}
          </div>
          {slotsOf(g.items).map((it) => Array.isArray(it)
            ? <PolicyRequestGroup key={pendingId(it[0]!)} requests={it.flatMap((p) => (p.kind === "policy" ? [p.request] : []))} goneIds={new Set(it.filter((p) => p.gone).map(pendingId))} project={projectOf(g.managerId, cwds)} deviceNames={deviceNames} readOnly={readOnly} />
            : it.kind === "approval"
              ? <ApprovalCard key={it.approval.id} approval={it.approval} deviceNames={deviceNames} readOnly={readOnly} gone={it.gone} />
              : <PolicyRequestCard key={it.request.id} request={it.request} deviceNames={deviceNames} readOnly={readOnly} gone={it.gone} />)}
        </section>
      ))}
    </div>
  );
}
