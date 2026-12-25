import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from "react";
import { BellRing } from "lucide-react";
import { ShowMore, useShowMore } from "@/components/show.more.tsx";
import { InboxRow } from "@/components/tasks.inbox.tsx";
import { SendBackForm } from "@/components/tasks.sendback.tsx";
import { Toast } from "@/components/toaster.tsx";
import { Button, buttonVariants } from "@/components/ui/button.tsx";
import { cn } from "@/lib/cn.ts";
import { reviewKey } from "@/lib/tasks.board.keys.ts";
import { cardTitle } from "@/lib/tasks.docs.ts";
import { addComment, sendBack, setStatus, whyFailed } from "@/lib/tasks.client.ts";
import type { Attention } from "@/lib/tasks.signals.ts";
import { taskRef, type TaskListItem } from "../../tasks/tasks.types.ts";
import { fmtInt } from "@/lib/format.ts";
import { NUDGE_TEXT } from "@/lib/tasks.nudge.ts";
import { words } from "../../lang/lang.ts";

/** How long the Undo of an Accept stays offered. */
export const UNDO_MS = 10_000;

const SAY = words(
  {
    failed: (what: string, ref: string, why: string) => `Could not ${what} ${ref}: ${why}`, verb: { accept: "accept", nudge: "nudge the manager of", back: "send back", undo: "undo" },
    accept: "Accept", back: "Send back", nudged: "Manager nudged", nudge: "Nudge manager", open: "Open", undo: "Undo", accepted: (ref: string) => `Accepted ${ref}.`,
    team: "For the team", seeAll: (n: number) => `See all ${n}`,
  },
  {
    failed: (what, ref, why) => `Tidak bisa ${what} ${ref}: ${why}`, verb: { accept: "menerima", nudge: "mengingatkan manager untuk", back: "mengirim balik", undo: "membatalkan" },
    accept: "Terima", back: "Kirim balik", nudged: "Manager sudah diingatkan", nudge: "Ingatkan manager", open: "Buka", undo: "Batalkan", accepted: (ref) => `${ref} diterima.`,
    team: "Untuk tim", seeAll: (n) => `Lihat semua (${fmtInt(n)})`,
  },
);

const REASON_TONE: Readonly<Record<Attention["kind"], string>> = {
  inbox: "text-tone-info-fg", review: "text-tone-warning-fg", stuck: "text-tone-danger-fg", over: "text-tone-warning-fg", unassigned: "text-tone-neutral-fg",
};

interface CardProps { a: Exclude<Attention, { kind: "inbox" }>; href: string; readOnly: boolean; onChanged: () => void; onAccepted: (t: TaskListItem) => void }

/** One task that needs the owner: its reason, its title, and the main action (Accept / Send back, Nudge manager, or Open). */
function TaskAttention({ a, href, readOnly, onChanged, onAccepted }: CardProps) {
  const t = a.task;
  const say = SAY();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [back, setBack] = useState<string | null>(null);
  // Esc closes the Send back box but keeps its note here, so reopening it brings the note back; Cancel and a send clear it.
  const [kept, setKept] = useState("");
  const backButton = useRef<HTMLButtonElement>(null);
  const refocus = useRef(false);
  useEffect(() => { if (back === null && refocus.current) { refocus.current = false; backButton.current?.focus(); } }, [back]);
  const [nudged, setNudged] = useState(false);
  const act = async (what: string, run: () => Promise<unknown>, then?: () => void) => {
    setBusy(true);
    setError(null);
    try { await run(); then?.(); onChanged(); } catch (e) { setError(say.failed(what, taskRef(t.id), whyFailed(e))); } finally { setBusy(false); }
  };
  // `a` accepts and `b` opens Send back on the focused review item; ignored while typing (the Send back note) and while busy.
  const onKey = (e: KeyboardEvent<HTMLLIElement>) => {
    if (a.kind !== "review" || readOnly || busy || back !== null) return;
    const el = e.target as HTMLElement;
    const what = reviewKey(e.key, { tag: el.tagName, editable: el.isContentEditable, mod: e.ctrlKey || e.metaKey || e.altKey });
    if (!what) return;
    e.preventDefault();
    if (what === "accept") void act(say.verb.accept,() => setStatus(t.id, "done", "review"), () => onAccepted(t));
    else setBack(kept);
  };
  return (
    <li tabIndex={a.kind === "review" && !readOnly ? 0 : undefined} aria-keyshortcuts={a.kind === "review" && !readOnly ? "a b" : undefined} onKeyDown={onKey}
      className="flex min-w-0 flex-col gap-1.5 py-2 text-sm focus-ring first:pt-0 last:pb-0 @2xl:flex-row @2xl:flex-wrap @2xl:items-center @2xl:gap-x-3">
      <p className="min-w-0 [overflow-wrap:anywhere] @2xl:flex-1">
        <span className={cn("mr-2 text-xs font-medium", REASON_TONE[a.kind])}>{a.reason}</span>
        <a href={href} className="hover:underline focus-ring max-sm:inline-block max-sm:py-3"><span className="font-mono text-xs text-muted-foreground">{taskRef(t.id)}</span> {cardTitle(t)}</a>
      </p>
      {!readOnly && back === null && (
        <div className="flex shrink-0 flex-wrap gap-2">
          {a.kind === "review" && <>
            <Button size="xs" disabled={busy} onClick={() => void act(say.verb.accept, () => setStatus(t.id, "done", "review"), () => onAccepted(t))}>{say.accept}</Button>
            <Button ref={backButton} size="xs" variant="outline" disabled={busy} onClick={() => setBack(kept)}>{say.back}</Button>
          </>}
          {(a.kind === "stuck" || a.kind === "over") && t.managerId && (
            <Button size="xs" variant="outline" disabled={busy || nudged} onClick={() => void act(say.verb.nudge,() => addComment(t.id, NUDGE_TEXT), () => setNudged(true))}>
              <BellRing aria-hidden />{nudged ? say.nudged : say.nudge}
            </Button>
          )}
          {a.kind === "unassigned" && <a href={href} className={buttonVariants({ size: "xs", variant: "outline" })}>{say.open}</a>}
        </div>
      )}
      {back !== null && (
        <div className="min-w-0 @2xl:basis-full">
          <SendBackForm note={back} onNote={setBack} busy={busy} onCancel={() => { setBack(null); setKept(""); }}
            onSend={(note) => void act(say.verb.back,() => sendBack(t.id, note), () => { setBack(null); setKept(""); })}
            onEsc={(note) => { setKept(note); refocus.current = true; setBack(null); }} />
        </div>
      )}
      {error && <p role="alert" className="text-xs text-tone-danger-fg @2xl:basis-full">{error}</p>}
    </li>
  );
}

interface Props {
  signals: Attention[];
  now: number;
  readOnly: boolean;
  href: (id: number) => string;
  /** Open tasks for the inbox's "Merge into…" picker. */
  open: { id: number; title: string }[];
  /** Cards shown; the rest sit behind "See all", which links to the Needs you tab. Absent: the panel cap, then "Show more". */
  limit?: number;
  allHref?: string;
  onChanged: () => void;
}

/**
 * The "For the team" strip: work that stands still, most urgent first, each with one reason and one main action. It is never part of
 * the count of what waits on the owner (`useNeeds()`), and with nothing in it, it takes no room (but for an Undo toast).
 */
export function AttentionStrip({ signals, now, readOnly, href, open, limit, allHref, onChanged }: Props) {
  // The Accept just made, offered for Undo in a toast; an Undo that failed shows its own error toast.
  const [accepted, setAccepted] = useState<TaskListItem | null>(null);
  const say = SAY();
  const [undoError, setUndoError] = useState<string | null>(null);
  const closeAccepted = useCallback(() => setAccepted(null), []);
  const closeError = useCallback(() => setUndoError(null), []);
  const undoAccept = async (t: TaskListItem) => {
    try { await setStatus(t.id, "review", "done", true); onChanged(); } catch (e) { setUndoError(say.failed(say.verb.undo, taskRef(t.id), whyFailed(e))); }
  };
  const cap = useShowMore(signals);
  const shown = limit == null ? cap.visible : signals.slice(0, limit);
  const toasts = <>
    {accepted && (
      <Toast tone="success" onClose={closeAccepted} autoDismissMs={UNDO_MS} action={{ label: say.undo, onClick: () => void undoAccept(accepted) }}>
        {say.accepted(taskRef(accepted.id))}
      </Toast>
    )}
    {undoError && <Toast tone="danger" onClose={closeError}>{undoError}</Toast>}
  </>;
  if (signals.length === 0) return toasts;
  return (
    <section aria-label={say.team} className="@container flex flex-col gap-2">
      <h2 className="flex items-center gap-2 text-sm font-semibold">{say.team} <span className="text-muted-foreground tabular-nums">{signals.length}</span>
        {allHref && signals.length > shown.length && <a href={allHref} className="ml-auto text-xs font-normal text-primary hover:underline focus-ring max-sm:leading-[2.75rem]">{say.seeAll(signals.length)}</a>}
      </h2>
      {toasts}
      <ul className="flex min-w-0 flex-col divide-y rounded-md border bg-card p-3">
        {shown.map((a) => a.kind === "inbox"
          ? <InboxRow key={a.key} item={a.item} now={now} readOnly={readOnly} open={open} onFiled={onChanged} suggest={a.suggest} reason={a.reason} />
          : <TaskAttention key={a.key} a={a} href={href(a.task.id)} readOnly={readOnly} onChanged={onChanged} onAccepted={(t) => { setUndoError(null); setAccepted(t); }} />)}
      </ul>
      {limit == null && <ShowMore left={cap.left} onMore={cap.more} />}
    </section>
  );
}
