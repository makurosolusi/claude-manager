// "What is not right yet?", asked before a request is opened again: in its window and under its block in a report.
import { useState } from "react";
import type { RequestRow } from "../../tasks/requests.types.ts";
import { REOPEN_WHY_MAX } from "../../tasks/tasks.types.ts";
import { TAP, TAP_ROW } from "@/components/card.actions.tsx";
import { runAct, type Notice } from "@/components/requests.actions.tsx";
import { inputClass } from "@/components/requests.input.ts";
import { Button } from "@/components/ui/button.tsx";
import { cn } from "@/lib/cn.ts";
import { patchRequests, requestsState, useRequestsState } from "@/lib/requests.store.ts";
import { REQUEST_WORDS } from "@/lib/requests.words.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  { wrong: "What is not right yet?", send: "Send to the manager", sending: "Sending…" },
  { wrong: "Apa yang belum beres?", send: "Kirim ke manager", sending: "Mengirim…" },
);

function setDraft(project: string, key: string, text: string): void {
  const { [key]: _old, ...rest } = requestsState(project).drafts;
  patchRequests(project, { drafts: text ? { ...rest, [key]: text } : rest });
}

/** Asks what is wrong before the request is opened again; what he typed stays until it is sent. */
export function WhyForm({ project, row, tell, focus, onDone, onBack }: { project: string; row: RequestRow; tell: (n: Notice) => void; focus: boolean; onDone: () => void; onBack: () => void }) {
  const t = SAY();
  const draft = useRequestsState(project).drafts[row.key] ?? "";
  const [sending, setSending] = useState(false);
  const send = async (form: Element) => {
    const why = draft.trim();
    if (!why || sending) return;
    // The form goes once it is sent: the focus stays in what holds it.
    form.closest?.<HTMLElement>("[data-keep]")?.focus?.();
    setSending(true);
    const out = await runAct({ project, row, tell }, "reopen", undefined, why);
    setSending(false);
    if (!out?.ok) return;
    setDraft(project, row.key, "");
    onDone();
  };
  return (
    <form className="flex min-w-0 flex-col gap-2" onSubmit={(e) => { e.preventDefault(); void send(e.currentTarget); }}>
      <label className="flex min-w-0 flex-col gap-1.5 text-sm font-medium">{t.wrong}
        <textarea autoFocus={focus} required rows={3} maxLength={REOPEN_WHY_MAX} value={draft} className={cn(inputClass, "w-full py-1.5 font-normal")} onChange={(e) => setDraft(project, row.key, e.target.value)} />
      </label>
      <div className={cn("flex flex-wrap justify-end gap-2", TAP_ROW)}>
        <Button type="button" size="xs" variant="ghost" className={TAP} onClick={onBack}>{REQUEST_WORDS().back}</Button>
        <Button type="submit" size="xs" className={TAP} busy={sending && "send"} disabled={sending || !draft.trim()}>{sending ? t.sending : t.send}</Button>
      </div>
    </form>
  );
}
