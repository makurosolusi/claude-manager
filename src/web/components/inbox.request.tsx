import { useEffect, useRef, useState, type ReactNode } from "react";
import { MoreHorizontal } from "lucide-react";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { fileLine, type PeerFileView } from "@/components/peers.chat.file.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Popover } from "@/components/ui/popover.tsx";
import { Select } from "@/components/ui/select.tsx";
import { HIDDEN_NOTE, outcomeText, PHONE_DECIDE_HINT, READ_HINT, revealHidden, SEND_HINT, sentLine, type ThreadManager } from "@/lib/inbox.thread.view.ts";
import type { MessageReview, ReviewAction } from "@/lib/messages.client.ts";

const TAP = "max-sm:min-h-11";
/** A button with a manager's name: it may wrap, and is never lower than the plain ones beside it (h-8). */
const NAMED = `${TAP} h-auto whitespace-normal sm:min-h-8 max-sm:basis-full!`;

export interface InboxRequestProps {
  review: MessageReview;
  /** Who wrote, already safe to show. */
  from: string;
  /** Set when the message goes to the manager by itself later, and says when: no card then. */
  later?: string | null;
  /** The friend's words as stored; null when they are not on this device. */
  text: string | null;
  file?: PeerFileView | null;
  /** The manager the message was written to; null when none on this device. */
  manager: ThreadManager | null;
  /** That manager is Central: it reads messages and does not answer them. */
  reads?: boolean;
  /** The manager it was given to, and whether that one is busy now. */
  givenTo?: ThreadManager | null;
  working?: boolean;
  choices: { handle: string; label: string }[];
  /** An undecided message nobody has answered yet: it gets a card instead of the menu. */
  waits?: boolean;
  /** The manager already has it as a message (it is reading it, or answered). */
  handled?: boolean;
  /** The owner just sent it to the manager as a message. */
  sent?: boolean;
  /** A paired phone: decisions are off. */
  phone: boolean;
  busy: boolean;
  /** What went wrong, or what to know, after the last decision here. */
  note?: string | null;
  onDecide: (action: ReviewAction, to?: string) => void;
}

/** Under a friend's message: the card that asks for work or waits for the owner, the message menu, or how it ended. */
export function InboxRequest(p: InboxRequestProps) {
  const [picking, setPicking] = useState(false);
  const [to, setTo] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [acted, setActed] = useState(false);
  const after = useRef<HTMLParagraphElement>(null);
  const manager = p.manager?.name ?? null;
  const done = outcomeText(p.review, p.givenTo?.name ?? manager ?? "Another manager");
  // The pressed button is gone or was off meanwhile: focus goes to what it led to.
  useEffect(() => { if (acted && !p.busy && (done || p.note || p.sent)) { after.current?.focus(); setActed(false); } }, [acted, done, p.note, p.sent, p.busy]);

  const off = p.busy || p.phone;
  const choices = p.choices.filter((c) => c.handle !== p.manager?.handle);
  const act = (action: ReviewAction, target?: string) => { setActed(true); setPicking(false); p.onDecide(action, target); };
  const note = p.note && <p ref={after} tabIndex={-1} role="alert" className="focus-ring rounded-sm text-xs text-tone-warning-fg">{p.note}</p>;
  if (done) {
    return (
      <div className="flex flex-col gap-1 text-xs text-muted-foreground">
        <p ref={p.note ? undefined : after} tabIndex={-1} role="status" className="focus-ring rounded-sm">{done}</p>
        {p.working && <p role="status">{p.givenTo?.name ?? manager} is working on it</p>}
        {note}
      </div>
    );
  }

  const picker = picking && (
    <div className="flex flex-wrap items-center gap-2">
      <Select label="Give to another manager" className={`min-w-0 flex-1 ${TAP}`} value={to} onChange={(e) => setTo(e.target.value)}>
        <option value="">Pick a manager</option>
        {choices.map((c) => <option key={c.handle} value={c.handle}>{revealHidden(c.label).text}</option>)}
      </Select>
      <Button type="button" size="sm" className={TAP} disabled={off || !to} onClick={() => act("redirect", to)}>Send there</Button>
    </div>
  );
  const words = p.text === null ? null : revealHidden(p.text);
  const send = manager && !p.handled && !p.sent && (
    <Button type="button" size="sm" className={NAMED} disabled={off || words === null} onClick={() => act("message")}>Send to {manager}</Button>
  );
  const yes = manager && (
    <Button type="button" size="sm" variant="outline" className={NAMED} disabled={off || words === null} onClick={() => act("forward")}>Yes, let {manager} do it</Button>
  );
  const no = <Button type="button" size="sm" variant="outline" className={TAP} disabled={off} onClick={() => act("reject")}>No</Button>;
  const another = (
    <Button type="button" size="sm" variant="outline" className={TAP} disabled={off || !choices.length} aria-expanded={picking} onClick={() => setPicking((v) => !v)}>Another manager…</Button>
  );
  const block = <Button type="button" size="sm" variant="destructive" className={TAP} disabled={off} onClick={() => setConfirming(true)}>Block</Button>;
  const hint = p.phone && <p className="text-xs text-muted-foreground">{PHONE_DECIDE_HINT}</p>;
  const menu = (children: ReactNode) => (
    <Popover label="Message options" trigger={(t) => (
      <Button {...t} type="button" size="icon" variant="ghost" className="size-11 text-muted-foreground sm:size-8" aria-label="Message options"><MoreHorizontal aria-hidden /></Button>
    )}>
      <div className="flex flex-col gap-1 p-2">{children}</div>
    </Popover>
  );
  const confirm = (
    <ConfirmDialog open={confirming} destructive busy={p.busy} title={`Block ${p.from}?`} confirmLabel="Block"
      body="They can no longer reach you, and their other waiting messages are turned away. You can unblock them later."
      onConfirm={() => { setConfirming(false); act("reject-block"); }} onCancel={() => setConfirming(false)} />
  );

  if (p.sent || p.later || (p.review.state === "direct" && !p.waits)) {
    return (
      <div className="flex flex-col items-start gap-1">
        {p.later && !p.sent && <p className="text-xs text-muted-foreground">{p.later}</p>}
        {p.sent && manager && <p ref={p.note ? undefined : after} tabIndex={-1} role="status" className="focus-ring rounded-sm text-xs text-muted-foreground">{sentLine(manager)}</p>}
        {menu(<>{send}{yes}{no}{another}{block}{hint}</>)}
        {picker}
        {note}
        {confirm}
      </div>
    );
  }

  const asks = p.review.state === "waiting" && !!p.review.ask;
  const title = asks ? `${p.from} asks for work` : `${p.from} wrote to ${manager ?? "you"}`;
  return (
    <section aria-label={title} data-companion-row="never" className={`flex min-w-0 flex-col gap-2 rounded-xl border-2 bg-card p-3 text-sm text-card-foreground ${asks ? "border-tone-warning" : ""}`}>
      <h4 className="font-semibold [overflow-wrap:anywhere]">{title}</h4>
      {p.review.ask && <p className="[overflow-wrap:anywhere] text-muted-foreground">{revealHidden(p.review.ask).text}</p>}
      {words === null ? <p className="text-muted-foreground">The text is not stored on this device, so you cannot say Yes to it.</p> : (asks || words.hidden) && (
        // Raw: the ask is a model's line the sender may have steered, and the bubble above draws the words as markdown. A Yes covers these.
        <blockquote tabIndex={0} aria-label={`${p.from}'s own words`} className="focus-ring max-h-48 overflow-y-auto rounded-md bg-muted/50 px-2 py-1.5 whitespace-pre-wrap [overflow-wrap:anywhere]">
          {words.text || "No text, only a file."}
        </blockquote>
      )}
      {words?.hidden && <p className="text-xs text-tone-warning-fg">{HIDDEN_NOTE}</p>}
      {p.file && <p className="text-xs break-all text-muted-foreground">Attached: {fileLine(p.file)} (the manager only learns the file exists)</p>}
      <div className="flex flex-wrap items-center gap-2 max-sm:[&>button]:flex-1">
        {send}
        {asks ? <>{yes}{no}{another}{block}</> : <>
          {no}
          {menu(<>{yes}{another}{block}</>)}
        </>}
      </div>
      {send && <p className="text-xs text-muted-foreground">{p.reads ? READ_HINT : SEND_HINT}</p>}
      {picker}
      {hint}
      {note}
      {confirm}
    </section>
  );
}
