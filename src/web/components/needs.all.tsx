import { useState } from "react";
import { TAP, TAP_ROW, TAP_SPACE } from "@/components/card.actions.tsx";
import { useNeedsActions, type NeedsActions } from "@/components/needs.act.tsx";
import { Button } from "@/components/ui/button.tsx";
import { cn } from "@/lib/cn.ts";
import { fmtInt, plural } from "@/lib/format.ts";
import { useNeeds } from "@/lib/needs.store.ts";
import { acceptAll, type AcceptAll } from "@/lib/overview.suggest.ts";
import { words } from "../../lang/lang.ts";

/** Below this there is nothing "all" would spare him. */
export const ACCEPT_ALL_MIN = 2;

const SAY = words(
  {
    region: "Yes to all", left: (n: number) => (n === 1 ? "1 question has no recommendation and stays open." : `${n} questions have no recommendation and stay open.`),
    send: (n: number) => `Send ${plural(n, "answer")}`, cancel: "Cancel", all: (n: number) => `Yes to all (${n})`,
  },
  {
    region: "Ya untuk semua", left: (n) => `${fmtInt(n)} pertanyaan tidak punya saran dan tetap terbuka.`,
    send: (n) => `Kirim ${fmtInt(n)} jawaban`, cancel: "Tidak jadi", all: (n) => `Ya untuk semua (${fmtInt(n)})`,
  },
);

/** The answers "yes to all" gives, before anything is sent: each question with its answer, then Send. */
export function AcceptAllList({ all, busy, onSend, onCancel }: { all: AcceptAll; busy: boolean; onSend: () => void; onCancel: () => void }) {
  const t = SAY();
  return (
    <section aria-label={t.region}className="flex min-w-0 flex-col gap-2 rounded-md border bg-background p-2.5">
      <ul className="flex max-h-60 min-w-0 flex-col gap-1.5 overflow-y-auto">
        {all.answers.map((a) => <li key={a.id} className="min-w-0 text-xs [overflow-wrap:anywhere]"><span className="text-muted-foreground">{a.question}</span> <strong className="font-medium">{a.answer}</strong>{a.note && <span className="block text-muted-foreground">{a.note}</span>}</li>)}
      </ul>
      {all.left > 0 && <p className="text-xs text-muted-foreground">{t.left(all.left)}</p>}
      <div className={cn("flex flex-wrap gap-1.5", TAP_ROW)}>
        <Button type="button" size="xs" className={TAP} disabled={busy} onClick={onSend}>{t.send(all.answers.length)}</Button>
        <Button type="button" size="xs" variant="ghost" className={TAP} onClick={onCancel}>{t.cancel}</Button>
      </div>
    </section>
  );
}

/** "Yes to all (3)" of the list: one button that first shows the answers. Nothing with fewer than two. */
export function AcceptAllButton({ all, actions }: { all: AcceptAll; actions: NeedsActions }) {
  const [open, setOpen] = useState(false);
  if (all.answers.length < ACCEPT_ALL_MIN) return null;
  if (!open) return <Button type="button" size="xs" variant="outline" className={cn("self-start", TAP, TAP_SPACE)} onClick={() => setOpen(true)}>{SAY().all(all.answers.length)}</Button>;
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
