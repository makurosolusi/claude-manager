import { useState } from "react";
import { useNeedsActions, type NeedsActions } from "@/components/needs.act.tsx";
import { Button } from "@/components/ui/button.tsx";
import { plural } from "@/lib/format.ts";
import { useNeeds } from "@/lib/needs.store.ts";
import { acceptAll, type AcceptAll } from "@/lib/overview.suggest.ts";

/** Below this there is nothing "all" would spare him. */
export const ACCEPT_ALL_MIN = 2;

/** The answers "yes to all" gives, before anything is sent: each question with its answer, then Send. */
export function AcceptAllList({ all, busy, onSend, onCancel }: { all: AcceptAll; busy: boolean; onSend: () => void; onCancel: () => void }) {
  return (
    <section aria-label="Yes to all" className="flex min-w-0 flex-col gap-2 rounded-md border bg-background p-2.5">
      <ul className="flex max-h-60 min-w-0 flex-col gap-1.5 overflow-y-auto">
        {all.answers.map((a) => <li key={a.id} className="min-w-0 text-xs [overflow-wrap:anywhere]"><span className="text-muted-foreground">{a.question}</span> <strong className="font-medium">{a.answer}</strong>{a.note && <span className="block text-muted-foreground">{a.note}</span>}</li>)}
      </ul>
      {all.left > 0 && <p className="text-xs text-muted-foreground">{all.left === 1 ? "1 question has no recommendation and stays open." : `${all.left} questions have no recommendation and stay open.`}</p>}
      <div className="flex flex-wrap gap-1.5">
        <Button type="button" size="xs" disabled={busy} onClick={onSend}>Send {plural(all.answers.length, "answer")}</Button>
        <Button type="button" size="xs" variant="ghost" onClick={onCancel}>Cancel</Button>
      </div>
    </section>
  );
}

/** "Yes to all (3)" of the list: one button that first shows the answers. Nothing with fewer than two. */
export function AcceptAllButton({ all, actions }: { all: AcceptAll; actions: NeedsActions }) {
  const [open, setOpen] = useState(false);
  if (all.answers.length < ACCEPT_ALL_MIN) return null;
  if (!open) return <Button type="button" size="xs" variant="outline" className="self-start" onClick={() => setOpen(true)}>Yes to all ({all.answers.length})</Button>;
  return <AcceptAllList all={all} busy={all.answers.some((a) => actions.busy.has(`question:${a.id}`))} onCancel={() => setOpen(false)} onSend={() => { setOpen(false); actions.answerAll(all.answers); }} />;
}

/**
 * For the message box, always mounted there: while `open` (he typed "ya semua") it shows the answers of this chat's questions and sends them
 * on Send; closed it keeps only the Undo of what was sent. Open it only when `acceptAll(getNeeds().view, chat).answers.length >=
 * ACCEPT_ALL_MIN`; else his text is an ordinary message.
 */
export function AcceptAllOf({ chat, open, onClose }: { chat: string; open: boolean; onClose: (sent: boolean) => void }) {
  const all = acceptAll(useNeeds().view, chat);
  const actions = useNeedsActions();
  return (
    <>
      {open && <AcceptAllList all={all} busy={!all.answers.length} onCancel={() => onClose(false)} onSend={() => { actions.answerAll(all.answers); onClose(true); }} />}
      {actions.said}
    </>
  );
}
