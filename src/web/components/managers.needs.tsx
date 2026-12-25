import type { Approval } from "../../host/approvals.ts";
import type { ManagerRecord } from "../../host/host.types.ts";
import type { RequestView } from "../../server/policy.requests.api.ts";
import { ApprovalCard } from "@/components/approval.card.tsx";
import { NEEDS_SAY } from "@/components/managers.more.words.ts";
import { PolicyRequestCard } from "@/components/policy.request.card.tsx";
import { RelativeTime } from "@/components/relative.time.tsx";
import { buttonVariants } from "@/components/ui/button.tsx";
import { cn } from "@/lib/cn.ts";
import { hashHref } from "@/lib/hash.route.ts";
import { needsYou } from "@/lib/managers.model.ts";

interface Props {
  approvals: readonly Approval[];
  requests: readonly RequestView[];
  managers: readonly ManagerRecord[];
  deviceNames: Record<string, string>;
  canWrite: boolean;
  onAnswered: () => void;
}

const NEEDS_HREF = hashHref("/managers/needs-you");
const name = (managers: readonly ManagerRecord[], id: string | null) => {
  const m = managers.find((x) => x.id === id);
  const cwd = m?.cwd;
  return m?.name ? m.name : cwd ? cwd.split("/").filter(Boolean).at(-1) ?? cwd : NEEDS_SAY().policy;
};

/** One row per pending approval, policy request or needs-you manager, using the shared compact cards; Open leads to the full list. */
export function NeedsYouStrip({ approvals, requests, managers, deviceNames, canWrite, onAnswered }: Props) {
  const items = needsYou(approvals, requests, managers);
  if (items.length === 0) return null;
  const t = NEEDS_SAY();
  return (
    <section aria-labelledby="needs-h" className="flex flex-col gap-2 rounded-lg border border-tone-warning-border bg-tone-warning-bg/40 p-3">
      <div className="flex items-center justify-between gap-2">
        <h2 id="needs-h" className="text-sm font-semibold">{t.title}</h2>
        <a href={NEEDS_HREF} className="inline-flex min-h-11 items-center rounded-sm text-sm underline-offset-4 outline-hidden hover:underline focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring sm:min-h-0">{t.open}</a>
      </div>
      <ul className="flex flex-col gap-2">
        {items.map((it) => {
          const approval = it.kind === "approval" ? approvals.find((a) => a.id === it.id) : undefined;
          const request = it.kind === "policy" ? requests.find((r) => r.id === it.id) : undefined;
          return (
            <li key={`${it.kind}:${it.id}`} className="flex flex-col gap-1">
              <span className="text-xs text-muted-foreground">{name(managers, it.managerId)} · {t.kind[it.kind]} · <RelativeTime iso={it.createdAt} /></span>
              {approval && <ApprovalCard approval={approval} deviceNames={deviceNames} onAnswered={onAnswered} compact readOnly={!canWrite} />}
              {request && <PolicyRequestCard request={request} deviceNames={deviceNames} onAnswered={onAnswered} readOnly={!canWrite} />}
              {it.kind === "manager" && (
                <a href={hashHref(`/managers/${encodeURIComponent(it.id)}`)} className={cn(buttonVariants({ size: "sm", variant: "outline" }), "min-h-11 w-full sm:min-h-0 sm:w-auto sm:self-start")}>{t.open}</a>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
