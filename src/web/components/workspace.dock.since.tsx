import { useEffect, useRef, useState, type ReactNode } from "react";
import { ChevronRight, CircleCheck, Clock, Coins, Sparkles, TriangleAlert, type LucideIcon } from "lucide-react";
import { Mark } from "@/components/workspace.dock.marks.tsx";
import { ProjectName } from "@/components/name.mark.tsx";
import { SUMMARY_AWAY_MS, type SinceItem, type SinceList, type SinceSummary, type SinceView, type Span } from "../../since/since.types.ts";
import { ActMark } from "@/components/act.mark.tsx";
import { Pager, usePager } from "@/components/pager.tsx";
import { SHOW_MORE_WIDGET } from "@/components/show.more.tsx";
import { TAP, TAP_ROW, TAP_SPACE } from "@/components/card.actions.tsx";
import { Button } from "@/components/ui/button.tsx";
import { useTaskHref } from "@/components/work.board.tsx";
import { cardCount, NothingNow, StaleNote, type CardView } from "@/components/workspace.dock.cards.tsx";
import { FOCUS } from "@/components/workspace.header.tsx";
import { onScreen } from "@/components/keep.tsx";
import { getJson } from "@/lib/api.client.ts";
import { cn } from "@/lib/cn.ts";
import { fmtInt, fmtUsd } from "@/lib/format.ts";
import { words } from "../../lang/lang.ts";
import { hashHref } from "@/lib/hash.route.ts";
import { call, whyOf } from "@/lib/managers.client.ts";
import { onWork } from "@/lib/needs.store.ts";
import { clockAt, useDockRead } from "@/lib/workspace.dock.read.ts";

const SINCE_PATH = "/api/since";
const SINCE_POLL_MS = 60_000;
/** On screen for this long, with a sign of him: he has seen it. */
export const SEEN_AFTER_MS = 20_000;
const SIGNS = ["pointermove", "pointerdown", "keydown", "wheel"] as const;

const dayStart = (ms: number, days = 0) => { const t = new Date(ms); return new Date(t.getFullYear(), t.getMonth(), t.getDate() - days).getTime(); };

const SAY = words(
  {
    locale: "en-GB", yesterday: "Yesterday ", span: (from: string, to: string) => `${from} to ${to}`, one: "task finished or stuck", many: "tasks finished or stuck",
    finished: "finished", stuck: "stuck or failed", spent: (about: boolean, usd: string) => `${about ? "About " : ""}${usd} spent`, needs: (n: number) => `${n} new in Needs you`,
    more: (n: number) => `${n} more on the Tasks page`, finishedHead: (n: number) => `${n} finished`, stuckHead: (n: number) => `${n} stuck or failed`, usage: "Open Usage",
    written: (cost: string) => `Written by Claude from the titles above. Cost ${cost}.`, busy: "Summarising…", ask: "Summarise in two sentences", price: "One small Claude call",
    got: "Got it", what: "what happened since you left", last: "Last", lastAway: "Last time you were away", never: "Nothing yet",
    about: "When you are away for 30 minutes or more, this shows what finished, what got stuck and what it cost.",
  },
  {
    locale: "id-ID", yesterday: "Kemarin ", span: (from, to) => `${from} sampai ${to}`, one: "tugas selesai atau macet", many: "tugas selesai atau macet",
    finished: "selesai", stuck: "macet atau gagal", spent: (about, usd) => `${about ? "Sekitar " : ""}${usd} terpakai`, needs: (n) => `${fmtInt(n)} baru di Menunggu Anda`,
    more: (n) => `${fmtInt(n)} lagi di halaman Tasks`, finishedHead: (n) => `${fmtInt(n)} selesai`, stuckHead: (n) => `${fmtInt(n)} macet atau gagal`, usage: "Buka Usage",
    written: (cost) => `Ditulis Claude dari judul di atas. Biaya ${cost}.`, busy: "Meringkas…", ask: "Ringkas dalam dua kalimat", price: "Satu panggilan kecil ke Claude",
    got: "Mengerti", what: "apa yang terjadi sejak Anda pergi", last: "Terakhir", lastAway: "Terakhir Anda pergi", never: "Belum ada",
    about: "Saat Anda pergi 30 menit atau lebih, di sini muncul apa yang selesai, apa yang macet, dan biayanya.",
  },
);

/** "22:10 to 23:05", "Yesterday 22:10 to 07:45", "Fri 18 Dec 18:00 to 07:45". */
export function awayWords(s: Span, now: number): string {
  const t = SAY();
  const day = s.from >= dayStart(now) ? "" : s.from >= dayStart(now, 1) ? t.yesterday : `${new Date(s.from).toLocaleDateString(t.locale, { weekday: "short", day: "numeric", month: "short" }).replace(",", "")} `;
  return `${day}${t.span(clockAt(s.from), clockAt(s.to))}`;
}

export const sinceCount = (v: SinceView | null) => cardCount(v ? v.finished.count + v.stuck.count : 0, SAY().one, SAY().many);

export const offersSummary = (s: Span): boolean => s.to - s.from >= SUMMARY_AWAY_MS;

/** The closed card: "4 finished · 1 stuck or failed". */
export const sinceMeta = (v: SinceView): string => [v.finished.count && `${v.finished.count} ${SAY().finished}`, v.stuck.count && `${v.stuck.count} ${SAY().stuck}`].filter(Boolean).join(" · ");

/** "About $4.20 spent" when a part has no price yet or work still runs. */
const costWords = (c: NonNullable<SinceView["cost"]>): string => SAY().spent(!!c.about, fmtUsd(c.usd));

const ROW = "flex min-h-7 min-w-0 items-center gap-1.5 rounded-sm text-sm max-sm:min-h-11";

/** One line that opens to what it counts. */
function Line({ icon, head, names, onOpen, children }: { icon: LucideIcon; head: string; names?: string; onOpen: (open: boolean) => void; children: ReactNode }) {
  return (
    <details className="group/line min-w-0" onToggle={(e) => onOpen(e.currentTarget.open)}>
      <summary className={cn(ROW, "cursor-pointer list-none hover:bg-accent/50 [&::-webkit-details-marker]:hidden", FOCUS)}>
        <ChevronRight aria-hidden className="size-3 shrink-0 text-muted-foreground group-open/line:rotate-90 motion-safe:transition-transform" />
        <span className="shrink-0 font-medium tabular-nums"><Mark icon={icon} />{head}</span>
        {names && <span title={names} className="min-w-0 truncate text-muted-foreground group-open/line:hidden">{names}</span>}
      </summary>
      {children}
    </details>
  );
}

/** What a line opens to, five a page; `after` stands under every page. */
function Paged<T>({ items, label, row, after }: { items: readonly T[]; label: string; row: (item: T) => ReactNode; after?: ReactNode }) {
  const { visible, pager } = usePager(items, SHOW_MORE_WIDGET);
  return (
    <>
      <ul className="flex min-w-0 flex-col pl-4">{visible.map(row)}{after}</ul>
      <Pager {...pager} label={label} className="pl-4" />
    </>
  );
}

function Tasks({ list, label }: { list: SinceList; label: string }) {
  const href = useTaskHref();
  const left = list.count - list.items.length;
  return (
    <Paged items={list.items} label={label}
      row={(t: SinceItem) => (
        <li key={t.taskId} className="min-w-0">
          <a href={href(`T-${t.taskId}`)} data-task-walk={list.items.map((i) => i.taskId).join(" ")} title={t.title} className={cn(ROW, "hover:underline", FOCUS)}>
            <span className="min-w-0 flex-1 truncate">{t.title}</span>
            <ProjectName name={t.project} className="max-w-[40%] shrink-0 text-xs text-muted-foreground" />
          </a>
        </li>
      )}
      after={left > 0 && <li><a href={hashHref("/tasks")} className={cn(ROW, "text-xs text-muted-foreground hover:underline", FOCUS)}>{SAY().more(left)}</a></li>} />
  );
}

const namesOf = (l: SinceList) => l.items.map((i) => i.title).join(", ");

/** When, with how much is new in Needs you, then at most three lines: finished, stuck or failed, and the cost. */
export function SinceLines({ view: v, now, onOpen }: { view: SinceView; now: number; onOpen: (line: string, open: boolean) => void }) {
  return (
    <div className="flex min-w-0 flex-col">
      {v.seen && <p className="text-xs font-medium text-muted-foreground">{SAY().lastAway}</p>}
      <p className="text-xs text-muted-foreground tabular-nums"><Mark icon={Clock} />{awayWords(v.span, now)}{v.newNeeds > 0 && ` · ${SAY().needs(v.newNeeds)}`}</p>
      {v.finished.count > 0 && <Line icon={CircleCheck} head={SAY().finishedHead(v.finished.count)} names={namesOf(v.finished)} onOpen={(o) => onOpen("finished", o)}><Tasks list={v.finished} label={SAY().finishedHead(v.finished.count)} /></Line>}
      {v.stuck.count > 0 && <Line icon={TriangleAlert} head={SAY().stuckHead(v.stuck.count)} names={namesOf(v.stuck)} onOpen={(o) => onOpen("stuck", o)}><Tasks list={v.stuck} label={SAY().stuckHead(v.stuck.count)} /></Line>}
      {v.cost && (
        <Line icon={Coins} head={costWords(v.cost)} onOpen={(o) => onOpen("cost", o)}>
          <Paged items={v.cost.items} label={costWords(v.cost)}
            row={(c) => <li key={c.project} className={ROW}><ProjectName name={c.project} className="flex-1" /><span className="shrink-0 text-xs text-muted-foreground tabular-nums">{fmtUsd(c.usd)}</span></li>}
            after={<li><a href={hashHref("/analytics")} className={cn(ROW, "text-xs text-muted-foreground hover:underline", FOCUS)}>{SAY().usage}</a></li>} />
        </Line>
      )}
    </div>
  );
}

/** After days away: the lines in two sentences, on his click only. The words are a model's, so they are marked as such, with the price. */
export function SummaryPart({ said, busy, problem, onAsk }: { said: SinceSummary | null; busy: boolean; problem: string | null; onAsk: () => void }) {
  if (said) return (
    <div role="status" className="flex min-w-0 flex-col gap-0.5 rounded-md bg-muted/50 px-2 py-1.5">
      <p className="text-sm whitespace-pre-wrap [overflow-wrap:anywhere]">{said.text}</p>
      <p className="text-xs text-muted-foreground"><Mark icon={Sparkles} />{SAY().written(fmtUsd(said.costUsd))}</p>
    </div>
  );
  return (
    <div className={cn("flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1", TAP_ROW)}>
      <Button type="button" size="xs" variant="outline" className={TAP} disabled={busy} onClick={onAsk}>{busy && <ActMark act="write" />}{busy ? SAY().busy : SAY().ask}</Button>
      <span className="text-xs text-muted-foreground">{SAY().price}</span>
      {problem && <p role="alert" className="w-full text-xs break-words text-tone-danger-fg"><Mark icon={TriangleAlert} />{problem}</p>}
    </div>
  );
}

export function Summary({ from, onAsk }: { from: number; onAsk: () => void }) {
  const [said, setSaid] = useState<SinceSummary | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const run = useRef<AbortController | null>(null);
  const box = useRef<HTMLDivElement>(null);
  // The card is gone: nobody reads it, so nothing more is spent. A page only held hidden reads it when he is back.
  useEffect(() => {
    const el = box.current;
    return () => { if (!el || onScreen(el)) run.current?.abort(); };
  }, []);
  const ask = () => {
    onAsk();
    setBusy(true);
    setProblem(null);
    const mine = (run.current = new AbortController());
    call<SinceSummary>("POST", `${SINCE_PATH}/summary`, { from }, mine.signal).then(setSaid, (e: unknown) => setProblem(whyOf(e))).finally(() => setBusy(false));
  };
  return <div ref={box} className="contents"><SummaryPart said={said} busy={busy} problem={problem} onAsk={ask} /></div>;
}

/** Calls `onSeen` once the element was on screen for SEEN_AFTER_MS in all, counted from his first sign on this page: a screen nobody looks at has not shown it. */
function useSeenOnScreen(onSeen: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  const seen = useRef(onSeen);
  seen.current = onSeen;
  useEffect(() => {
    let there = false, onScreen = false, spent = 0, since = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const update = () => {
      clearTimeout(timer);
      if (since) spent += Date.now() - since;
      since = there && onScreen && document.visibilityState === "visible" ? Date.now() : 0;
      if (since) timer = setTimeout(() => { stop(); seen.current(); }, Math.max(0, SEEN_AFTER_MS - spent));
    };
    const sign = () => { there = true; SIGNS.forEach((s) => removeEventListener(s, sign)); update(); };
    const io = new IntersectionObserver((es) => { onScreen = es.at(-1)!.isIntersecting; update(); });
    const stop = () => { clearTimeout(timer); io.disconnect(); SIGNS.forEach((s) => removeEventListener(s, sign)); document.removeEventListener("visibilitychange", update); };
    SIGNS.forEach((s) => addEventListener(s, sign, { passive: true }));
    document.addEventListener("visibilitychange", update);
    if (ref.current) io.observe(ref.current);
    return stop;
  }, []);
  return ref;
}

/** The card of one absence. `onSeen`: he has seen it. `onDone`: and he does not read it any more, so it may turn quiet. A seen one is only read. */
export function SinceBody({ view, onSeen, onDone }: { view: SinceView; onSeen: () => void; onDone: () => void }) {
  const [seen, setSeen] = useState(false);
  const [open, setOpen] = useState<readonly string[]>([]);
  const [over, setOver] = useState(false);
  const see = () => { if (!seen && !view.seen) { setSeen(true); onSeen(); } };
  const ref = useSeenOnScreen(see);
  const reading = open.length > 0 || over;
  const done = useRef(onDone);
  done.current = onDone;
  useEffect(() => { if (seen && !reading) done.current(); }, [seen, reading]);
  const toggle = (line: string, on: boolean) => { setOpen((o) => (on ? [...o, line] : o.filter((l) => l !== line))); if (on) see(); };
  return (
    <div ref={ref} className="flex min-w-0 flex-col gap-1" onPointerEnter={() => setOver(true)} onPointerLeave={() => setOver(false)} onFocus={() => setOver(true)} onBlur={() => setOver(false)}>
      <SinceLines view={view} now={Date.now()} onOpen={toggle} />
      {/* Asked for, it is read: the card then stays until Got it. */}
      {offersSummary(view.span) && <Summary from={view.span.from} onAsk={() => toggle("summary", true)} />}
      {!view.seen && <Button type="button" size="xs" variant="outline" className={cn("self-end", TAP, TAP_SPACE)} onClick={() => { see(); onDone(); }}>{SAY().got}</Button>}
    </div>
  );
}

export const readSince = () => getJson<{ view?: SinceView | null }>(SINCE_PATH).then((r) => r.view ?? null);

/** What happened while he was away. The host keeps one absence for all his devices, so what he saw on one is seen on the others. A page that may not write cannot say he saw it, and shows none. */
export function useSinceCard(on: boolean, readOnly: boolean): CardView {
  const read = useDockRead(readSince, { on: on && !readOnly, ms: SINCE_POLL_MS, name: "card:since" });
  /** The one he has seen and still reads: the host gives it as a seen one now. */
  const [reading, setReading] = useState<SinceView | null>(null);
  const [done, setDone] = useState<number | null>(null);
  const shows = !!read.data;
  useEffect(() => (shows ? onWork(() => void read.reload()) : undefined), [shows, read.reload]);
  const held = reading ?? read.data;
  // Done with it before the host said so: it is the seen one already, never an empty card.
  const view: SinceView | null = held && !held.seen && held.span.from === done ? { ...held, seen: true, newNeeds: 0 } : held;
  const facts = { content: view !== null && !view.seen, fail: read.fail, okAt: read.okAt };
  const count = read.fail || view?.seen ? undefined : sinceCount(view);
  const meta = !view ? SAY().never : view.seen ? `${SAY().last}: ${awayWords(view.span, Date.now())} · ${sinceMeta(view)}` : sinceMeta(view);
  return {
    facts,
    count,
    meta,
    body: (
      <>
        <StaleNote what={SAY().what} facts={facts} onRetry={() => void read.reload()} />
        {view ? (
          <SinceBody key={`${view.span.from} ${view.seen ?? false}`} view={view} onDone={() => { setDone(view.span.from); setReading(null); }} onSeen={() => {
            setReading(view);
            call("POST", `${SINCE_PATH}/seen`, { from: view.span.from }).then(() => read.reload(), () => { setReading(null); setDone(null); }); // not told: it stays, and is told again
          }} />
        ) : <NothingNow>{SAY().about}</NothingNow>}
      </>
    ),
  };
}
