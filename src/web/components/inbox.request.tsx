import { useEffect, useRef, useState, type ReactNode } from "react";
import { MoreHorizontal } from "lucide-react";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { fileLine, type PeerFileView } from "@/components/peers.chat.file.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Popover } from "@/components/ui/popover.tsx";
import { Select } from "@/components/ui/select.tsx";
import { asksWork, HIDDEN_NOTE, mustRead, outcomeText, revealHidden, type ThreadManager } from "@/lib/inbox.thread.view.ts";
import type { MessageReview, ReviewAction } from "@/lib/messages.client.ts";

const TAP = "max-sm:min-h-11";

export interface RequestAnswerProps {
  /** Who wrote, already safe to show. */
  from: string;
  /** The friend's words as stored; null when they are not on this device. */
  text: string | null;
  file?: PeerFileView | null;
  /** There is a manager here to do it. */
  able: boolean;
  /** Something of the message is not on screen yet: Do it comes after "Read it all". */
  unread: boolean;
  /** "Read it all" was pressed: the raw words are shown. */
  opened: boolean;
  busy: boolean;
  onRead: () => void;
  onDecide: (action: ReviewAction) => void;
  /** More buttons after No. */
  children?: ReactNode;
}

/** A request's buttons, in the conversation and on the pop-up card. Do it covers the whole message, so it is offered only once all of it was shown. */
export function RequestAnswer(p: RequestAnswerProps) {
  const words = p.text === null ? null : revealHidden(p.text);
  const box = useRef<HTMLQuoteElement>(null);
  // "Read it all" is gone once pressed: the focus goes to the words, and the card with its buttons comes into view.
  useEffect(() => {
    if (!p.opened) return;
    box.current?.focus({ preventScroll: true });
    box.current?.parentElement?.scrollIntoView({ block: "nearest" });
  }, [p.opened]);
  return (
    <>
      {p.opened && words && (
        <blockquote ref={box} tabIndex={0} aria-label={`${p.from}'s own words`} className="focus-ring max-h-[30dvh] overflow-y-auto rounded-md bg-muted/50 px-2 py-1.5 whitespace-pre-wrap [overflow-wrap:anywhere]">
          {words.text || "No text, only a file."}
        </blockquote>
      )}
      {p.opened && words?.hidden && <p className="text-xs text-tone-warning-fg">{HIDDEN_NOTE}</p>}
      {p.file && <p className="text-xs [overflow-wrap:anywhere] text-muted-foreground">Attached: {fileLine(p.file)} (the manager only learns the file exists)</p>}
      {!words && <p className="text-xs text-muted-foreground">The text is not stored on this device, so you can only say No.</p>}
      {words && !p.able && <p className="text-xs text-muted-foreground">The manager it was written to is not here any more.</p>}
      <div className="flex flex-wrap items-center gap-2">
        {words && p.unread && <Button type="button" size="sm" className={TAP} onClick={p.onRead}>Read it all</Button>}
        {words && !p.unread && p.able && <Button type="button" size="sm" className={TAP} disabled={p.busy} onClick={() => p.onDecide("forward")}>Do it</Button>}
        <Button type="button" size="sm" variant="outline" className={TAP} disabled={p.busy} onClick={() => p.onDecide("reject")}>No</Button>
        {p.children}
      </div>
    </>
  );
}

export interface InboxRequestProps {
  review: MessageReview;
  from: string;
  text: string | null;
  file?: PeerFileView | null;
  /** The manager the message was written to, or given to; null when not known here. */
  manager: ThreadManager | null;
  choices: { handle: string; label: string }[];
  /** A paired phone: it answers and blocks, but gives nothing to another manager. */
  phone?: boolean;
  busy: boolean;
  /** What went wrong, or what to know, after the last decision here. */
  note?: string | null;
  onDecide: (action: ReviewAction, to?: string) => void;
}

/** Under a friend's message: the request for work with Do it and No, or how it ended. Any other message has nothing here. */
export function InboxRequest(p: InboxRequestProps) {
  const [opened, setOpened] = useState(false);
  const [picking, setPicking] = useState(false);
  const [to, setTo] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [acted, setActed] = useState(false);
  const after = useRef<HTMLParagraphElement>(null);
  const done = outcomeText(p.review, p.manager?.name ?? "Another manager");
  // The pressed button is gone or was off meanwhile: focus goes to what it led to.
  useEffect(() => { if (acted && !p.busy && (done || p.note)) { after.current?.focus(); setActed(false); } }, [acted, done, p.note, p.busy]);

  const act = (action: ReviewAction, target?: string) => { setActed(true); setPicking(false); p.onDecide(action, target); };
  const note = p.note && <p ref={after} tabIndex={-1} role="alert" className="focus-ring rounded-sm text-xs text-tone-warning-fg">{p.note}</p>;
  if (done) {
    // A note on a yes says why nothing started, so "is on it" would be wrong beside it.
    const started = !(p.note && (p.review.state === "forwarded" || p.review.state === "redirected"));
    return (
      <div className="flex flex-col gap-1 text-xs text-muted-foreground">
        {started && <p ref={p.note ? undefined : after} tabIndex={-1} role="status" className="focus-ring rounded-sm">{done}</p>}
        {note}
      </div>
    );
  }
  if (!asksWork(p.review)) return null;

  const title = `${p.from} asks: ${revealHidden(p.review.ask!).text}`;
  const choices = p.choices.filter((c) => c.handle !== p.manager?.handle);
  return (
    <section aria-label={title} data-companion-row="never" className="flex min-w-0 flex-col gap-2 rounded-xl border border-tone-warning-border bg-card p-3 text-sm text-card-foreground">
      <p className="font-medium [overflow-wrap:anywhere]">{title}</p>
      <RequestAnswer from={p.from} text={p.text} file={p.file} able={p.manager !== null} opened={opened} unread={!opened && p.text !== null && mustRead(p.text, p.file, "chat")}
        busy={p.busy} onRead={() => setOpened(true)} onDecide={act}>
        <Popover label="More answers" trigger={(t) => (
          <Button {...t} type="button" size="icon" variant="ghost" className="size-11 text-muted-foreground sm:size-8" aria-label="More answers"><MoreHorizontal aria-hidden /></Button>
        )}>
          <div className="flex flex-col gap-1 p-2">
            {/* Another manager's yes covers the same words, so they are shown first. */}
            {!p.phone && <Button type="button" variant="ghost" className={`justify-start ${TAP}`} disabled={p.busy || p.text === null || !choices.length} aria-expanded={picking} onClick={(e) => { hideMenu(e.currentTarget); setOpened(true); setPicking(true); }}>Another manager…</Button>}
            <Button type="button" variant="ghost" className={`justify-start text-tone-danger-fg ${TAP}`} disabled={p.busy} onClick={(e) => { hideMenu(e.currentTarget); setConfirming(true); }}>Block</Button>
          </div>
        </Popover>
      </RequestAnswer>
      {picking && (
        <div className="flex flex-wrap items-center gap-2">
          <Select label="Another manager" className={`min-w-0 flex-1 ${TAP}`} value={to} onChange={(e) => setTo(e.target.value)}>
            <option value="">Pick a manager</option>
            {choices.map((c) => <option key={c.handle} value={c.handle}>{revealHidden(c.label).text}</option>)}
          </Select>
          <Button type="button" size="sm" className={TAP} disabled={p.busy || !to} onClick={() => act("redirect", to)}>Give it to them</Button>
        </div>
      )}
      {note}
      <ConfirmDialog open={confirming} destructive busy={p.busy} title={`Block ${p.from}?`} confirmLabel="Block"
        body="They can no longer reach you, and their other waiting messages are turned away. You can unblock them later."
        onConfirm={() => { setConfirming(false); act("reject-block"); }} onCancel={() => setConfirming(false)} />
    </section>
  );
}

const hideMenu = (el: HTMLElement): void => el.closest<HTMLElement>("[popover]")?.hidePopover();
