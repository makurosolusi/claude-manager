import { useState } from "react";
import type { Approval } from "../../host/approvals.ts";
import { AlwaysUndoLine, EndsLine, PressButton } from "@/components/approval.actions.tsx";
import { AnsweredLine, BTN, GONE_TEXT, ApprovalReadOnlyHint, PlanLink, settledText, suggestionsOf, TerminalWaitCard, useAnswer } from "@/components/approval.parts.tsx";
import { QuestionForm } from "@/components/approval.question.tsx";
import { RelativeTime } from "@/components/relative.time.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import { useWriteMode } from "@/lib/agent.write.ts";
import { alwaysChoice, alwaysLabel, alwaysUndo } from "@/lib/approval.always.ts";
import { actionWords, requestDetails } from "@/lib/approval.sentence.ts";
import { alreadyAnswered, PLAN_IN_CHAT, planOf, questionsOf, whoAnswered } from "@/lib/approval.summary.ts";
import { cn } from "@/lib/cn.ts";
import { toolIcon } from "@/lib/icon.map.ts";
import { answerApproval } from "@/lib/managers.client.ts";
import { needAnchor } from "@/lib/needs.jump.ts";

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
  /** The chat's folder: where "Always allow" is taken back. */
  cwd?: string;
}

type Body = Parameters<typeof answerApproval>[1];
const KEEP_PLANNING = "The owner wants you to keep planning. Revise the plan and ask again.";

/** A pending tool, question or plan approval with its buttons; collapses to "Allowed from <device> · 4s" once answered anywhere. */
export function ApprovalCard({ approval, deviceNames, onAnswered, compact = false, readOnly, gone = false, planId, cwd }: Props) {
  const mode = useWriteMode();
  const ro = readOnly ?? mode === false;
  const [done, setDone] = useState<{ text: string; at?: string } | null>(null);
  const { busy, error, send } = useAnswer((e) => (setDone({ text: alreadyAnswered(e.serverMessage, deviceNames) }), true));
  const settled = approval.status !== "pending" ? { text: settledText(approval, deviceNames), at: approval.answeredAt } : null;
  const shown = done ?? settled ?? (gone ? { text: GONE_TEXT } : null);
  if (shown) return <AnsweredLine {...shown} />;
  if (approval.kind === "terminal") return <TerminalWaitCard approval={approval} compact={compact} />;

  const suggestions = suggestionsOf(approval) as Record<string, unknown>[];
  const always = alwaysLabel(suggestions);
  const choice = alwaysChoice(suggestions);
  const answer = (body: Body) => send(() => answerApproval(approval.id, body), (a) => {
    setDone({ text: `${a.status === "allowed" ? "Allowed" : "Denied"} from ${whoAnswered(a.by, deviceNames)}${body.always ? ` · ${always ?? "remembered"}` : ""}`, at: a.answeredAt });
    onAnswered?.(a);
  });
  const plan = approval.kind === "plan";
  const words = approval.kind === "tool" ? actionWords(approval) : null;
  const details = words && requestDetails(approval.input);
  return (
    <article id={needAnchor(`approval:${approval.id}`)} aria-label={`${approval.tool} approval`} className={cn("flex min-w-0 flex-col rounded-lg border bg-card", compact ? "gap-2 p-3" : "gap-3 p-4")}>
      <header className="flex flex-wrap items-center gap-2">
        <ToneBadge tone="warning" icon={toolIcon(approval.tool)}>{approval.kind === "question" ? "Question" : plan ? "Plan" : approval.tool}</ToneBadge>
        <span className="text-sm text-muted-foreground">{words ? "needs your answer" : plan ? "proposes a plan" : "asks you"}</span>
        <span className="ml-auto text-xs text-muted-foreground"><RelativeTime iso={approval.createdAt} /></span>
      </header>
      {words && <h3 className="text-base leading-snug font-medium [overflow-wrap:anywhere]">{words.title}</h3>}
      {words?.twice && <p className="text-xs text-tone-warning-fg">{words.neutral ? "This may not be undoable." : "This cannot be undone."}</p>}
      {details && (
        <details open={words.neutral} className="text-xs">
          <summary className="w-fit cursor-pointer rounded-sm text-muted-foreground outline-hidden hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring max-sm:py-3.5">Details</summary>
          <pre className="mt-1 max-h-40 overflow-auto rounded-md bg-muted/50 px-3 py-2 font-mono break-all whitespace-pre-wrap">{details}</pre>
        </details>
      )}
      {plan && (planOf(approval) === PLAN_IN_CHAT && planId
        ? <PlanLink planId={planId} />
        : <pre className="max-h-72 overflow-auto rounded-md bg-muted/50 px-3 py-2 font-sans text-sm whitespace-pre-wrap">{planOf(approval) || "(empty plan)"}</pre>)}
      {approval.kind === "question" && !ro && <QuestionForm questions={questionsOf(approval)} busy={busy} onSubmit={(answers) => answer({ decision: "allow", answers })} />}
      {approval.kind === "question" && ro && <p className="text-sm">{questionsOf(approval).map((q) => q.question).join(" · ")}</p>}
      {approval.kind !== "question" && !ro && (
        <div className="flex flex-col gap-1.5">
          <div className="flex flex-wrap gap-2">
            <PressButton label={words?.allow ?? "Approve plan"} twice={!!words?.twice} disabled={busy} onPress={() => answer({ decision: "allow" })} />
            {choice && <PressButton label={choice.button} twice={!!words?.twice} variant="outline" disabled={busy} title={always ?? undefined} onPress={() => answer({ decision: "allow", always: true })} />}
            <Button size="sm" variant="outline" disabled={busy} className={BTN} onClick={() => answer(plan ? { decision: "deny", message: KEEP_PLANNING } : { decision: "deny" })}>{words?.deny ?? "Keep planning"}</Button>
          </div>
          {/* What "Always" remembers can be long (rules, folders, modes): it wraps here, never inside the button. */}
          {choice && <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">{choice.button} remembers: {choice.items.join(" · ")}</p>}
          {choice && <AlwaysUndoLine undo={alwaysUndo(suggestions)} cwd={cwd} />}
        </div>
      )}
      <EndsLine expiresAt={approval.expiresAt} what={words ? "Refused by itself" : "Closes by itself"} />
      {ro && <ApprovalReadOnlyHint />}
      {error && <p role="alert" className="text-xs text-tone-danger-fg">{error}</p>}
    </article>
  );
}
