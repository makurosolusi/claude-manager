import { useState } from "react";
import { ApprovalReadOnlyHint, BTN, useAnswer } from "@/components/approval.parts.tsx";
import { PolicyRequestCard } from "@/components/policy.request.card.tsx";
import { Button } from "@/components/ui/button.tsx";
import { useWriteMode } from "@/lib/agent.write.ts";
import { answerPolicyRequest, ManagersApiError } from "@/lib/managers.client.ts";
import type { RequestView } from "../../server/policy.requests.api.ts";

interface Props {
  /** Two or more pending requests from one manager filed within a burst. */
  requests: RequestView[];
  /** Ids that left the pending list while the page was open; their cards collapse and Approve all skips them. */
  goneIds?: ReadonlySet<string>;
  /** The project name shown in the title. */
  project: string;
  deviceNames: Record<string, string>;
  readOnly?: boolean;
}

/**
 * Answers each request in order. A 409 on one (answered elsewhere, policy moved) leaves that card to say so; the rest still
 * get answered. Any other failure stops the run and throws.
 */
export async function answerAll(requests: readonly RequestView[], decision: "approve" | "deny", answer: typeof answerPolicyRequest = answerPolicyRequest): Promise<void> {
  for (const r of requests) {
    try {
      await answer(r.id, decision);
    } catch (err) {
      if (!(err instanceof ManagersApiError && err.status === 409)) throw err;
    }
  }
}

/** "N policy changes from <project>": every request keeps its own buttons, plus Approve all / Deny all in one click. */
export function PolicyRequestGroup({ requests, goneIds, project, deviceNames, readOnly }: Props) {
  const mode = useWriteMode();
  const ro = readOnly ?? mode === false;
  const [handled, setHandled] = useState<string | null>(null);
  const { busy, error, send } = useAnswer(() => false);
  const open = requests.filter((r) => !goneIds?.has(r.id));
  const all = (decision: "approve" | "deny") => send(() => answerAll(open, decision), () => setHandled(decision === "approve" ? "Approved all" : "Denied all"));
  return (
    <article aria-label="Policy change requests" className="flex min-w-0 flex-col gap-3 rounded-lg bg-foreground/[0.04] p-3">
      <header className="flex flex-wrap items-center gap-2">
        <h3 className="text-sm font-medium text-foreground">{requests.length} policy changes from {project}</h3>
        {!ro && !handled && open.length > 1 && (
          <div className="ml-auto flex gap-2">
            <Button disabled={busy} className={BTN} onClick={() => all("approve")}>Approve all</Button>
            <Button variant="outline" disabled={busy} className={BTN} onClick={() => all("deny")}>Deny all</Button>
          </div>
        )}
      </header>
      {ro && <ApprovalReadOnlyHint />}
      {handled && <p role="status" className="text-xs text-muted-foreground">{handled}</p>}
      {error && <p role="alert" className="text-xs text-tone-danger-fg">{error}</p>}
      {requests.map((r) => <PolicyRequestCard key={r.id} request={r} gone={goneIds?.has(r.id)} deviceNames={deviceNames} readOnly={ro} />)}
    </article>
  );
}
