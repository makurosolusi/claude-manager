import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { SendHorizontal, X } from "lucide-react";
import { animalOf, ManagerAvatar } from "@/components/manager.avatar.tsx";
import { fileLine } from "@/components/peers.chat.file.tsx";
import { Button } from "@/components/ui/button.tsx";
import { loadDraft, saveDraft } from "@/lib/chat.draft.ts";
import { cn } from "@/lib/cn.ts";
import { couldnt } from "@/lib/error.copy.ts";
import { conversationHref } from "@/lib/inbox.conversations.ts";
import { decide, HIDDEN_NOTE, oneAtATime, outcomeText, PHONE_DECIDE_HINT, revealHidden, sentLine, type Act } from "@/lib/inbox.thread.view.ts";
import { actOn, type ReviewAction } from "@/lib/messages.client.ts";
import { frameDetails, loadDetails, waitsForDecision, type CardDetails } from "@/lib/peer.details.ts";
import { CENTRAL_NAME } from "@/lib/central.ts";
import { addKeys, CLOSED_KEY, needsOwner, type PeerMessage, type PopupCard } from "@/lib/peer.notice.ts";
import { postToThread } from "@/lib/peers.client.ts";
import { clock } from "@/lib/peers.client.ts";
import { OFFER_LINE } from "@/lib/peer.system.ts";
import { whyFailed } from "@/lib/workspace.files.ts";

/** How long a card stays that closes by itself (closesItself). */
export const CARD_SECONDS = 10;
/** How long a card says what happened before it closes. */
const DONE_MS = 3_000;
/** A text this short, in this few lines, is shown unclamped. */
const WHOLE_MAX = 100;
const WHOLE_LINES = 3;
const TAP = "min-h-11 sm:min-h-8";
const WIDE = `${TAP} h-auto max-w-full whitespace-normal`;

/** Whether the card counts down: only one that was answered, or needed no answer, with nothing left to decide. */
export const closesItself = (m: PeerMessage, review: CardDetails["review"]): boolean => !needsOwner(m) && !waitsForDecision(m, review);

export const cardTitle = (d: CardDetails): string => (d.review?.ask ? `${d.name} asks for work` : `${d.name} wrote to ${d.manager?.name ?? "you"}`);

export interface MessagePopupViewProps {
  card: PopupCard;
  details: CardDetails;
  /** False: the message text is left out (the owner's setting or privacy mode). */
  showText: boolean;
  /** A paired phone: decisions are off. */
  phone: boolean;
  busy: boolean;
  /** What happened, after an action that went through; the card then closes. */
  done: string | null;
  /** Why the last action did not go through. */
  error: string | null;
  replying: boolean;
  draft: string;
  /** "Read it all" was pressed: the whole message is shown, also when text is otherwise hidden. */
  opened: boolean;
  onReadAll: () => void;
  /** Seconds left before the card closes by itself; null while it stays. */
  left: number | null;
  /** The line about background notifications, on one card only. */
  offer?: { onAsk?: () => void; note?: string } | null;
  onDraft: (text: string) => void;
  onReply: () => void;
  onSend: () => void;
  onDecide: (action: ReviewAction) => void;
  onOpen: () => void;
  onClose: () => void;
}

export function MessagePopupView(p: MessagePopupViewProps) {
  const { card, details: d } = p;
  const waits = waitsForDecision(card.latest, d.review) && !outcomeText(d.review!, "");
  const onlyRead = card.latest.kind === "read" && !waits;
  const needs = (needsOwner(card.latest) && !onlyRead) || waits;
  const title = cardTitle(d);
  const words = revealHidden(d.text);
  const short = words.text.length <= WHOLE_MAX && words.text.split("\n").length <= WHOLE_LINES;
  const expanded = p.opened && d.stored;
  // Yes covers the whole message and its file, so it is offered only once all of it is on screen.
  const seen = d.stored && (expanded || (p.showText && short && !d.file));
  const newer = d.requestId && d.requestId !== card.latest.id ? card.ids.length - 1 - card.ids.indexOf(d.requestId) : 0;
  const manager = d.manager?.name ?? null;
  const off = p.busy || p.phone;
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
    e.preventDefault();
    p.onSend();
  };
  const yes = (action: ReviewAction, label: string, variant?: "outline") => (
    <Button type="button" size="sm" variant={variant} className={WIDE} disabled={off || !d.review || (action !== "reject" && !d.stored)} onClick={() => p.onDecide(action)}>{label}</Button>
  );
  return (
    <section role={needs ? "alertdialog" : "status"} aria-label={title} data-companion-row="never"
      className={cn("pointer-events-auto flex w-full min-w-0 flex-col gap-2 rounded-xl border bg-card p-3 text-sm text-card-foreground shadow-lg", "motion-safe:transition motion-safe:duration-200 motion-safe:starting:-translate-y-3 motion-safe:starting:opacity-0", needs && "border-2 border-tone-warning")}>
      <header className="flex items-start gap-2">
        {animalOf(d.animal) ? <ManagerAvatar animal={d.animal} call={d.name} size={36} />
          : <span aria-hidden className="flex size-9 shrink-0 items-center justify-center rounded-full border bg-muted font-semibold text-muted-foreground">{d.name.charAt(0).toUpperCase()}</span>}
        <div className="min-w-0 flex-1">
          <h2 className="font-semibold [overflow-wrap:anywhere]">{title}</h2>
          <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">
            {d.device && d.device !== d.name ? `${d.device} · ` : ""}{clock(card.latest.at)}{card.ids.length > 1 && !newer ? ` · ${card.ids.length} new messages` : ""}
          </p>
        </div>
        <Button type="button" size="icon" variant="ghost" className="-mt-1 -mr-1 size-11 shrink-0 sm:size-8" aria-label="Close" onClick={p.onClose}><X aria-hidden /></Button>
      </header>
      {expanded ? (
        <div tabIndex={0} aria-label={`${d.name}'s whole message`} className="focus-ring max-h-[30dvh] overflow-y-auto rounded-md bg-muted/50 px-2 py-1.5 whitespace-pre-wrap [overflow-wrap:anywhere]">
          {words.text || "No text, only a file."}
        </div>
      ) : !p.showText ? <p className="text-muted-foreground">Message text is hidden.</p>
        // A short text is never clamped, so it cannot be cut at any width.
        : words.text && <p className={cn("whitespace-pre-wrap [overflow-wrap:anywhere]", !short && "line-clamp-3")}>{words.text}</p>}
      {(expanded || p.showText) && words.hidden && <p className="text-xs text-tone-warning-fg">{HIDDEN_NOTE}</p>}
      {expanded && d.file && <p className="text-xs break-all text-muted-foreground">Attached: {fileLine(d.file)} (the manager only learns the file exists)</p>}
      {newer > 0 && <p className="text-xs font-medium">+{newer} newer {newer === 1 ? "message" : "messages"}</p>}
      {onlyRead && !p.done && <p className="text-xs font-medium">{d.manager?.name ?? CENTRAL_NAME} read it. It does not answer.</p>}
      {p.done ? <p role="status" className="text-muted-foreground">{p.done}</p> : (
        <>
          <div className="flex flex-wrap gap-2">
            {waits && d.stored && !seen && <Button type="button" size="sm" className={TAP} onClick={p.onReadAll}>Read it all</Button>}
            {waits && manager && !d.handled && yes("message", `Send to ${manager}`)}
            {waits && manager && seen && yes("forward", `Yes, let ${manager} do it`, "outline")}
            {waits && yes("reject", "No", "outline")}
            {d.hasThread && <Button type="button" size="sm" variant={waits ? "ghost" : "default"} className={TAP} aria-expanded={p.replying} onClick={p.onReply}>Reply</Button>}
            <Button type="button" size="sm" variant="ghost" className={TAP} onClick={p.onOpen}>Open</Button>
          </div>
          {waits && p.phone && <p className="text-xs text-muted-foreground">{PHONE_DECIDE_HINT}</p>}
          {p.replying && d.hasThread && (
            <div className="flex items-center gap-1">
              <input autoFocus value={p.draft} aria-label={`Reply to ${d.name}`} placeholder="Write a reply" onChange={(e) => p.onDraft(e.target.value)} onKeyDown={onKey}
                className="focus-ring h-11 min-w-0 flex-1 rounded-md border border-input bg-transparent px-3 text-base sm:h-9 sm:text-sm" />
              <Button type="button" size="icon" className="size-11 shrink-0 sm:size-9" aria-label="Send reply" disabled={p.busy || !p.draft.trim()} onClick={p.onSend}><SendHorizontal aria-hidden /></Button>
            </div>
          )}
        </>
      )}
      {p.error && <p role="alert" className="text-xs text-tone-danger-fg">{p.error}</p>}
      {p.offer && !p.done && (
        <p className="flex flex-wrap items-center gap-x-2 border-t pt-2 text-xs text-muted-foreground">
          {p.offer.note ?? OFFER_LINE}
          {p.offer.onAsk && <Button type="button" size="sm" variant="link" className="min-h-11 px-0 sm:min-h-6" onClick={p.offer.onAsk}>Turn on</Button>}
        </p>
      )}
      {p.left !== null && !p.done && (
        <div className="flex items-center gap-2 text-[11px] text-muted-foreground">
          <span aria-hidden className="h-1 flex-1 overflow-hidden rounded-full bg-muted">
            <span className="block h-full bg-primary transition-[width] duration-1000 ease-linear motion-reduce:transition-none" style={{ width: `${(p.left / CARD_SECONDS) * 100}%` }} />
          </span>
          {/* Not announced: a status that changes every second would be read every second. */}
          <span aria-hidden className="tabular-nums">Closes in {p.left} s</span>
        </div>
      )}
    </section>
  );
}

const draftKey = (thread: string) => `inbox:${thread}`;

export interface MessagePopupProps {
  card: PopupCard;
  showText: boolean;
  phone: boolean;
  /** Under "N more in Inbox": kept, but not on screen. */
  hidden: boolean;
  replying: boolean;
  offer?: MessagePopupViewProps["offer"];
  onReply: () => void;
  onClose: (card: PopupCard) => void;
}

/** One conversation's card: reads the rest of its story, counts down when nothing is asked, and acts in place. */
export function MessagePopup({ card, showText, phone, hidden, replying, offer, onReply, onClose }: MessagePopupProps) {
  const m = card.latest;
  const [loaded, setLoaded] = useState<{ id: string; details: CardDetails } | null>(null);
  const [draft, setDraft] = useState(() => loadDraft(draftKey(card.thread))?.text ?? "");
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [hover, setHover] = useState(false);
  const [focused, setFocused] = useState(false);
  const [left, setLeft] = useState(CARD_SECONDS);
  const [once] = useState(oneAtATime);
  const box = useRef<HTMLDivElement>(null);
  const before = useRef<HTMLElement | null>(null);
  const [opened, setOpened] = useState<string | null>(null);
  // Until this message is read, a request already on the card stays with its own words; else the frame says what it can.
  const details = !loaded ? frameDetails(m) : loaded.id === m.id || loaded.details.review ? loaded.details : { ...loaded.details, text: m.preview, stored: false };

  useEffect(() => {
    let live = true;
    void loadDetails(m).then((next) => { if (live) setLoaded({ id: m.id, details: next }); });
    return () => { live = false; };
  }, [m.id, m.kind]); // eslint-disable-line react-hooks/exhaustive-deps -- keyed on the message, not the frame object
  useEffect(() => { setDone(null); setError(null); setLeft(CARD_SECONDS); }, [card.seq]);

  const close = () => {
    // Closing from inside gives the focus back to where it was.
    if (box.current?.contains(document.activeElement)) before.current?.focus();
    onClose(card);
  };
  const counting = closesItself(m, details.review) && !done;
  const paused = hover || focused || replying || hidden || busy;
  useEffect(() => {
    if (!counting || paused) return;
    const t = setTimeout(() => (left > 1 ? setLeft(left - 1) : close()), 1_000);
    return () => clearTimeout(t);
  }, [counting, paused, left]); // eslint-disable-line react-hooks/exhaustive-deps -- one tick per second left
  useEffect(() => {
    if (!done) return;
    const t = setTimeout(close, DONE_MS);
    return () => clearTimeout(t);
  }, [done]); // eslint-disable-line react-hooks/exhaustive-deps -- close once after the result

  const write = (text: string) => { setDraft(text); saveDraft(draftKey(card.thread), text, []); };
  const run = (job: () => Promise<void>) => void once(async () => {
    setBusy(true);
    setError(null);
    try {
      await job();
    } finally {
      setBusy(false);
    }
  });
  /** The other tabs close theirs at once; this one says what happened first. */
  const finish = (line: string) => { addKeys(CLOSED_KEY, card.keys); setDone(line); };
  const send = () => run(async () => {
    if (!draft.trim()) return;
    try {
      await postToThread(card.thread, draft);
      write("");
      finish("Sent.");
    } catch (err) {
      setError(couldnt("send the message", whyFailed(err)));
    }
  });
  const onDecide = (action: ReviewAction) => run(async () => {
    if (!details.review) return;
    const manager = details.manager?.name ?? "That manager";
    let went = false;
    const act: Act = async (a, id, to) => {
      const res = await actOn(a, id, to);
      went = true;
      return res;
    };
    const note = await decide(act, { action, id: details.review.id, manager });
    if (!went) return setError(note);
    finish(note ?? (action === "message" ? sentLine(manager) : action === "reject" ? "You said No." : `You said Yes. ${manager} has it.`));
  });

  return (
    <div ref={box} className={cn("w-full", hidden && "hidden")} style={{ order: -card.seq }}
      onPointerEnter={() => setHover(true)} onPointerLeave={() => setHover(false)}
      onFocus={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) { before.current = e.relatedTarget as HTMLElement | null; setFocused(true); } }}
      onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setFocused(false); }}
      onKeyDown={(e) => {
        if (e.key !== "Escape") return;
        e.preventDefault(); // a dialog under the card must not close with it
        e.stopPropagation();
        close();
      }}>
      <MessagePopupView card={card} details={details} showText={showText} phone={phone} busy={busy} done={done} error={error} replying={replying} draft={draft}
        opened={opened !== null && opened === details.requestId} onReadAll={() => setOpened(details.requestId)} left={counting ? left : null} offer={offer} onDraft={write} onReply={onReply} onSend={send} onDecide={onDecide}
        onOpen={() => { location.hash = conversationHref(`${details.hasThread ? "t" : "w"}:${card.thread}`); onClose(card); }} onClose={close} />
    </div>
  );
}
