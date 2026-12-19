import { useCallback, useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { BellRing } from "lucide-react";
import { ShowMore, useShowMore } from "@/components/show.more.tsx";
import { InboxRow } from "@/components/tasks.inbox.tsx";
import { Toast } from "@/components/toaster.tsx";
import { Button, buttonVariants } from "@/components/ui/button.tsx";
import { cn } from "@/lib/cn.ts";
import { reviewKey } from "@/lib/tasks.board.keys.ts";
import { cardTitle } from "@/lib/tasks.docs.ts";
import { addComment, setStatus, whyFailed } from "@/lib/tasks.client.ts";
import type { Attention } from "@/lib/tasks.signals.ts";
import { TASK_COMMENT_MAX, taskRef, type TaskListItem } from "../../tasks/tasks.types.ts";

/** How long the Undo of an Accept stays offered. */
export const UNDO_MS = 10_000;
/** The note a Nudge sends the manager. */
export const NUDGE_TEXT = "Owner nudge: nobody seems to be working on this task. Please pick it up or say what blocks it.";

const REASON_TONE: Readonly<Record<Attention["kind"], string>> = {
  inbox: "text-tone-info-fg", review: "text-tone-warning-fg", stuck: "text-tone-danger-fg", over: "text-tone-warning-fg", unassigned: "text-tone-neutral-fg",
};

/**
 * Esc in the Send back box: closes only the box (the Tasks panel listens on the document and would close too, so the event is
 * stopped and marked handled) and keeps the note for the next open. Null for any other key.
 */
export function escSendBack(e: { key: string; preventDefault(): void; stopPropagation(): void }, back: string | null): { back: null; kept: string } | null {
  if (e.key !== "Escape") return null;
  e.preventDefault();
  e.stopPropagation();
  return { back: null, kept: back ?? "" };
}

interface CardProps { a: Exclude<Attention, { kind: "inbox" }>; href: string; readOnly: boolean; onChanged: () => void; onAccepted: (t: TaskListItem) => void }

/** One task that needs the owner: its reason, its title, and the main action (Accept / Send back, Nudge manager, or Open). */
function TaskAttention({ a, href, readOnly, onChanged, onAccepted }: CardProps) {
  const t = a.task;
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
    try { await run(); then?.(); onChanged(); } catch (e) { setError(`Could not ${what} ${taskRef(t.id)}: ${whyFailed(e)}`); } finally { setBusy(false); }
  };
  const sendBack = (e: FormEvent) => {
    e.preventDefault();
    const text = back?.trim();
    if (text) void act("send back", async () => { await setStatus(t.id, "in_progress", "review"); await addComment(t.id, text); }, () => { setBack(null); setKept(""); });
  };
  const onBoxKey = (e: KeyboardEvent<HTMLFormElement>) => {
    const next = escSendBack(e, back);
    if (!next) return;
    setKept(next.kept);
    refocus.current = true;
    setBack(next.back);
  };
  // `a` accepts and `b` opens Send back on the focused review item; ignored while typing (the Send back note) and while busy.
  const onKey = (e: KeyboardEvent<HTMLLIElement>) => {
    if (a.kind !== "review" || readOnly || busy || back !== null) return;
    const el = e.target as HTMLElement;
    const what = reviewKey(e.key, { tag: el.tagName, editable: el.isContentEditable, mod: e.ctrlKey || e.metaKey || e.altKey });
    if (!what) return;
    e.preventDefault();
    if (what === "accept") void act("accept", () => setStatus(t.id, "done", "review"), () => onAccepted(t));
    else setBack(kept);
  };
  return (
    <li tabIndex={a.kind === "review" && !readOnly ? 0 : undefined} aria-keyshortcuts={a.kind === "review" && !readOnly ? "a b" : undefined} onKeyDown={onKey}
      className="flex min-w-0 flex-col gap-2 rounded-md border bg-background p-2.5 text-sm focus-ring">
      <p className={cn("text-xs font-medium", REASON_TONE[a.kind])}>{a.reason}</p>
      <a href={href} className="[overflow-wrap:anywhere] hover:underline focus-ring max-sm:py-3"><span className="font-mono text-xs text-muted-foreground">{taskRef(t.id)}</span> {cardTitle(t)}</a>
      {!readOnly && back === null && (
        <div className="flex flex-wrap gap-2">
          {a.kind === "review" && <>
            <Button size="sm" disabled={busy} onClick={() => void act("accept", () => setStatus(t.id, "done", "review"), () => onAccepted(t))}>Accept</Button>
            <Button ref={backButton} size="sm" variant="outline" disabled={busy} onClick={() => setBack(kept)}>Send back</Button>
          </>}
          {(a.kind === "stuck" || a.kind === "over") && t.managerId && (
            <Button size="sm" variant="outline" disabled={busy || nudged} onClick={() => void act("nudge the manager of", () => addComment(t.id, NUDGE_TEXT), () => setNudged(true))}>
              <BellRing aria-hidden />{nudged ? "Manager nudged" : "Nudge manager"}
            </Button>
          )}
          {a.kind === "unassigned" && <a href={href} className={buttonVariants({ size: "sm", variant: "outline" })}>Open</a>}
        </div>
      )}
      {back !== null && (
        <form onSubmit={sendBack} onKeyDown={onBoxKey} className="flex flex-col gap-2">
          <textarea aria-label="What should change" autoFocus value={back} maxLength={TASK_COMMENT_MAX} rows={2} onChange={(e) => setBack(e.target.value)} placeholder="What should change?"
            aria-keyshortcuts="Escape" className="rounded-md border bg-background p-2 outline-hidden focus-visible:ring-[3px] focus-visible:ring-ring/40" />
          <div className="flex flex-wrap gap-2">
            <Button type="submit" size="sm" disabled={busy || !back.trim()}>Send back</Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => { setBack(null); setKept(""); }}>Cancel</Button>
          </div>
        </form>
      )}
      {error && <p role="alert" className="text-xs text-tone-danger-fg">{error}</p>}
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
  /** Tasks in progress, for the empty state. */
  inProgress: number;
  /** Cards shown; the rest sit behind "See all", which links to the Needs you tab. Absent: the panel cap, then "Show more". */
  limit?: number;
  allHref?: string;
  /** Show nothing (but an Undo toast) when nothing needs the owner, so the list moves up. */
  hideEmpty?: boolean;
  onChanged: () => void;
}

/** The "Needs you" strip: what needs the owner, most urgent first, each with one reason and one main action. */
export function AttentionStrip({ signals, now, readOnly, href, open, inProgress, limit, allHref, hideEmpty, onChanged }: Props) {
  // The Accept just made, offered for Undo in a toast; an Undo that failed shows its own error toast.
  const [accepted, setAccepted] = useState<TaskListItem | null>(null);
  const [undoError, setUndoError] = useState<string | null>(null);
  const closeAccepted = useCallback(() => setAccepted(null), []);
  const closeError = useCallback(() => setUndoError(null), []);
  const undoAccept = async (t: TaskListItem) => {
    try { await setStatus(t.id, "review", "done"); onChanged(); } catch (e) { setUndoError(`Could not undo ${taskRef(t.id)}: ${whyFailed(e)}`); }
  };
  const cap = useShowMore(signals);
  const shown = limit == null ? cap.visible : signals.slice(0, limit);
  const toasts = <>
    {accepted && (
      <Toast tone="success" onClose={closeAccepted} autoDismissMs={UNDO_MS} action={{ label: "Undo", onClick: () => void undoAccept(accepted) }}>
        Accepted {taskRef(accepted.id)}.
      </Toast>
    )}
    {undoError && <Toast tone="danger" onClose={closeError}>{undoError}</Toast>}
  </>;
  if (hideEmpty && signals.length === 0) return toasts;
  return (
    <section aria-label="Needs you" className="@container flex flex-col gap-2">
      <h2 className="flex items-center gap-2 text-sm font-semibold">Needs you <span className="text-muted-foreground tabular-nums">{signals.length}</span>
        {allHref && signals.length > shown.length && <a href={allHref} className="ml-auto text-xs font-normal text-primary hover:underline focus-ring max-sm:leading-[2.75rem]">See all {signals.length}</a>}
      </h2>
      {toasts}
      {signals.length === 0
        ? <p className="text-xs text-muted-foreground">Nothing needs you{inProgress > 0 ? ` · ${inProgress} in progress` : ""}</p>
        : <ul className="grid gap-2 grid-cols-1 @xl:grid-cols-2 @4xl:grid-cols-3">
            {shown.map((a) => a.kind === "inbox"
              ? <InboxRow key={a.key} item={a.item} now={now} readOnly={readOnly} open={open} onFiled={onChanged} suggest={a.suggest} reason={a.reason} />
              : <TaskAttention key={a.key} a={a} href={href(a.task.id)} readOnly={readOnly} onChanged={onChanged} onAccepted={(t) => { setUndoError(null); setAccepted(t); }} />)}
          </ul>}
      {limit == null && <ShowMore left={cap.left} onMore={cap.more} />}
    </section>
  );
}
