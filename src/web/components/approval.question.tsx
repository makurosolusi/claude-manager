import { useState } from "react";
import { words } from "../../lang/lang.ts";
import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import type { AskQuestion } from "@/lib/approval.summary.ts";

const SAY = words(
  { unshown: "This question could not be shown. Reply in the chat instead.", other: "Other", own: "Type your own answer", send: "Send answer" },
  { unshown: "Pertanyaan ini tidak bisa ditampilkan. Balas saja di chat.", other: "Lainnya", own: "Ketik jawaban Anda sendiri", send: "Kirim jawaban" },
);

interface Props { questions: AskQuestion[]; busy: boolean; onSubmit: (answers: Record<string, string>) => void; /** A question that already stands above the form: here only a screen reader hears it. */ titled?: string }

/** AskUserQuestion body: options as buttons plus an "Other" field. One single-choice question answers on tap; several or multi-choice need Send. */
export function QuestionForm({ questions, busy, onSubmit, titled }: Props) {
  const [picks, setPicks] = useState<Record<string, string[]>>({});
  const [other, setOther] = useState<Record<string, string>>({});
  const instant = questions.length === 1 && !questions[0]!.multiSelect;
  const answerOf = (q: AskQuestion) => other[q.question]?.trim() || (picks[q.question] ?? []).join(", ");
  const complete = questions.length > 0 && questions.every((q) => answerOf(q));
  // Read by the update dialog (update.dialog.ts): it must not open over a half-given answer.
  const begun = questions.some((q) => answerOf(q));
  const submit = () => onSubmit(Object.fromEntries(questions.map((q) => [q.question, answerOf(q)])));
  const pick = (q: AskQuestion, label: string) => {
    if (instant) return onSubmit({ [q.question]: label });
    setOther((o) => ({ ...o, [q.question]: "" }));
    setPicks((p) => {
      const cur = p[q.question] ?? [];
      return { ...p, [q.question]: q.multiSelect ? (cur.includes(label) ? cur.filter((l) => l !== label) : [...cur, label]) : [label] };
    });
  };
  const t = SAY();
  if (!questions.length) return <p className="text-sm text-muted-foreground">{t.unshown}</p>;
  return (
    // Laid out by its own width: this form also sits in narrow columns of a wide window.
    <form data-half-answered={begun ? "" : undefined} className="@container flex min-w-0 flex-col gap-4" onSubmit={(e) => { e.preventDefault(); if (complete && !busy) submit(); }}>
      {questions.map((q, i) => (
        <fieldset key={q.question} className="flex min-w-0 flex-col gap-2">
          {/* A legend takes no part in the fieldset's flex gap. */}
          <legend className={q.question === titled ? "sr-only" : "mb-2 text-sm font-medium text-foreground"}>{q.header && <span className="mr-2 rounded-sm bg-foreground/[0.06] px-1.5 text-xs font-normal text-muted-foreground">{q.header}</span>}{q.question}</legend>
          <div className="flex flex-col gap-2 @sm:flex-row @sm:flex-wrap">
            {q.options.map((o) => (
              <Button key={o.label} type="button" variant={(picks[q.question] ?? []).includes(o.label) && !other[q.question] ? "default" : "outline"} disabled={busy} title={o.description}
                aria-pressed={instant ? undefined : (picks[q.question] ?? []).includes(o.label)} className="max-sm:min-h-11 h-auto min-h-9 flex-col items-start gap-0 py-1.5 text-left whitespace-normal" onClick={() => pick(q, o.label)}>
                <span>{o.label}</span>
                {o.description && <span className="text-xs font-normal opacity-80">{o.description}</span>}
              </Button>
            ))}
          </div>
          {/* Send ends the form, beside the last free-text field (under it when narrow). */}
          <div className="flex flex-col gap-2 @sm:flex-row @sm:items-end">
            <label className="flex min-w-0 flex-1 flex-col gap-1 text-xs text-muted-foreground">{t.other}
              <Input value={other[q.question] ?? ""} maxLength={500} placeholder={t.own} disabled={busy} className="max-sm:min-h-11"
                onChange={(e) => { setOther((o) => ({ ...o, [q.question]: e.target.value })); setPicks((p) => ({ ...p, [q.question]: [] })); }} />
            </label>
            {i === questions.length - 1 && <Button type="submit" disabled={busy || !complete} className="max-sm:min-h-11">{t.send}</Button>}
          </div>
        </fieldset>
      ))}
    </form>
  );
}
