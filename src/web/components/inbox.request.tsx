import { useEffect, useRef, useState, type ReactNode } from "react";
import { MoreHorizontal } from "lucide-react";
import { NEEDS_YOU_BG } from "@/components/approval.parts.tsx";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { fileLine, type PeerFileView } from "@/components/peers.chat.file.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Popover } from "@/components/ui/popover.tsx";
import { Select } from "@/components/ui/select.tsx";
import { asksWork, mustRead, outcomeText, revealHidden, type ThreadManager } from "@/lib/inbox.thread.view.ts";
import { REQUEST_SAY } from "@/lib/inbox.words.ts";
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
  /** Something of the message is not on screen yet: no Do it. */
  unread: boolean;
  /** "Read it all" was pressed: the raw words are shown. */
  opened?: boolean;
  busy: boolean;
  /** "Read it all" in the conversation; on the card, opens the conversation. */
  onRead: () => void;
  onDecide: (action: ReviewAction) => void;
  /** More buttons after Decline. */
  children?: ReactNode;
  /** On the floating card: the small buttons of a toast, and never more than two. */
  card?: boolean;
}

/** A request's buttons, in the conversation and on the pop-up card. Do it covers the whole message, so it is offered only once all of it was shown. */
export function RequestAnswer(p: RequestAnswerProps) {
  const t = REQUEST_SAY();
  const words = p.text === null ? null : revealHidden(p.text);
  const box = useRef<HTMLQuoteElement>(null);
  // "Read it all" is gone once pressed: the focus goes to the words, and the card with its buttons comes into view.
  useEffect(() => {
    if (!p.opened) return;
    box.current?.focus({ preventScroll: true });
    box.current?.parentElement?.scrollIntoView({ block: "nearest" });
  }, [p.opened]);
  const size = p.card ? "xs" : "sm";
  const doIt = words && !p.unread && p.able && <Button type="button" size={size} className={TAP} disabled={p.busy} onClick={() => p.onDecide("forward")}>{t.doIt}</Button>;
  return (
    <>
      {p.opened && words && (
        <blockquote ref={box} tabIndex={0} aria-label={t.ownWords(p.from)}className="focus-ring max-h-[30dvh] overflow-y-auto rounded-md bg-muted/50 px-2 py-1.5 whitespace-pre-wrap [overflow-wrap:anywhere]">
          {words.text || t.onlyFile}
        </blockquote>
      )}
      {p.opened && words?.hidden && <p className="text-xs text-tone-warning-fg">{t.hidden}</p>}
      {p.file && (p.card
        ? <button type="button" onClick={p.onRead} className="focus-ring w-fit max-w-full rounded-sm text-left text-xs [overflow-wrap:anywhere] text-muted-foreground hover:underline max-sm:-my-3.5 max-sm:min-h-11 max-sm:py-3.5">{fileLine(p.file)}</button>
        : <p className="text-xs [overflow-wrap:anywhere] text-muted-foreground">{t.attached(fileLine(p.file))}</p>)}
      {!words && <p className="text-xs text-muted-foreground">{t.noText}</p>}
      {words && !p.able && <p className="text-xs text-muted-foreground">{t.gone}</p>}
      <div className="flex flex-wrap items-center gap-2">
        {p.card
          ? doIt || <Button type="button" size={size} className={TAP} onClick={p.onRead}>{t.open}</Button>
          : <>{words && p.unread && <Button type="button" size={size} className={TAP} onClick={p.onRead}>{t.readAll}</Button>}{doIt}</>}
        <Button type="button" size={size} variant="outline" className={TAP} disabled={p.busy} onClick={() => p.onDecide("reject")}>{t.no}</Button>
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

/** Under a friend's message: the request for work with Do it and Decline, or how it ended. Any other message has nothing here. */
export function InboxRequest(p: InboxRequestProps) {
  const [opened, setOpened] = useState(false);
  const [picking, setPicking] = useState(false);
  const [to, setTo] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [acted, setActed] = useState(false);
  const after = useRef<HTMLParagraphElement>(null);
  const t = REQUEST_SAY();
  const done = outcomeText(p.review, p.manager?.name ?? t.anotherName);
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

  const title = t.asks(p.from, revealHidden(p.review.ask!).text);
  const choices = p.choices.filter((c) => c.handle !== p.manager?.handle);
  return (
    <section aria-label={title} data-companion-row="never" className={`flex min-w-0 flex-col gap-2 rounded-xl p-3 text-sm text-foreground ${NEEDS_YOU_BG}`}>
      <p className="font-medium [overflow-wrap:anywhere]">{title}</p>
      <RequestAnswer from={p.from} text={p.text} file={p.file} able={p.manager !== null} opened={opened} unread={!opened && p.text !== null && mustRead(p.text, p.file, "chat")}
        busy={p.busy} onRead={() => setOpened(true)} onDecide={act}>
        <Popover label={t.more} trigger={(trigger) => (
          <Button {...trigger} type="button" size="icon" variant="ghost" className="size-11 text-muted-foreground sm:size-8" aria-label={t.more}><MoreHorizontal aria-hidden /></Button>
        )}>
          <div className="flex flex-col gap-1 p-2">
            {/* Another manager's yes covers the same words, so they are shown first. */}
            {!p.phone && <Button type="button" variant="ghost" className={`justify-start ${TAP}`} disabled={p.busy || p.text === null || !choices.length} aria-expanded={picking} onClick={(e) => { hideMenu(e.currentTarget); setOpened(true); setPicking(true); }}>{t.otherPick}</Button>}
            <Button type="button" variant="ghost" className={`justify-start text-tone-danger-fg ${TAP}`} disabled={p.busy} onClick={(e) => { hideMenu(e.currentTarget); setConfirming(true); }}>{t.block}</Button>
          </div>
        </Popover>
      </RequestAnswer>
      {picking && (
        <div className="flex flex-wrap items-center gap-2">
          <Select label={t.otherManager} className={`min-w-0 flex-1 ${TAP}`} value={to} onChange={(e) => setTo(e.target.value)}>
            <option value="">{t.pick}</option>
            {choices.map((c) => <option key={c.handle} value={c.handle}>{revealHidden(c.label).text}</option>)}
          </Select>
          <Button type="button" size="sm" className={TAP} disabled={p.busy || !to} onClick={() => act("redirect", to)}>{t.give}</Button>
        </div>
      )}
      {note}
      <ConfirmDialog open={confirming} destructive busy={p.busy} title={t.blockTitle(p.from)} confirmLabel={t.block}
        body={t.blockBody}
        onConfirm={() => { setConfirming(false); act("reject-block"); }} onCancel={() => setConfirming(false)} />
    </section>
  );
}

const hideMenu = (el: HTMLElement): void => el.closest<HTMLElement>("[popover]")?.hidePopover();
