import { words } from "../../lang/lang.ts";
import type { Approval } from "../../host/approvals.ts";
import type { RequestView } from "../../server/policy.requests.api.ts";
import { ApprovalCard } from "@/components/approval.card.tsx";
import type { Checking } from "@/components/approval.parts.tsx";
import { PolicyRequestCard } from "@/components/policy.request.card.tsx";
import { PolicyRequestGroup } from "@/components/policy.request.group.tsx";
import { burstsOf } from "@/lib/needs.group.ts";

interface Props {
  approvals: readonly Approval[];
  requests: readonly RequestView[];
  deviceNames: Record<string, string>;
  readOnly: boolean;
  /** Project name for the "N policy changes from …" group title. */
  project?: string;
  /** Message a text-less plan card links to (`planMessageId`). */
  planId?: string | null;
  /** The chat's folder: where "Always allow" is taken back. */
  cwd?: string;
  checking?: Checking;
}

const SAY = words({ project: "this project", region: "Waiting for you" }, { project: "proyek ini", region: "Menunggu Anda" });

const byAge =<T extends { createdAt: string }>(xs: readonly T[]) => [...xs].sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));

/** Pending approvals and policy requests, pinned above the composer until answered (here or on another device). */
export function PinnedCards({ approvals, requests, deviceNames, readOnly, project = SAY().project, planId, cwd, checking }: Props) {
  const a = byAge(approvals.filter((x) => x.status === "pending"));
  const r = byAge(requests.filter((x) => x.status === "pending"));
  if (a.length + r.length === 0) return null;
  return (
    <section aria-label={SAY().region}className="flex max-h-[45dvh] flex-col gap-2 overflow-y-auto">
      {a.map((x) => <ApprovalCard key={x.id} approval={x} deviceNames={deviceNames} compact readOnly={readOnly} planId={planId} cwd={cwd} checking={checking} />)}
      {burstsOf(r.map((x) => ({ at: x.createdAt, x }))).map((b) => b.length > 1
        ? <PolicyRequestGroup key={b[0]!.x.id} requests={b.map((i) => i.x)} project={project} deviceNames={deviceNames} readOnly={readOnly} />
        : <PolicyRequestCard key={b[0]!.x.id} request={b[0]!.x} deviceNames={deviceNames} readOnly={readOnly} />)}
    </section>
  );
}

/** Answered cards, collapsed to "Allowed from Laptop · 4s", inline at the end of the conversation. */
export function AnsweredCards({ approvals, requests, deviceNames, readOnly }: Props) {
  const a = byAge(approvals.filter((x) => x.status !== "pending"));
  const r = byAge(requests.filter((x) => x.status !== "pending"));
  return (
    <>
      {a.map((x) => <ApprovalCard key={x.id} approval={x} deviceNames={deviceNames} readOnly={readOnly} />)}
      {r.map((x) => <PolicyRequestCard key={x.id} request={x} deviceNames={deviceNames} readOnly={readOnly} />)}
    </>
  );
}
