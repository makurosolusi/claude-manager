import { QuestionForm } from "@/components/approval.question.tsx";
import { useAnswer } from "@/components/approval.parts.tsx";
import { answerApproval } from "@/lib/managers.client.ts";
import { refreshNeeds } from "@/lib/needs.store.ts";
import type { NeedRow } from "@/lib/overview.suggest.ts";

/** The form of a question the chat stands still for. */
export function BlockingQuestion({ ask }: { ask: NonNullable<NeedRow["ask"]> }) {
  const { busy, error, send } = useAnswer((e) => /answered/i.test(e.serverMessage));
  return (
    <>
      <QuestionForm titled={ask.questions[0]?.question} questions={ask.questions} busy={busy} onSubmit={(answers) => void send(() => answerApproval(ask.approval, { decision: "allow", answers }), () => void refreshNeeds())} />
      {error && <p role="alert" className="text-xs text-tone-danger-fg">{error}</p>}
    </>
  );
}
