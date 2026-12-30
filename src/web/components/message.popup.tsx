import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { SendHorizontal, TriangleAlert, X } from "lucide-react";
import { hasFace, ManagerAvatar } from "@/components/manager.avatar.tsx";
import { CARD, CLOSE, QUIET_CLOSE, SAY as CLOSE_SAY } from "@/components/notice.bar.tsx";
import { RequestAnswer } from "@/components/inbox.request.tsx";
import { DeviceName } from "@/components/name.mark.tsx";
import { Button } from "@/components/ui/button.tsx";
import { loadDraft, saveDraft } from "@/lib/chat.draft.ts";
import { cn } from "@/lib/cn.ts";
import { couldnt } from "@/lib/error.copy.ts";
import { conversationHref } from "@/lib/inbox.conversations.ts";
import { TONE_CLASSES } from "@/lib/color.tokens.ts";
import { asksWork, decide, mustRead, oneAtATime, outcomeText, revealHidden, type Act } from "@/lib/inbox.thread.view.ts";
import { actOn, type ReviewAction } from "@/lib/messages.client.ts";
import { frameDetails, loadDetails, waitsForDecision, type CardDetails } from "@/lib/peer.details.ts";
import { CENTRAL_NAME } from "@/lib/central.ts";
import { addKeys, CLOSED_KEY, needsOwner, type PeerMessage, type PopupCard } from "@/lib/peer.notice.ts";
import { postToThread } from "@/lib/peers.client.ts";
import { Stamp } from "@/components/stamp.tsx";
import { OFFER_LINE } from "@/lib/peer.system.ts";
import { whyFailed } from "@/lib/workspace.files.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    hiddenNote: "Hidden characters found. Each one is shown as its code, like ⟨U+202E⟩.",
    asks: (name: string, ask: string) => `${name} asks: ${ask}`, asksWork: (name: string) => `${name} asks for work`,
    wroteTo: (name: string, to: string | null) => `${name} wrote to ${to ?? "you"}`,
    reply: "Reply", open: "Open", sendReply: "Send reply", writeReply: "Write a reply", replyTo: (name: string) => `Reply to ${name}`,
    textHidden: "Message text is hidden.", newMessages: (n: number) => `${n} new messages`,
    newer: (n: number) => `+${n} newer ${n === 1 ? "message" : "messages"}`,
    onlyRead: (who: string) => `${who} read it. It does not answer.`, closesIn: (s: number) => `Closes in ${s} s`,
    turnOn: "Turn on", sent: "Sent.", send: "send the message", thatManager: "That manager",
  },
  {
    hiddenNote: "Ada karakter tersembunyi. Masing-masing ditampilkan sebagai kodenya, misalnya ⟨U+202E⟩.",
    asks: (name, ask) => `${name} meminta: ${ask}`, asksWork: (name) => `${name} meminta sesuatu dikerjakan`,
    wroteTo: (name, to) => `${name} menulis kepada ${to ?? "Anda"}`,
    reply: "Balas", open: "Buka", sendReply: "Kirim balasan", writeReply: "Tulis balasan", replyTo: (name) => `Balas ${name}`,
    textHidden: "Isi pesan disembunyikan.", newMessages: (n) => `${n} pesan baru`,
    newer: (n) => `+${n} pesan lebih baru`,
    onlyRead: (who) => `${who} sudah membacanya. Pesan ini tidak dijawab.`, closesIn: (s) => `Tertutup dalam ${s} detik`,
    turnOn: "Nyalakan", sent: "Terkirim.", send: "mengirim pesan", thatManager: "Manager itu",
  },
);

/** How long a card stays that closes by itself (closesItself). */
export const CARD_SECONDS = 10;
/** How long a card says what happened before it closes. */
const DONE_MS = 3_000;

/** Whether the card counts down: only one that was answered, or needed no answer, with nothing left to decide. */
export const closesItself = (m: PeerMessage, review: CardDetails["review"]): boolean => !needsOwner(m) && !waitsForDecision(m, review);

/** `text`: false leaves out what is asked, for a screen where message text is hidden. */
export const cardTitle = (d: CardDetails, text = false): string =>
  asksWork(d.review) ? (text ? SAY().asks(d.name, revealHidden(d.review!.ask!).text) : SAY().asksWork(d.name)) : SAY().wroteTo(d.name, d.manager?.name ?? null);

export interface MessagePopupViewProps {
  card: PopupCard;
  details: CardDetails;
  /** False: the message text is left out (the owner's setting or privacy mode). */
  showText: boolean;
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
  const { kind } = card.latest;
  const asks = asksWork(d.review);
  const onlyRead = kind === "read" && !asks;
  // Until the message is read here, only the frame knows that something is asked.
  const needs = asks || kind === "unanswered" || (kind === "request" && !d.review);
  const expanded = p.opened && d.stored;
  const title = cardTitle(d, p.showText || expanded);
  const words = revealHidden(d.text);
  // The words are drawn raw here, so only their length and a file ask for "Read it all".
  const long = mustRead(d.text, null, "card");
  const newer = d.requestId && d.requestId !== card.latest.id ? card.ids.length - 1 - card.ids.indexOf(d.requestId) : 0;
  const more = (
    <>
      {d.hasThread && <Button type="button" size="xs" variant="outline" aria-expanded={p.replying} onClick={p.onReply}>{SAY().reply}</Button>}
      <Button type="button" size="xs" variant="outline" onClick={p.onOpen}>{SAY().open}</Button>
    </>
  );
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
    e.preventDefault();
    p.onSend();
  };
  return (
    <section role={needs ? "alertdialog" : "status"} aria-label={title} data-companion-row="never"
      className={cn("pointer-events-auto flex w-full min-w-0 flex-col gap-2 text-sm", CARD, "motion-safe:transition motion-safe:duration-200 motion-safe:starting:-translate-y-3 motion-safe:starting:opacity-0")}>
      <header className="flex items-start gap-3">
        {hasFace(d.animal) ? <ManagerAvatar animal={d.animal} call={d.name} size={24} />
          : <span aria-hidden className="flex size-6 shrink-0 items-center justify-center rounded-full bg-muted text-xs font-semibold text-muted-foreground">{d.name.charAt(0).toUpperCase()}</span>}
        <div className="min-w-0 flex-1">
          <h2 className="font-medium [overflow-wrap:anywhere]">{needs && <TriangleAlert aria-hidden className={cn("mr-1.5 inline size-4 align-text-bottom", TONE_CLASSES.warning.text)} />}{title}</h2>
          <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">
            {d.device && d.device !== d.name && <><DeviceName name={d.device} className="max-w-full align-bottom" /> · </>}<Stamp at={new Date(card.latest.at).toISOString()} />{card.ids.length > 1 && !newer ? ` · ${SAY().newMessages(card.ids.length)}` : ""}
          </p>
        </div>
        <button type="button" aria-label={CLOSE_SAY().dismiss} onClick={p.onClose} className={cn(CLOSE, QUIET_CLOSE)}><X aria-hidden className="size-4" /></button>
      </header>
      {expanded ? null : !p.showText ? <p className="text-muted-foreground">{SAY().textHidden}</p>
        // A short text is never clamped, so it cannot be cut at any width.
        : words.text && <p className={cn("whitespace-pre-wrap [overflow-wrap:anywhere]", long && "line-clamp-3")}>{words.text}</p>}
      {!expanded && p.showText && words.hidden && <p className="text-xs text-tone-warning-fg">{SAY().hiddenNote}</p>}
      {newer > 0 && <p className="text-xs font-medium">{SAY().newer(newer)}</p>}
      {onlyRead && !p.done && <p className="text-xs font-medium">{SAY().onlyRead(d.manager?.name ?? CENTRAL_NAME)}</p>}
      {p.done ? <p role="status" className="text-muted-foreground">{p.done}</p> : (
        <>
          {asks ? (
            <RequestAnswer card from={d.name} text={d.stored ? d.text : null} file={p.showText || expanded ? d.file : null} able={d.manager !== null} opened={expanded}
              unread={!expanded && (!p.showText || long || !!d.file)} busy={p.busy} onRead={p.onReadAll} onDecide={p.onDecide}>{more}</RequestAnswer>
          ) : <div className="flex flex-wrap gap-2">{more}</div>}
          {p.replying && d.hasThread && (
            <div className="flex items-center gap-1">
              <input autoFocus value={p.draft} aria-label={SAY().replyTo(d.name)} placeholder={SAY().writeReply} onChange={(e) => p.onDraft(e.target.value)} onKeyDown={onKey}
                className="focus-ring h-11 min-w-0 flex-1 rounded-md border border-input bg-transparent px-3 text-base sm:h-9 sm:text-sm" />
              <Button type="button" size="icon" variant="outline" className="size-11 shrink-0 sm:size-9" aria-label={SAY().sendReply} disabled={p.busy || !p.draft.trim()} onClick={p.onSend}><SendHorizontal aria-hidden /></Button>
            </div>
          )}
        </>
      )}
      {p.error && <p role="alert" className="text-xs text-tone-danger-fg">{p.error}</p>}
      {p.offer && !p.done && (
        <p className="flex flex-wrap items-center gap-x-2 pt-2 text-xs text-muted-foreground">
          {p.offer.note ?? OFFER_LINE()}
          {p.offer.onAsk && <Button type="button" size="xs" variant="outline" onClick={p.offer.onAsk}>{SAY().turnOn}</Button>}
        </p>
      )}
      {p.left !== null && !p.done && (
        <div className="flex items-center gap-2 text-[11px] text-muted-foreground">
          <span aria-hidden className="h-1 flex-1 overflow-hidden rounded-full bg-muted">
            <span className="block h-full bg-primary transition-[width] duration-1000 ease-linear motion-reduce:transition-none" style={{ width: `${(p.left / CARD_SECONDS) * 100}%` }} />
          </span>
          {/* Not announced: a status that changes every second would be read every second. */}
          <span aria-hidden className="tabular-nums">{SAY().closesIn(p.left)}</span>
        </div>
      )}
    </section>
  );
}

const draftKey = (thread: string) => `inbox:${thread}`;

export interface MessagePopupProps {
  card: PopupCard;
  showText: boolean;
  /** Under "N more in Inbox": kept, but not on screen. */
  hidden: boolean;
  replying: boolean;
  offer?: MessagePopupViewProps["offer"];
  onReply: () => void;
  onClose: (card: PopupCard) => void;
}

/** One conversation's card: reads the rest of its story, counts down when nothing is asked, and acts in place. */
export function MessagePopup({ card, showText, hidden, replying, offer, onReply, onClose }: MessagePopupProps) {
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
      finish(SAY().sent);
    } catch (err) {
      setError(couldnt(SAY().send, whyFailed(err)));
    }
  });
  const onDecide = (action: ReviewAction) => run(async () => {
    if (!details.review) return;
    const manager = details.manager?.name ?? SAY().thatManager;
    let went = false;
    const act: Act = async (a, id, to) => {
      const res = await actOn(a, id, to);
      went = true;
      return res;
    };
    const note = await decide(act, { action, id: details.review.id, manager });
    if (!went) return setError(note);
    finish(note ?? outcomeText({ state: action === "reject" ? "rejected" : "forwarded" }, manager)!);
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
      <MessagePopupView card={card} details={details} showText={showText} busy={busy} done={done} error={error} replying={replying} draft={draft}
        opened={opened !== null && opened === details.requestId} onReadAll={() => setOpened(details.requestId)} left={counting ? left : null} offer={offer} onDraft={write} onReply={onReply} onSend={send} onDecide={onDecide}
        onOpen={() => { location.hash = conversationHref(`${details.hasThread ? "t" : "w"}:${card.thread}`); onClose(card); }} onClose={close} />
    </div>
  );
}
