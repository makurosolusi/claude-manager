import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from "react";
import { BellRing, Check, CircleAlert, Undo2, Users, type LucideIcon } from "lucide-react";
import { SENTENCE } from "@/components/requests.row.tsx";
import { LineMark } from "@/components/settings.mark.tsx";
import { ShowMore, useShowMore } from "@/components/show.more.tsx";
import { InboxRow } from "@/components/tasks.inbox.tsx";
import { SendBackForm } from "@/components/tasks.sendback.tsx";
import { Toast } from "@/components/toaster.tsx";
import { Button, buttonVariants } from "@/components/ui/button.tsx";
import { workspaceHref } from "@/components/workspace.rail.tsx";
import { cn } from "@/lib/cn.ts";
import { reviewKey } from "@/lib/tasks.board.keys.ts";
import { cardTitle } from "@/lib/tasks.docs.ts";
import { ApiWriteError } from "@/lib/api.write.ts";
import { addComment, assignTask, fetchTask, sendBack, setStatus, whyFailed } from "@/lib/tasks.client.ts";
import type { Attention } from "@/lib/tasks.signals.ts";
import { taskVerdict, type VerdictButton } from "@/lib/tasks.verdict.ts";
import { REQUEST_WORDS } from "@/lib/requests.words.ts";
import { callNameOf } from "@/lib/manager.callname.ts";
import type { ManagerRow } from "../../server/managers.types.ts";
import { taskRef, type Task, type TaskListItem } from "../../tasks/tasks.types.ts";
import { fmtInt } from "@/lib/format.ts";
import { NUDGE_TEXT } from "@/lib/tasks.nudge.ts";
import { words } from "../../lang/lang.ts";

/** How long the Undo of a change stays offered. */
export const UNDO_MS = 10_000;

const SAY = words(
  {
    failed: (what: string, ref: string, why: string) => `Could not ${what} ${ref}: ${why}`, verb: { accept: "close", nudge: "nudge the manager of", back: "reopen", undo: "undo", give: "give" },
    nudged: "Manager nudged", nudge: "Nudge manager", open: "Open", undo: "Undo", accepted: (title: string) => `Accepted "${title}".`,
    team: "For the team", seeAll: (n: number) => `See all ${n}`,
    given: (who: string) => `Given to ${who}.`, again: (who: string) => `Given to ${who} again.`, later: (who: string) => `${who} reads it when it goes on.`, already: (who: string) => `Someone already gave this to ${who}.`, another: "another manager",
  },
  {
    failed: (what, ref, why) => `Tidak bisa ${what} ${ref}: ${why}`, verb: { accept: "menutup", nudge: "mengingatkan manager untuk", back: "membuka lagi", undo: "membatalkan", give: "menyerahkan" },
    nudged: "Manager sudah diingatkan", nudge: "Ingatkan manager", open: "Buka", undo: "Batalkan", accepted: (title) => `"${title}" diterima.`,
    team: "Untuk tim", seeAll: (n) => `Lihat semua (${fmtInt(n)})`,
    given: (who) => `Diserahkan ke ${who}.`, again: (who) => `Diserahkan lagi ke ${who}.`, later: (who) => `${who} membacanya saat lanjut lagi.`, already: (who) => `Sudah diserahkan ke ${who}.`, another: "manajer lain",
  },
);

const CONFLICT = 409;
/** Longest task title a toast quotes. */
const TOAST_TITLE_MAX = 40;
const toastTitle = (title: string) => (title.length > TOAST_TITLE_MAX ? `${title.slice(0, TOAST_TITLE_MAX - 1).trimEnd()}…` : title);

/** What a change did, said in a toast; `undo` takes it back. */
export interface TaskNotice { ref: string; tone: "success" | "danger"; text: string; undo?: () => Promise<unknown> }

/** The toast of the last change. `onChanged` runs after an Undo; a failed Undo shows its own error toast. */
export function useTaskNotice(onChanged: () => void) {
  const [notice, setNotice] = useState<TaskNotice | null>(null);
  const [undoError, setUndoError] = useState<string | null>(null);
  const close = useCallback(() => setNotice(null), []);
  const closeError = useCallback(() => setUndoError(null), []);
  const show = useCallback((n: TaskNotice) => { setUndoError(null); setNotice(n); }, []);
  const undo = async (n: TaskNotice) => {
    try { await n.undo!(); onChanged(); } catch (e) { setUndoError(SAY().failed(SAY().verb.undo, n.ref, whyFailed(e))); }
  };
  const toasts = <>
    {notice && (
      <Toast tone={notice.tone} onClose={close} autoDismissMs={UNDO_MS} action={notice.undo ? { label: SAY().undo, onClick: () => void undo(notice) } : undefined}>
        {notice.text}
      </Toast>
    )}
    {undoError && <Toast tone="danger" onClose={closeError}>{undoError}</Toast>}
  </>;
  return { show, toasts };
}

/**
 * Gives the task to manager `to` (`from` is the one the page showed; the same one again is told again) and says what happened.
 * Someone else giving it first is an answer, not a failure: it names who has it.
 */
export async function giveTask(t: Pick<Task, "id">, to: string, from: string | null, managers: readonly ManagerRow[]): Promise<TaskNotice> {
  const ref = taskRef(t.id);
  const nameOf = (id: string) => { const m = managers.find((x) => x.id === id); return m ? callNameOf(m) : SAY().another; };
  try {
    const { was } = await assignTask(t.id, to, from);
    // The host delivers after its reply, so only the assignment is certain; a budget pause leaves just a note.
    const given = (to === from ? SAY().again : SAY().given)(nameOf(to));
    const exit = managers.find((x) => x.id === to)?.exit;
    const paused = exit?.reason === "budget" && !exit.lifted;
    return { ref, tone: "success", text: paused ? `${given} ${SAY().later(nameOf(to))}` : given, undo: to === from ? undefined : () => assignTask(t.id, null, to, was?.status) };
  } catch (e) {
    if (!(e instanceof ApiWriteError) || e.status !== CONFLICT) throw e;
    const has = (await fetchTask(t.id)).task.managerId;
    if (!has || has === from) throw e;
    return { ref, tone: "danger", text: SAY().already(nameOf(has)) };
  }
}

const REASON_TONE: Readonly<Record<Attention["kind"], string>> = {
  inbox: "text-tone-info-fg", review: "text-tone-warning-fg", stuck: "text-tone-danger-fg", over: "text-tone-warning-fg", unassigned: "text-tone-neutral-fg",
};

/** The picture of each state line, the one a request in that state carries (requests.row.tsx); looked up at draw time. */
const reasonIcon = (a: Exclude<Attention, { kind: "inbox" }>): LucideIcon =>
  a.kind === "review" ? SENTENCE[a.quiet ? "reviewing" : "checking"][1]
    : a.kind === "stuck" ? SENTENCE.still[1]
      : a.kind === "over" ? SENTENCE.stuck[1] : CircleAlert;

interface CardProps {
  a: Exclude<Attention, { kind: "inbox" }>; href: string; readOnly: boolean; stale: boolean; onChanged: () => void; onAccepted: (t: TaskListItem) => void;
  managers: readonly ManagerRow[] | undefined; onNotice: (n: TaskNotice) => void; now: number;
}

/** One task that needs the owner: its reason, its title, and the main action (Accept / Send back, Nudge manager, or Give to a manager and Open). */
function TaskAttention({ a, href, readOnly, stale, onChanged, onAccepted, managers, onNotice, now }: CardProps) {
  const t = a.task;
  const say = SAY();
  const [sending, setBusy] = useState(false);
  const busy = sending || stale;
  const [error, setError] = useState<string | null>(null);
  const [back, setBack] = useState<string | null>(null);
  // Esc closes the Send back box but keeps its note here, so reopening it brings the note back; Cancel and a send clear it.
  const [kept, setKept] = useState("");
  const backButton = useRef<HTMLButtonElement>(null);
  const refocus = useRef(false);
  useEffect(() => { if (back === null && refocus.current) { refocus.current = false; backButton.current?.focus(); } }, [back]);
  const [nudged, setNudged] = useState(false);
  // The same button, in the same words, as the drawer's.
  const give: VerdictButton | undefined = a.kind === "unassigned" ? taskVerdict({ task: t, history: [], runs: [] }, managers, now).buttons[0] : undefined;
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
        <span className={cn("mr-2 text-xs font-medium", a.quiet ? "text-tone-info-fg" : REASON_TONE[a.kind])}><LineMark icon={reasonIcon(a)} />{a.reason}</span>
        <a href={href} className="hover:underline focus-ring max-sm:inline-block max-sm:py-3"><span className="font-mono text-xs text-muted-foreground">{taskRef(t.id)}</span> {cardTitle(t)}</a>
      </p>
      {!readOnly && back === null && (
        <div className="flex shrink-0 flex-wrap gap-2">
          {a.kind === "review" && <>
            <Button size="xs" variant={a.quiet ? "outline" : "default"} disabled={busy} onClick={() => void act(say.verb.accept,() => setStatus(t.id, "done", "review"), () => onAccepted(t))}><Check aria-hidden />{REQUEST_WORDS().act.accept}</Button>
            <Button ref={backButton} size="xs" variant="outline" disabled={busy} onClick={() => setBack(kept)}><Undo2 aria-hidden />{REQUEST_WORDS().act.reopen}</Button>
          </>}
          {(a.kind === "stuck" || a.kind === "over") && t.managerId && (
            <Button size="xs" variant="outline" disabled={busy || nudged} onClick={() => void act(say.verb.nudge,() => addComment(t.id, NUDGE_TEXT), () => setNudged(true))}>
              <BellRing aria-hidden />{nudged ? say.nudged : say.nudge}
            </Button>
          )}
          {give?.act === "give" && (
            <Button size="xs" disabled={busy} onClick={() => void act(say.verb.give, async () => onNotice(await giveTask(t, give.managerId!, t.managerId, managers!)))}>{give.label}</Button>
          )}
          {give?.act === "start" && <a href={workspaceHref(t.cwd)} className={buttonVariants({ size: "xs" })}>{give.label}</a>}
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
  /** The rows are from before a reload: their buttons wait for the read. */
  stale?: boolean;
  href: (id: number) => string;
  /** Open tasks for the inbox's "Merge into…" picker. */
  open: { id: number; title: string }[];
  /** Cards shown; the rest sit behind "See all", which links to the Needs you tab. Absent: the panel cap, then "Show more". */
  limit?: number;
  allHref?: string;
  onChanged: () => void;
  /** Every chat of every project; absent while not read, and no row then offers to give a task away. */
  managers?: readonly ManagerRow[];
}

/**
 * The "For the team" strip: work that stands still, most urgent first, each with one reason and one main action. It is never part of
 * the count of what waits on the owner (`useNeeds()`), and with nothing in it, it takes no room (but for an Undo toast).
 */
export function AttentionStrip({ signals, now, readOnly, stale = false, href, open, limit, allHref, onChanged, managers }: Props) {
  // The change just made, offered for Undo in a toast.
  const { show, toasts } = useTaskNotice(onChanged);
  const say = SAY();
  const cap = useShowMore(signals);
  const shown = limit == null ? cap.visible : signals.slice(0, limit);
  const accepted = (t: TaskListItem) => show({ ref: taskRef(t.id), tone: "success", text: say.accepted(toastTitle(cardTitle(t))), undo: () => setStatus(t.id, "review", "done", true) });
  if (signals.length === 0) return toasts;
  return (
    <section aria-label={say.team} className="@container flex flex-col gap-2">
      <h2 className="flex items-center gap-2 text-sm font-semibold"><Users aria-hidden className="size-4 shrink-0 text-muted-foreground" />{say.team}<span className="text-muted-foreground tabular-nums">{signals.length}</span>
        {allHref && signals.length > shown.length && <a href={allHref} className="ml-auto text-xs font-normal text-primary hover:underline focus-ring max-sm:leading-[2.75rem]">{say.seeAll(signals.length)}</a>}
      </h2>
      {toasts}
      <ul className="flex min-w-0 flex-col gap-2 rounded-md bg-card p-3">
        {shown.map((a) => a.kind === "inbox"
          ? <InboxRow key={a.key} item={a.item} now={now} readOnly={readOnly} stale={stale} open={open} onFiled={onChanged} suggest={a.suggest} reason={a.reason} />
          : <TaskAttention key={a.key} a={a} href={href(a.task.id)} readOnly={readOnly} stale={stale} onChanged={onChanged} onAccepted={accepted} managers={managers} onNotice={show} now={now} />)}
      </ul>
      {limit == null && <ShowMore left={cap.left} onMore={cap.more} />}
    </section>
  );
}
