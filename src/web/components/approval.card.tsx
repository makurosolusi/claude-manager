import { useState } from "react";
import type { Approval } from "../../host/approvals.ts";
import { AnsweredLine, BlockedRow, BTN, GONE_TEXT, ApprovalReadOnlyHint, isBlockedByProtection, PlanLink, settledText, suggestionsOf, TerminalWaitCard, useAnswer } from "@/components/approval.parts.tsx";
import { QuestionForm } from "@/components/approval.question.tsx";
import { RelativeTime } from "@/components/relative.time.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import { useWriteMode } from "@/lib/agent.write.ts";
import { alreadyAnswered, PLAN_IN_CHAT, planOf, questionsOf, summarizeInput, whoAnswered } from "@/lib/approval.summary.ts";
import { cn } from "@/lib/cn.ts";
import { toolIcon } from "@/lib/icon.map.ts";
import { answerApproval } from "@/lib/managers.client.ts";

interface Props {
  approval: Approval;
  deviceNames: Record<string, string>;
  onAnswered?: (a: Approval) => void;
  compact?: boolean;
  /** Overrides the dashboard's own write check (a page that already knows passes it). */
  readOnly?: boolean;
  /** The approval left the pending list without an answer from this card (answered elsewhere or timed out). */
  gone?: boolean;
  /** Chat message holding a plan the CLI sent without text (`planMessageId`); the card links to it. */
  planId?: string | null;
}

type Body = Parameters<typeof answerApproval>[1];
const KEEP_PLANNING = "The owner wants you to keep planning. Revise the plan and ask again.";

/** A pending tool, question or plan approval with its buttons; collapses to "Allowed from <device> · 4s" once answered anywhere. */
export function ApprovalCard({ approval, deviceNames, onAnswered, compact = false, readOnly, gone = false, planId }: Props) {
  const mode = useWriteMode();
  const ro = readOnly ?? mode === false;
  const [done, setDone] = useState<{ text: string; at?: string } | null>(null);
  const { busy, error, send } = useAnswer((e) => (setDone({ text: alreadyAnswered(e.serverMessage, deviceNames) }), true));
  const settled = approval.status !== "pending" ? { text: settledText(approval, deviceNames), at: approval.answeredAt } : null;
  if (!done && isBlockedByProtection(approval)) return <BlockedRow tool={approval.tool} />;
  const shown = done ?? settled ?? (gone ? { text: GONE_TEXT } : null);
  if (shown) return <AnsweredLine {...shown} />;
  if (approval.kind === "terminal") return <TerminalWaitCard approval={approval} compact={compact} />;

  const answer = (body: Body) => send(() => answerApproval(approval.id, body), (a) => {
    setDone({ text: `${a.status === "allowed" ? "Allowed" : "Denied"} from ${whoAnswered(a.by, deviceNames)}${body.decision === "always" ? " · always in this project" : ""}`, at: a.answeredAt });
    onAnswered?.(a);
  });
  const summary = summarizeInput(approval.input);
  const plan = approval.kind === "plan";
  return (
    <article aria-label={`${approval.tool} approval`} className={cn("flex min-w-0 flex-col rounded-lg border bg-card", compact ? "gap-2 p-3" : "gap-3 p-4")}>
      <header className="flex flex-wrap items-center gap-2">
        <ToneBadge tone="warning" icon={toolIcon(approval.tool)}>{approval.kind === "question" ? "Question" : plan ? "Plan" : approval.tool}</ToneBadge>
        <span className="text-sm font-medium text-foreground">{approval.kind === "tool" ? "wants to run" : approval.kind === "plan" ? "proposes a plan" : "asks you"}</span>
        <span className="ml-auto text-xs text-muted-foreground"><RelativeTime iso={approval.createdAt} /></span>
      </header>
      {approval.kind === "tool" && summary && <pre className="max-h-40 overflow-auto rounded-md bg-muted/50 px-3 py-2 font-mono text-xs break-all whitespace-pre-wrap">{summary}</pre>}
      {plan && (planOf(approval) === PLAN_IN_CHAT && planId
        ? <PlanLink planId={planId} />
        : <pre className="max-h-72 overflow-auto rounded-md bg-muted/50 px-3 py-2 font-sans text-sm whitespace-pre-wrap">{planOf(approval) || "(empty plan)"}</pre>)}
      {approval.kind === "question" && !ro && <QuestionForm questions={questionsOf(approval)} busy={busy} onSubmit={(answers) => answer({ decision: "allow", answers })} />}
      {approval.kind === "question" && ro && <p className="text-sm">{questionsOf(approval).map((q) => q.question).join(" · ")}</p>}
      {approval.kind !== "question" && !ro && (
        <div className="flex flex-wrap gap-2">
          <Button disabled={busy} className={BTN} onClick={() => answer({ decision: "allow" })}>{plan ? "Approve plan" : "Allow"}</Button>
          {suggestionsOf(approval).length > 0 && <Button variant="outline" disabled={busy} className={BTN} onClick={() => answer({ decision: "always" })}>Always allow in this project</Button>}
          <Button variant="outline" disabled={busy} className={BTN} onClick={() => answer(plan ? { decision: "deny", message: KEEP_PLANNING } : { decision: "deny" })}>{plan ? "Keep planning" : "Deny"}</Button>
        </div>
      )}
      {ro && <ApprovalReadOnlyHint />}
      {error && <p role="alert" className="text-xs text-tone-danger-fg">{error}</p>}
    </article>
  );
}
