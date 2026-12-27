import { useEffect, useRef, useState, type MouseEvent } from "react";
import { flushSync } from "react-dom";
import { Check, Undo2 } from "lucide-react";
import type { NeedItem } from "../../needs/needs.types.ts";
import { PUT_OFF } from "../../needs/needs.build.ts";
import { PressButton, RequestDetails } from "@/components/approval.actions.tsx";
import { HostDownNotice } from "@/components/host.down.notice.tsx";
import { CardActions, TAP, TAP_SPACE, type CardMenuItem } from "@/components/card.actions.tsx";
import { QuestionForm } from "@/components/approval.question.tsx";
import { useAnswer } from "@/components/approval.parts.tsx";
import { ManagerAvatar } from "@/components/manager.avatar.tsx";
import type { NeedsActions } from "@/components/needs.act.tsx";
import { NeedMark } from "@/components/needs.mark.tsx";
import { useNeedAsk } from "@/components/needs.ask.tsx";
import { Pager, useCardPager } from "@/components/pager.tsx";
import { SwipeRow, type SwipeActs } from "@/components/needs.swipe.tsx";
import { ChatQuestion } from "@/components/workspace.dock.question.tsx";
import { SendBackForm } from "@/components/tasks.sendback.tsx";
import { Button, buttonVariants } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import { useTaskHref } from "@/components/work.board.tsx";
import { answerApproval } from "@/lib/managers.client.ts";
import { chatIsOpen, jumpToNeed } from "@/lib/needs.jump.ts";
import type { NeedRow } from "@/lib/overview.suggest.ts";
import { refreshNeeds } from "@/lib/needs.store.ts";
import { usePickCard } from "@/lib/pick.shown.ts";
import { ago } from "@/lib/reminders.view.ts";
import { REQUEST_WORDS } from "@/lib/requests.words.ts";
import { useTasksLink } from "@/lib/tasks.link.ts";
import { lazyPage } from "@/lib/lazy.page.tsx";
import { cn } from "@/lib/cn.ts";
import { fmtDuration, fmtInt } from "@/lib/format.ts";
import { sayOf } from "@/lib/host.say.ts";
import { clockAt } from "@/lib/workspace.dock.read.ts";
import { words } from "../../lang/lang.ts";
import type { ManagerRow } from "../../server/managers.types.ts";
import type { RequestView } from "../../server/policy.requests.api.ts";

const PickGrid = lazyPage("PickGrid", () => import("@/components/pick.card.tsx").then((m) => m.PickGrid), {
  fallback: (_, problem) => problem ?? <div aria-busy="true" className="h-40 rounded-md bg-foreground/[0.04]" />,
});

/** Longest own answer the host takes. */
const ANSWER_MAX = 1000;
/** From this hour "Tonight" is over. */
const TONIGHT_HOUR = 19;
/** From this many letters the title and the note of a folded row are cut: about three lines of the narrow column. */
const FOLD_TITLE = 120;
const FOLD_DETAIL = 140;
/** A row with room (by its own width, so a narrow dock and a phone keep one column): words on the left, the actions beside them, the rest under both. */
const COLUMNS = "flex min-w-0 flex-1 flex-col gap-1.5 @2xl:grid @2xl:grid-cols-[minmax(0,1fr)_fit-content(50%)] @2xl:gap-x-3 @2xl:gap-y-0.5 @2xl:[&>*]:col-span-2";
const FIRST_COLUMN = "@2xl:col-[1]!";
const ACTIONS_COLUMN = "min-w-0 empty:hidden @2xl:col-[2]! @2xl:row-[1/span_2] @2xl:self-center";
/** A long option or command wraps inside its button. */
const WRAP = cn("h-auto min-h-6 max-w-full py-1 text-left whitespace-normal [overflow-wrap:anywhere]", TAP);

const SAY = words(
  {
    answerFor: (title: string) => `Your answer: ${title}`, answer: "Your answer", send: "Send", dismiss: "Dismiss", later: "Later", tonight: "Tonight", tomorrow: "Tomorrow",
    about: (name: string, title: string) => `${name}: ${title}`, justNow: "just now", waits: (ms: number) => `waits ${ago(ms)}`, until: (at: string) => `until ${at}`,
    problem: "Problem", needs: "Needs you", recommended: "recommended", hide: "Hide", show: "Show", write: "Write…", finished: "Finished requests",
    more: (n: number) => `${n} more on Tasks`, all: "Show all", less: "Show less", open: "Open", moreOf: (title: string) => `More actions: ${title}`, see: "See the pictures",
  },
  {
    answerFor: (title) => `Jawaban Anda: ${title}`, answer: "Jawaban Anda", send: "Kirim", dismiss: "Abaikan", later: "Nanti", tonight: "Malam ini", tomorrow: "Besok",
    about: (name, title) => `${name}: ${title}`, justNow: "baru saja", waits: (ms) => `menunggu ${fmtDuration(ms)}`, until: (at) => `sampai ${at}`,
    problem: "Masalah", needs: "Menunggu Anda", recommended: "disarankan", hide: "Sembunyikan", show: "Tampilkan", write: "Tulis…", finished: "Permintaan yang selesai",
    more: (n) => `${fmtInt(n)} lainnya di Tasks`, all: "Tampilkan semua", less: "Ringkas lagi", open: "Buka", moreOf: (title) => `Aksi lain: ${title}`, see: "Lihat gambarnya",
  },
);

export interface NeedRowProps {
  row: NeedRow;
  /** Who asks: the manager and its project, "This chat", or nothing when no manager is known. */
  who?: string;
  /** That manager's face. */
  animal?: string | null;
  now: number;
  readOnly: boolean;
  actions: NeedsActions;
  requests: readonly RequestView[];
  /** Runs before a link leaves the list: a drawer steps aside. */
  onLeave?: () => void;
  /** Cuts very long words to a few lines, with "Show all"; a command to allow is never cut. */
  fold?: boolean;
  /** The chats that can be asked about it, and the open one. */
  chats?: readonly ManagerRow[];
  open?: string;
}

/** His own words as the answer. */
function OwnAnswer({ id, title, busy, focus, onSend }: { id: number; title: string; busy: boolean; /** He just asked to write. */ focus: boolean; onSend: (answer: string) => void }) {
  const [text, setText] = useState("");
  const t = SAY();
  return (
    <form className={cn("flex min-w-0 items-center gap-1.5", TAP_SPACE)} onSubmit={(e) => { e.preventDefault(); if (text.trim()) onSend(text.trim()); }}>
      <Input id={`need-answer-${id}`} autoFocus={focus} aria-label={t.answerFor(title)} value={text} maxLength={ANSWER_MAX} placeholder={t.answer} disabled={busy} className="h-7 flex-1 px-2 text-sm" onChange={(e) => setText(e.target.value)} />
      <Button type="submit" size="xs" variant="outline" className={TAP} disabled={busy || !text.trim()}>{t.send}</Button>
    </form>
  );
}

/** The form of a question the chat stands still for. */
function BlockingQuestion({ ask }: { ask: NonNullable<NeedRow["ask"]> }) {
  const { busy, error, send } = useAnswer((e) => /answered/i.test(e.serverMessage));
  return (
    <>
      <QuestionForm titled={ask.questions[0]?.question} questions={ask.questions} busy={busy} onSubmit={(answers) => void send(() => answerApproval(ask.approval, { decision: "allow", answers }), () => void refreshNeeds())} />
      {error && <p role="alert" className="text-xs text-tone-danger-fg">{error}</p>}
    </>
  );
}

/** Under "⋯": Tonight and Tomorrow below "Later", and Dismiss where the kind allows it. */
function putOffItems(item: NeedItem, now: number, busy: boolean, onPick: (until: "tonight" | "tomorrow" | "dismiss") => void): CardMenuItem[] {
  const { later, dismiss } = PUT_OFF[item.kind];
  const t = SAY();
  const { title } = sayOf(item);
  const entry = (label: string, until: "tonight" | "tomorrow" | "dismiss"): CardMenuItem => ({ label, name: t.about(label, title), disabled: busy, onClick: () => onPick(until) });
  const times = later ? [...(new Date(now).getHours() < TONIGHT_HOUR ? [entry(t.tonight, "tonight")] : []), entry(t.tomorrow, "tomorrow")] : [];
  if (times[0]) times[0] = { ...times[0], heading: t.later };
  return dismiss ? [...times, entry(t.dismiss, "dismiss")] : times;
}

/** The tasks an item's row stands for: its own, and those its keys name ("task:76", "finished:76:<at>"). */
export const needTaskIds = (item: NeedItem): number[] =>
  [...(item.taskId === null ? [] : [item.taskId]), ...item.keys.flatMap((k) => { const id = /^(?:task|finished):(\d+)/.exec(k)?.[1]; return id ? [Number(id)] : []; })];

/** `data-spot` of an item's row, for spotlight(). */
export const needSpot = (key: string): string => `need-row:${key}`;

/** One thing that waits: its own words, who asks and since when, then what he can do about it right here. */
export function NeedRowView({ row, who, animal, now, readOnly, actions, requests, onLeave, fold, chats = [], open }: NeedRowProps) {
  const { item, link, field, tasks } = row;
  const t = SAY();
  const said = sayOf(item);
  const taskHref = useTaskHref();
  const tasksLink = useTasksLink();
  const [writing, setWriting] = useState(false);
  const [showing, setShowing] = useState(false);
  const [whole, setWhole] = useState(false);
  /** The note of an open Send back box; Esc closes the box and keeps it in `kept`. */
  const [back, setBack] = useState<string | null>(null);
  const [kept, setKept] = useState("");
  const moreButton = useRef<HTMLButtonElement>(null);
  const refocus = useRef(false);
  useEffect(() => { if (back === null && refocus.current) { refocus.current = false; moreButton.current?.focus(); } }, [back]);
  const busy = item.keys.some((k) => actions.busy.has(k));
  const batch = useCardPager(tasks ?? []);
  const meta = [who, clockAt(item.at), now - item.at < 60_000 ? t.justNow : t.waits(now - item.at), item.expiresAt ? t.until(clockAt(item.expiresAt)) : ""].filter(Boolean).join(" · ");
  const leave = (e: MouseEvent) => {
    if (link?.jump) {
      if (chatIsOpen(location.hash, item.managerId)) e.preventDefault();
      jumpToNeed(item);
    }
    onLeave?.();
  };
  const title = row.title ?? said.title;
  // The title opens it. A link that says more than "Open" (Take over, Open terminal) keeps its words: as the main action, or under "⋯" beside answers.
  const named = link && link.label !== t.open ? link : undefined;
  const namedMain = named && !row.buttons.length && !row.ask;
  const own = !readOnly && field && (field.open || writing) && <OwnAnswer id={field.id} title={said.title} busy={busy} focus={writing} onSend={(answer) => actions.act(item, { kind: "answer", id: field.id, answer })} />;
  const failure = item.tool && actions.failed?.get(item.tool.id);
  const detail = row.what || row.lines || row.details !== undefined || (tasks && tasks.length > 1) ? undefined : said.detail;
  const asking = useNeedAsk({ item, title, detail: row.what ?? row.lines?.join("\n") ?? said.detail, chats, open, readOnly, onLeave });
  const long = !!fold && (title.length > FOLD_TITLE || (detail?.length ?? 0) > FOLD_DETAIL);
  const cut = long && !whole && "line-clamp-3";
  const close = row.buttons.find((b) => b.act.kind === "close" || b.act.kind === "did");
  const swipe: SwipeActs = busy ? {} : {
    ...(PUT_OFF[item.kind].later && { later: () => actions.later(item, new Date(now).getHours() < TONIGHT_HOUR ? "tonight" : "tomorrow") }),
    ...(close && { done: () => actions.act(item, close.act, requests) }),
  };
  // The open chat's card shows the pictures: the row leads there, and draws them itself only while that card is not on the page.
  const card = usePickCard(row.pick && item.managerId !== null && item.managerId === open ? field?.id : undefined);
  const pick = card ? undefined : row.pick;
  const buttons = row.pick ? row.buttons.filter((b) => !(b.act.kind === "answer" && row.pick!.some((o) => o.label === (b.act as { answer: string }).answer))) : row.buttons;
  const see = () => {
    flushSync(() => onLeave?.()); // a drawer is modal: it closes before the card can take the focus
    card!.scrollIntoView({ block: "start" });
    card!.focus({ preventScroll: true });
  };
  const main = [
    ...(card ? [<Button key="see" type="button" size="xs" variant="outline" className={WRAP} onClick={see}>{t.see}</Button>] : []),
    ...buttons.map((b) => b.twice ? (
      <PressButton key={b.label} label={b.label} twice size="xs" variant="outline" className={WRAP} disabled={busy} onPress={() => actions.act(item, b.act, requests)} />
    ) : (
      <Button key={b.label} type="button" size="xs" variant={b.best || b.main ? "default" : "outline"} className={cn(WRAP, b.act.kind === "resume" && "max-sm:min-h-11 pointer-coarse:min-h-11")}disabled={busy}
        // A card answered leaves and the next moves up: the second click of a double click must not answer that one.
        onClick={(e) => { if (!(b.act.kind === "share" && e.detail > 1)) actions.act(item, b.act, requests); }}>
        {(b.act.kind === "accept" || b.act.kind === "did") && <Check aria-hidden />}{b.label}{b.best && <span className="font-normal opacity-80">{t.recommended}</span>}
      </Button>
    )),
    ...(row.notYet ? [<Button key="not-yet" type="button" size="xs" variant="outline" className={WRAP} disabled={busy || back !== null} onClick={() => setBack(kept)}><Undo2 aria-hidden />{REQUEST_WORDS().step.not}</Button>] : []),
    ...(namedMain ? [<a key="link" href={named.href} onClick={leave} className={cn(buttonVariants({ size: "xs", variant: "outline" }), TAP)} aria-label={t.about(named.label, title)}>{named.label}</a>] : []),
  ];
  const more: CardMenuItem[] = [
    ...(row.back !== undefined && back === null ? [{ label: REQUEST_WORDS().act.reopen, disabled: busy, onClick: () => setBack(kept) }] : []),
    ...(tasks && tasks.length > 1 ? [{ label: showing ? t.hide : t.show, onClick: () => setShowing((s) => !s) }] : []),
    ...(tasks?.length === 1 ? [{ label: t.show, href: taskHref(`T-${tasks[0]!.id}`), onClick: onLeave }] : []),
    ...(field && !field.open && !writing ? [{ label: t.write, onClick: () => setWriting(true) }] : []),
    ...(named && !namedMain ? [{ label: named.label, name: t.about(named.label, title), href: named.href, onClick: leave }] : []),
    ...putOffItems(item, now, busy, (until) => actions.later(item, until)),
  ];
  const body = (
    <div className="flex min-w-0 items-start gap-2">
      <NeedMark row={row} label={item.tone === "danger" ? t.problem : t.needs} className="mt-0.5" />
      <div className={COLUMNS}>
        <div className={cn("flex min-w-0 flex-col gap-1.5 @2xl:flex-row @2xl:flex-wrap @2xl:items-baseline @2xl:gap-x-2 @2xl:gap-y-0", FIRST_COLUMN)}>
          <p className={cn("min-w-0 text-sm font-medium [overflow-wrap:anywhere]", cut)}>{link ? <a href={link.href} onClick={leave} className={cn("inline-block rounded-sm hover:underline focus-ring", TAP)}>{title}</a> : title}</p>
          <p className="-mt-1 text-xs [overflow-wrap:anywhere] text-muted-foreground @2xl:mt-0">
            {animal && <span aria-hidden="true" className="mr-1 inline-flex align-text-bottom"><ManagerAvatar animal={animal} size={14} state={item.tone === "danger" ? "failed" : "waiting"} decorative /></span>}{meta}
          </p>
        </div>
        {row.what && <pre className="max-h-40 overflow-auto rounded-md bg-muted/50 px-2 py-1.5 font-mono text-xs [overflow-wrap:anywhere] whitespace-pre-wrap">{row.what}</pre>}
        {row.lines?.map((text, n) => <p key={n} className={cn("text-xs [overflow-wrap:anywhere] text-muted-foreground", FIRST_COLUMN)}>{text}</p>)}
        {failure?.hostDown && <HostDownNotice said={failure.text} onStarted={() => actions.act(item, { kind: "share", ...failure.act }, requests)} />}
        {failure && !failure.hostDown && <p role="alert" className="text-xs font-medium text-tone-danger-fg [overflow-wrap:anywhere]">{failure.text}</p>}
        {row.details !== undefined && <RequestDetails warning={row.warning} details={row.details} shown={row.shown} />}
        {detail && <p className={cn("text-xs [overflow-wrap:anywhere] text-muted-foreground", FIRST_COLUMN, cut)}>{detail}</p>}
        {long && <button type="button" aria-expanded={whole} onClick={() => setWhole((w) => !w)} className="self-start rounded-sm text-xs text-primary hover:underline focus-ring max-sm:min-h-11 max-sm:min-w-11">{whole ? t.less : t.all}</button>}
        {/* The open chat shows this question's whole card already. */}
        {!readOnly && row.ask && (link && open && item.managerId === open ? <ChatQuestion ask={row.ask} href={link.href} onGo={leave} /> : <BlockingQuestion ask={row.ask} />)}
        {pick && <PickGrid question={title} options={pick} recommend={item.recommend} busy={busy} onPick={readOnly || !field ? undefined : (answer) => actions.act(item, { kind: "answer", id: field.id, answer })} />}
        {!row.buttons.length && own}
        {!readOnly && <div className={ACTIONS_COLUMN}><CardActions main={main.length > 0 && main} ask={asking.button} more={more} moreLabel={t.moreOf(title)} moreRef={moreButton} /></div>}
        {!readOnly && (row.back !== undefined || row.notYet) && back !== null && (
          <SendBackForm size="xs" note={back} onNote={setBack} busy={busy} optional={!!row.notYet}
            onSend={(note) => actions.act(item, row.notYet ? { kind: "notyet", ...row.notYet, note } : { kind: "back", task: row.back!, note })}
            onEsc={(note) => { setKept(note); refocus.current = true; setBack(null); }} onCancel={() => { setKept(""); refocus.current = true; setBack(null); }} />
        )}
        {row.buttons.length > 0 && own}
        {asking.box}
        {tasks && tasks.length > 1 && (showing || readOnly) && (
          <ul aria-label={t.finished} data-task-walk={tasks.map((x) => x.id).join(" ")} className="flex min-w-0 flex-col">
            {batch.visible.map((x) => <li key={x.id} className="min-w-0"><a href={taskHref(`T-${x.id}`)} onClick={onLeave} className="block py-1 text-xs [overflow-wrap:anywhere] hover:underline focus-ring max-sm:min-h-11">{x.title}</a></li>)}
            {!!row.unnamed && <li><a href={tasksLink({ status: "todo,in_progress,review" })} onClick={onLeave} className="block py-1 text-xs text-muted-foreground hover:underline focus-ring max-sm:min-h-11">{t.more(row.unnamed)}</a></li>}
          </ul>
        )}
        {tasks && tasks.length > 1 && (showing || readOnly) && <Pager {...batch.pager} label={t.finished} />}
      </div>
    </div>
  );
  return <li data-spot={needSpot(item.key)} className="@container min-w-0 py-2 first:pt-0 last:pb-0" aria-busy={busy || undefined}>{readOnly ? body : <SwipeRow acts={swipe}>{body}</SwipeRow>}</li>;
}
