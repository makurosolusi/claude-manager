import { ArrowRight } from "lucide-react";
import { ApprovalCard } from "@/components/approval.card.tsx";
import { EmptyState } from "@/components/empty.state.tsx";
import { PolicyRequestCard } from "@/components/policy.request.card.tsx";
import { hashHref } from "@/lib/hash.route.ts";
import { PolicyRequestGroup } from "@/components/policy.request.group.tsx";
import { managerLabel, pendingId, slotsOf, type NeedsGroup } from "@/lib/needs.group.ts";

const projectOf = (id: string | null, cwds: Record<string, string>) => (id ? cwds[id]?.split("/").filter(Boolean).at(-1) : undefined) ?? "this project";

interface Props {
  groups: NeedsGroup[];
  /** Manager id → cwd, for the group titles. */
  cwds: Record<string, string>;
  /** Manager id → the name the owner gave it; it wins over the folder. */
  names?: Record<string, string>;
  deviceNames: Record<string, string>;
  readOnly?: boolean;
}

/** Pending items grouped per manager, oldest first; each group links to its session. */
export function NeedsView({ groups, cwds, names, deviceNames, readOnly }: Props) {
  const label = (id: string) => names?.[id] ?? managerLabel(id, cwds[id]);
  if (!groups.length) return <EmptyState bot="manager" title="Nothing is waiting for you" line="When a manager or an agent needs your answer, it shows here." />;
  return (
    <div className="flex flex-col gap-6">
      {groups.map((g) => (
        <section key={g.managerId ?? "policy"} aria-label={g.managerId ? label(g.managerId) : "Policy requests"} className="flex flex-col gap-3">
          <div className="flex items-center justify-between gap-3">
            <h2 className="min-w-0 truncate text-[13px] font-medium text-muted-foreground">{g.managerId ? label(g.managerId) : "Policy requests"}</h2>
            {g.managerId && (
              <a href={hashHref(`/managers/${encodeURIComponent(g.managerId)}`)} className="inline-flex min-h-11 items-center gap-1 rounded-sm text-xs text-muted-foreground outline-hidden hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring sm:min-h-6">
                Open <ArrowRight aria-hidden className="size-3.5" />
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
