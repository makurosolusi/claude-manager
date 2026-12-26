import { useState } from "react";
import type { Approval } from "../../host/approvals.ts";
import { words } from "../../lang/lang.ts";
import { AlwaysUndoLine, EndsLine, PressButton, RequestDetails } from "@/components/approval.actions.tsx";
import { AnsweredLine, BTN, GONE_TEXT, ApprovalReadOnlyHint, CheckingLine, type Checking, NEEDS_YOU_BG, ON_AMBER, PlanLink, settledText, suggestionsOf, TerminalWaitCard, useAnswer, voidedText } from "@/components/approval.parts.tsx";
import { QuestionForm } from "@/components/approval.question.tsx";
import { RelativeTime } from "@/components/relative.time.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import { useWriteMode } from "@/lib/agent.write.ts";
import { alwaysChoice, alwaysLabel, alwaysUndo } from "@/lib/approval.always.ts";
import { pressAnswer, useAnswerCard } from "@/lib/approval.keys.ts";
import { KEEP_PLANNING } from "@/lib/approval.codes.ts";
import { actionWords, requestDetails, warningOf } from "@/lib/approval.sentence.ts";
import { alreadyAnswered, PLAN_IN_CHAT, planOf, questionsOf, whoAnswered } from "@/lib/approval.summary.ts";
import { cn } from "@/lib/cn.ts";
import { PLAN_SAY } from "@/lib/overview.suggest.ts";
import { toolIcon } from "@/lib/icon.map.ts";
import { answerApproval } from "@/lib/managers.client.ts";
import { needAnchor } from "@/lib/needs.jump.ts";
import { altShiftLabel } from "@/lib/workspace.floats.ts";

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
  /** Held unpressable, in place, until the chat is read again. */
  checking?: Checking;
}

type Body = Parameters<typeof answerApproval>[1];
const ANSWER_KEY = altShiftLabel("A", typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform));

const SAY = words(
  {
    answered: (allowed: boolean, who: string) => `${allowed ? "Allowed" : "Denied"} from ${who}`, remembered: "remembered",
    label: (tool: string) => `${tool} approval`, question: "Question", plan: "Plan", needs: "needs your answer", proposes: "proposes a plan", asks: "asks you",
    planInChat: "Plan ready — review the plan above in the chat", emptyPlan: "(empty plan)", 
    remembers: (button: string, items: string) => `${button} remembers: ${items}`,
    then: ", then", twice: " twice", toAllow: "to allow or", toRefuse: "to refuse", refused: "Refused by itself", closes: "Closes by itself",
  },
  {
    answered: (allowed, who) => `${allowed ? "Diizinkan" : "Ditolak"} dari ${who}`, remembered: "diingat",
    label: (tool) => `Persetujuan ${tool}`, question: "Pertanyaan", plan: "Rencana", needs: "menunggu jawaban Anda", proposes: "mengusulkan rencana", asks: "bertanya kepada Anda",
    planInChat: "Rencana siap — tinjau rencana di atas di chat", emptyPlan: "(rencana kosong)", 
    remembers: (button, items) => `${button} akan mengingat: ${items}`,
    then: ", lalu", twice: " dua kali", toAllow: "untuk mengizinkan atau", toRefuse: "untuk menolak", refused: "Ditolak otomatis", closes: "Ditutup otomatis",
  },
);

/** A pending tool, question or plan approval with its buttons; collapses to "Allowed from <device> · 4s" once answered anywhere. */
export function ApprovalCard({ approval, deviceNames, onAnswered, compact = false, readOnly, gone = false, planId, cwd, checking }: Props) {
  const mode = useWriteMode();
  const ro = readOnly ?? mode === false;
  const [done, setDone] = useState<{ text: string; at?: string } | null>(null);
  const { busy, error, send } = useAnswer((e) => (setDone({ text: alreadyAnswered(e.serverMessage, deviceNames) }), true));
  const settled = approval.status !== "pending" ? { text: settledText(approval, deviceNames), at: approval.answeredAt } : null;
  const shown = done ?? settled ?? (gone ? { text: GONE_TEXT } : null);
  const keys = !shown && !ro && (approval.kind === "tool" || approval.kind === "plan");
  const { ref, newest } = useAnswerCard(approval.createdAt, keys);
  if (shown) return <AnsweredLine {...shown} />;
  if (approval.kind === "terminal") return <TerminalWaitCard approval={approval} compact={compact} />;

  const suggestions = suggestionsOf(approval) as Record<string, unknown>[];
  const always = alwaysLabel(suggestions);
  const choice = alwaysChoice(suggestions);
  const answer = (body: Body) => {
    if (checking) return;
    send(() => answerApproval(approval.id, body), (a) => {
      setDone({ text: voidedText(a) ?? `${SAY().answered(a.status === "allowed", whoAnswered(a.by, deviceNames))}${body.always ? ` · ${always ?? SAY().remembered}` : ""}`, at: a.answeredAt });
      onAnswered?.(a);
    });
  };
  // `inert` alone keeps the look; the dimmed one and its line come once the wait is worth saying.
  const off = busy || checking === "stale";
  const t = SAY();
  const plan = approval.kind === "plan";
  const words = approval.kind === "tool" ? actionWords(approval) : null;
  const twice = !!words?.twice;
  return (
    // The ring stands whenever Y and N work, however the focus got here.
    <article ref={ref} id={needAnchor(`approval:${approval.id}`)} aria-label={t.label(approval.tool)} tabIndex={keys ? -1 : undefined} {...(keys ? { "aria-keyshortcuts": "Alt+Shift+A" } : {})}
      onKeyDown={keys && !checking ? (e) => { if (pressAnswer(e.nativeEvent, e.target, e.currentTarget)) e.preventDefault(); } : undefined}
      className={cn("flex min-w-0 flex-col rounded-lg", NEEDS_YOU_BG, keys && "outline-hidden focus:ring-2 focus:ring-ring focus:ring-inset", compact ? "gap-2 p-3" : "gap-3 p-4")}>
      <header className="flex flex-wrap items-center gap-2">
        <ToneBadge tone="warning" icon={toolIcon(approval.tool)} className={ON_AMBER}>{approval.kind === "question" ? t.question : plan ? t.plan : approval.tool}</ToneBadge>
        <span className="text-sm text-muted-foreground">{words ? t.needs : plan ? t.proposes : t.asks}</span>
        <span className="ml-auto text-xs text-muted-foreground"><RelativeTime iso={approval.createdAt} clock /></span>
      </header>
      {words && <h3 className="text-base leading-snug font-medium [overflow-wrap:anywhere]">{words.title}</h3>}
      {words && <RequestDetails warning={warningOf(words)} details={requestDetails(approval.input)} shown={words.neutral} />}
      {plan && (planOf(approval) === PLAN_IN_CHAT && planId
        ? <PlanLink planId={planId} />
        : <pre className="max-h-72 overflow-auto rounded-md bg-muted/50 px-3 py-2 font-sans text-sm whitespace-pre-wrap">{planOf(approval) === PLAN_IN_CHAT ? t.planInChat : planOf(approval) || t.emptyPlan}</pre>)}
      {approval.kind === "question" && !ro && <div inert={!!checking}><QuestionForm questions={questionsOf(approval)} busy={off} onSubmit={(answers) => answer({ decision: "allow", answers })} /></div>}
      {approval.kind === "question" && ro && <p className="text-sm">{questionsOf(approval).map((q) => q.question).join(" · ")}</p>}
      {approval.kind !== "question" && !ro && (
        <div className="flex flex-col gap-1.5" inert={!!checking}>
          <div className="flex flex-wrap gap-2">
            <PressButton data-answer="allow" label={words?.allow ?? PLAN_SAY().approve} twice={twice} disabled={off} onPress={() => answer({ decision: "allow" })} />
            {choice && <PressButton label={choice.button} twice={twice} variant="outline" disabled={off} title={always ?? undefined} onPress={() => answer({ decision: "allow", always: true })} />}
            <Button data-answer="deny" size="sm" variant="outline" disabled={off}className={BTN} onClick={() => answer(plan ? { decision: "deny", message: KEEP_PLANNING } : { decision: "deny" })}>{words?.deny ?? PLAN_SAY().keep}</Button>
          </div>
          {/* What "Always" remembers can be long (rules, folders, modes): it wraps here, never inside the button. */}
          {choice && <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">{t.remembers(choice.button, choice.items.join(" · "))}</p>}
          {choice && <AlwaysUndoLine undo={alwaysUndo(suggestions)} cwd={cwd} />}
          {newest && <p className="hidden text-xs text-muted-foreground [@media(pointer:fine)]:block"><kbd className="font-sans">{ANSWER_KEY}</kbd>{t.then} <kbd className="font-sans">Y</kbd>{twice ? t.twice : ""} {t.toAllow} <kbd className="font-sans">N</kbd> {t.toRefuse}</p>}
        </div>
      )}
      <EndsLine expiresAt={approval.expiresAt} what={words ? t.refused : t.closes} />
      {ro && <ApprovalReadOnlyHint />}
      {checking === "stale" && <CheckingLine />}
      {error && <p role="alert" className="text-xs text-tone-danger-fg">{error}</p>}
    </article>
  );
}
