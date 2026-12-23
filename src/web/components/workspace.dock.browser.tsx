import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, Ellipsis, Globe, Square } from "lucide-react";
import { Button, buttonVariants } from "@/components/ui/button.tsx";
import { Popover } from "@/components/ui/popover.tsx";
import { Truncate } from "@/components/ui/truncate.tsx";
import { closeMenu } from "@/components/manager.session.menu.tsx";
import { MENU_ITEM } from "@/components/reminder.snooze.menu.tsx";
import { Skeleton } from "@/components/ui/skeleton.tsx";
import { EmptyState } from "@/components/empty.state.tsx";
import { LiveDot } from "@/components/live.dot.tsx";
import { SHOW_MORE_PANEL, SHOW_MORE_WIDGET, ShowMore, useShowMore } from "@/components/show.more.tsx";
import { BrowserCanvas } from "@/components/browser.canvas.tsx";
import { cardPlace, SeenPicture, seenCanWatch, seenStartedText, seenStarterText, useSeenWatch } from "@/components/browser.seen.tile.tsx";
import { useManagerNames, type ManagerNameOf } from "@/components/notes.author.tsx";
import { ReadError } from "@/components/read.error.tsx";
import { cardCount, countedWords, NothingNow, StaleNote, type CardCount, type CardView } from "@/components/workspace.dock.cards.tsx";
import { cn } from "@/lib/cn.ts";
import { fmtInt } from "@/lib/format.ts";
import { words } from "../../lang/lang.ts";
import { lastStepText } from "@/lib/browser.activity.ts";
import { elapsedText, liveDriverId, liveTitle } from "@/lib/browser.card.ts";
import { browserName, needsYouReason, sessionsOf, startedByText, type BrowserSession } from "@/lib/browser.view.ts";
import { call, whyOf } from "@/lib/managers.client.ts";
import { SECOND_TICK_MS, useNow } from "@/lib/now.ts";
import { startVisiblePoll } from "@/lib/poll.visible.ts";
import type { BrowserFeed } from "@/lib/use.browser.feed.ts";
import { useBrowserFeed, useOnScreen } from "@/lib/use.browser.feed.hooks.ts";
import { COULDNT, failOf, type ReadFail } from "@/lib/workspace.dock.read.ts";
import type { SeenView } from "../../server/browser.seen.hub.ts";

const SAY = words(
  {
    notOurs: "Not started here, so it is never closed automatically.",
    yours: "Your browser", whose: (name: string) => `${name}'s browser`, attached: (name: string) => `${name} attached`,
    prev: "Previous page", next: "Next page", pageOf: (page: number, last: number) => `Page ${page} of ${last}`,
    one:"browser", many: "browsers", waits: (n: number) => (n === 1 ? "waits for you" : "wait for you"), open: "open", none: "None open",
    live: (place: string) => `Live view of ${place}`, page: "the page", waiting: "Waiting…", blank: "Blank",
    stopping: (name: string) => `stop ${name}`, ask: (name: string) => `Stop ${name}?`, retry: "Try again", stop: "Stop", cancel: "Cancel", stopOf: (name: string) => `Stop ${name}`,
    openFor: (age: string) => `${age} open`, waitsDot: "Waits for you", openDot: "Open", waitsBecause: (why: string) => `Waits for you: ${why}`, last: (step: string) => `Last: ${step}`,
    watchOf: (name: string) => `Watch ${name}`, watch: "Watch", takeOverOf: (name: string) => `Take over ${name}`, takeOver: "Take over",
    actionsOf: (name: string) => `Actions for ${name}`, moreOf: (name: string) => `More actions for ${name}`,
    seen: (started: string, age: string) => `${started} · seen ${age}`, detected: (what: string) => `detected browser (${what})`, fallback: "Browser",
    noTakeOver: "A detected browser cannot be taken over.", outOfDate: (why: string) => `Detected browsers may be out of date. ${why}`,
    stale: "the browsers", list: "Browsers",
    load: "load browsers", loading: "Loading browsers", emptyTitle: "No browsers open", emptyLine: "When an agent opens one, it shows here.",
  },
  {
    notOurs: "Tidak dimulai dari sini, jadi tidak pernah ditutup otomatis.",
    yours: "Browser Anda", whose: (name) => `Browser ${name}`, attached: (name) => `dipakai ${name}`,
    prev: "Halaman sebelumnya", next: "Halaman berikutnya", pageOf: (page, last) => `Halaman ${fmtInt(page)} dari ${fmtInt(last)}`,
    one:"browser", many: "browser", waits: () => "menunggu Anda", open: "terbuka", none: "Tidak ada yang terbuka",
    live: (place) => `Tampilan langsung ${place}`, page: "halaman", waiting: "Menunggu…", blank: "Kosong",
    stopping: (name) => `menghentikan ${name}`, ask: (name) => `Hentikan ${name}?`, retry: "Coba lagi", stop: "Hentikan", cancel: "Tidak jadi", stopOf: (name) => `Hentikan ${name}`,
    openFor: (age) => `terbuka ${age}`, waitsDot: "Menunggu Anda", openDot: "Terbuka", waitsBecause: (why) => `Menunggu Anda: ${why}`, last: (step) => `Terakhir: ${step}`,
    watchOf: (name) => `Tonton ${name}`, watch: "Tonton", takeOverOf: (name) => `Ambil alih ${name}`, takeOver: "Ambil alih",
    actionsOf: (name) => `Aksi untuk ${name}`, moreOf: (name) => `Aksi lain untuk ${name}`,
    seen: (started, age) => `${started} · terlihat ${age}`, detected: (what) => `browser terdeteksi (${what})`, fallback: "Browser",
    noTakeOver: "Browser terdeteksi tidak bisa diambil alih.", outOfDate: (why) => `Daftar browser terdeteksi mungkin sudah lama. ${why}`,
    stale: "browser", list: "Browser",
    load: "memuat browser", loading: "Memuat browser", emptyTitle: "Tidak ada browser terbuka", emptyLine: "Browser yang dibuka agen akan muncul di sini.",
  },
);

/** The list is read again this often while the tab is visible. */
export const BROWSER_POLL_MS = 5_000;
const SESSIONS = "/api/browser/sessions";
const TARGET = "max-sm:min-h-11";
/** What GET /api/browser/sessions answers: the sessions we started and the browsers we only detected. */
export interface BrowserList { sessions: BrowserSession[]; seen: SeenView[] }

/** `here`: the browsers of this chat, and any that waits for the owner (those first). `others`: everything else open on this computer, listed after. */
export function splitBrowsers(list: BrowserList | null, chat: string | undefined): { here: BrowserSession[]; others: BrowserList } {
  const sessions = list?.sessions ?? [];
  const waits = sessions.filter((s) => needsYouReason(s) !== null);
  const mine = sessions.filter((s) => !waits.includes(s) && !!chat && liveDriverId(s) === chat);
  return { here: [...waits, ...mine], others: { sessions: sessions.filter((s) => !waits.includes(s) && !mine.includes(s)), seen: list?.seen ?? [] } };
}

const waitingIn = (list: BrowserList) => list.sessions.filter((s) => needsYouReason(s) !== null).length;
const openIn = (list: BrowserList | null) => (list ? list.sessions.length + list.seen.length : 0);

export const browserCount = (list: BrowserList | null) => cardCount(openIn(list), SAY().one, SAY().many, { warn: !!list && waitingIn(list) > 0 });

/** The closed card: "1 waits for you · 2 open". */
export function browserMeta(list: BrowserList | null, count?: CardCount): string {
  const waits = list ? waitingIn(list) : 0;
  const open = openIn(list) - waits;
  const t = SAY();
  return [waits ? countedWords(waits, t.waits(waits), count) : "", open ? countedWords(open, t.open, count) : ""].filter(Boolean).join(" · ") || t.none;
}

export { seenStarterText };

/** Page shape before the first frame: a desktop page. */
const DEFAULT_RATIO = "16 / 10";

/**
 * A row's thumbnail box: the page's shape up to a height cap, cropped from the top, so a phone-shaped page stays short;
 * beside the text, and full width on top when the row (`@container/brow`) is under 22.5rem.
 */
const THUMB_BOX = "relative max-h-40 w-32 shrink-0 self-start overflow-hidden rounded-md border bg-muted @max-[22.5rem]/brow:max-h-[140px] @max-[22.5rem]/brow:w-full";

/** The page's shape ("w / h") from the session's frames while `on`; a desktop shape until the first frame. */
function usePageRatio(feed: BrowserFeed | null, id: string, on: boolean): string {
  const [ratio, setRatio] = useState(DEFAULT_RATIO);
  useEffect(() => {
    if (!feed || !on) return;
    return feed.on("frame", (f) => { if (f.id === id && f.w > 0 && f.h > 0) setRatio(`${f.w} / ${f.h}`); });
  }, [feed, id, on]);
  return ratio;
}

/** The thumbnail of an owned session: subscribes only while on screen. */
function Thumb({ feed, session, connected }: { feed: BrowserFeed | null; session: BrowserSession; connected: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const visible = useOnScreen(ref);
  const ratio = usePageRatio(feed, session.id, visible);
  useEffect(() => {
    if (!feed || !visible) return;
    feed.subscribe(session.id, "thumb");
    return () => feed.unsubscribe(session.id);
  }, [feed, session.id, visible]);
  return (
    <div ref={ref} style={{ aspectRatio: ratio }} className={THUMB_BOX}>
      <BrowserCanvas feed={feed} id={session.id} connected={connected} input={false} variant="thumb" label={SAY().live(cardPlace(session.url) || SAY().page)} placeholder={session.url ? SAY().waiting : SAY().blank} />
    </div>
  );
}

/** Stops one browser (ours or detected); null when it worked, else the owner's words, e.g. a 409 refusal with the server's reason. */
export async function requestStop(id: string, name: string, send: typeof call = call): Promise<string | null> {
  try {
    await send("DELETE", `${SESSIONS}/${encodeURIComponent(id)}`);
    return null;
  } catch (e) {
    return COULDNT()(SAY().stopping(name), whyOf(e));
  }
}

/** The inline "Stop X?" question; a refusal (409) shows its reason as the server wrote it. */
function StopConfirm({ id, name, onStopped, onCancel }: { id: string; name: string; onStopped: () => void; onCancel: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const stop = async () => {
    setBusy(true);
    const failed = await requestStop(id, name);
    setBusy(false);
    setError(failed);
    if (!failed) onStopped();
  };
  const t = SAY();
  return (
    <div className="flex w-full flex-col gap-1.5">
      {error && <p role="alert" className="text-xs text-tone-danger-fg">{error}</p>}
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <span className="min-w-0 break-words">{t.ask(name)}</span>
        <Button size="sm" variant="destructive" className={TARGET} disabled={busy} onClick={() => void stop()}>{error ? t.retry : t.stop}</Button>
        <Button size="sm" variant="outline" className={TARGET} disabled={busy} onClick={onCancel}>{t.cancel}</Button>
      </div>
    </div>
  );
}

const watchHref = (id: string) => `#/browser?session=${encodeURIComponent(id)}`;

/** Text buttons: 32 px with a mouse, 44 px on touch (coarse pointer or a phone). */
const TOUCH = "max-sm:min-h-11 pointer-coarse:min-h-11";
const TOUCH_ICON = "max-sm:size-11 pointer-coarse:size-11";

/** Stop as a square icon that turns to the danger tone on hover; it opens the inline question. */
function StopIcon({ name, onClick, className }: { name: string; onClick: () => void; className?: string }) {
  return (
    <Button size="icon-sm" variant="ghost" title={SAY().stop} aria-label={SAY().stopOf(name)} onClick={onClick}
      className={cn("text-muted-foreground hover:bg-tone-danger-bg hover:text-tone-danger-fg", className, TOUCH_ICON)}><Square aria-hidden /></Button>
  );
}

/** First line of an owned row: "claude-manager · This computer (port 5981)" (the page title, then the site without its path). */
export function ownedHead(s: Pick<BrowserSession, "title" | "url">): string {
  const place = cardPlace(s.url).split("/")[0] ?? "";
  const title = s.title?.trim();
  return title && place ? `${title} · ${place}` : liveTitle(s);
}

/** Meta line of an owned row: "robin's browser · QC batch 7 · 10:04 open" (whose it is, `call` when the name is known, the task, how long it is open). */
export function ownedMeta(s: Pick<BrowserSession, "startedBy" | "owner" | "attached" | "createdAt">, now: number, call?: string): string {
  const t = SAY();
  const yours = s.startedBy === "owner";
  const whose = yours ? t.yours : t.whose(call ?? s.owner.agent);
  const attached = s.attached ? t.attached(call ?? s.attached.agent) : "";
  return [whose, attached, yours ? "" : s.owner.task?.trim(), t.openFor(elapsedText(now - s.createdAt))].filter(Boolean).join(" · ");
}

/**
 * A browser we started: a live thumbnail in the page's shape (height-capped), "title · place", "who · task · time open",
 * the last step, then one row of actions: Watch, Take over and a Stop icon; when the text column is under 13rem,
 * Take over and Stop move into a "More actions" menu instead of wrapping.
 */
export function OwnedRow({ session: s, feed, connected, now, call, onStopped }: { session: BrowserSession; feed: BrowserFeed | null; connected: boolean; now: number; /** The call name of the manager that drives it. */ call?: string; onStopped: () => void }) {
  const name = `${browserName(s, call)} (${ownedHead(s)})`; // two browsers of one manager must not read the same beside Stop
  const needs = needsYouReason(s);
  const [asking, setAsking] = useState(false);
  const takeOver = () => { feed?.control(s.id, true); location.hash = watchHref(s.id); };
  const t = SAY();
  return (
    <li className="@container/brow min-w-0 p-2">
      <div className="flex min-w-0 gap-2 @max-[22.5rem]/brow:flex-col">
        <Thumb feed={feed} session={s} connected={connected} />
        <div className="@container/act flex min-w-0 flex-1 flex-col gap-1 text-xs">
          <p className="flex min-w-0 items-center gap-1.5 text-sm font-medium">
            <LiveDot tone={needs ? "warning" : "info"} label={needs ? t.waitsDot : t.openDot} />
            <Truncate className="min-w-0 flex-1">{ownedHead(s)}</Truncate>
          </p>
          {needs && <p className="line-clamp-2 break-words text-tone-warning-fg" title={needs}>{t.waitsBecause(needs)}</p>}
          <Truncate className="min-w-0 text-muted-foreground tabular-nums">{ownedMeta(s, now, call)}</Truncate>
          {s.lastAction && <Truncate className="min-w-0 text-fg-subtle">{t.last(lastStepText(s, now))}</Truncate>}
          {asking ? <StopConfirm id={s.id} name={name} onStopped={() => { setAsking(false); onStopped(); }} onCancel={() => setAsking(false)} /> : (
            <div className="mt-1 flex min-w-0 items-center gap-1.5">
              <a href={watchHref(s.id)} aria-label={t.watchOf(name)} className={cn(buttonVariants({ size: "sm" }), "focus-ring", TOUCH)}>{t.watch}</a>
              <Button size="sm" variant="secondary" className={cn(TOUCH, "@max-[13rem]/act:hidden")} aria-label={t.takeOverOf(name)} onClick={takeOver}>{t.takeOver}</Button>
              <StopIcon name={name} onClick={() => setAsking(true)} className="@max-[13rem]/act:hidden" />
              <span className="hidden @max-[13rem]/act:inline-flex">
                <Popover label={t.actionsOf(name)} align="end"
                  trigger={(p) => <Button size="icon-sm" variant="ghost" aria-label={t.moreOf(name)} className={TOUCH_ICON} {...p}><Ellipsis aria-hidden /></Button>}>
                  <div role="menu" className="flex w-56 flex-col py-1">
                    <button type="button" role="menuitem" className={MENU_ITEM} onClick={(e) => closeMenu(e, takeOver)}>{t.takeOver}</button>
                    <button type="button" role="menuitem" className={cn(MENU_ITEM, "border-t text-tone-danger-fg")} onClick={(e) => closeMenu(e, () => setAsking(true))}>{t.stop}</button>
                  </div>
                </Popover>
              </span>
            </div>
          )}
        </div>
      </div>
    </li>
  );
}

/** Meta line of a detected row: "Started outside claude-manager · seen 1:00". */
export const seenMeta = (b: Pick<SeenView, "starter" | "firstSeen">, now: number): string => SAY().seen(seenStartedText(b), elapsedText(now - b.firstSeen));

/**
 * A browser we only detected, laid out like OwnedRow: a read-only live thumbnail (page-shaped, height-capped) when it has a
 * debugging port, else a sentence saying why there is none; "title · place", "starter · seen time" (why it is never closed
 * on hover); then Take over (disabled) and a Stop icon in one row. Stop may be refused.
 */
export function SeenRow({ seen: b, now, onStopped, feed = null, connected = false }: { seen: SeenView; now: number; onStopped: () => void; feed?: BrowserFeed | null; connected?: boolean }) {
  const ref = useRef<HTMLLIElement>(null);
  const page = useSeenWatch(feed, b, ref);
  const t = SAY();
  const name = t.detected([page.title ? ownedHead({ title: page.title, url: page.url }) : "", seenStarterText(b)].filter(Boolean).join(", "));
  const watchable = seenCanWatch(b);
  const ratio = usePageRatio(feed, b.id, watchable);
  const [asking, setAsking] = useState(false);
  const meta = seenMeta(b, now);
  return (
    <li ref={ref} className="@container/brow min-w-0 p-2">
      <div className="flex min-w-0 gap-2 @max-[22.5rem]/brow:flex-col">
        {watchable && <div style={{ aspectRatio: ratio }} className={THUMB_BOX}><SeenPicture seen={b} feed={feed} connected={connected} page={page} className="relative size-full" /></div>}
        <div className="flex min-w-0 flex-1 flex-col gap-1 text-xs">
          <Truncate className="min-w-0 text-sm font-medium">{page.title ? ownedHead({ title: page.title, url: page.url }) : t.fallback}</Truncate>
          <p className="min-w-0 truncate text-muted-foreground tabular-nums" title={`${meta}. ${t.notOurs}`}>{meta}<span className="sr-only">. {t.notOurs}</span></p>
          {!watchable && <SeenPicture seen={b} feed={feed} connected={connected} page={page} />}
          {page.outside ? null : asking ? <StopConfirm id={b.id} name={name} onStopped={() => { setAsking(false); onStopped(); }} onCancel={() => setAsking(false)} /> : (
            <div className="mt-1 flex min-w-0 items-center gap-1.5">
              <Button size="sm" variant="secondary" className={TOUCH} disabled title={t.noTakeOver} aria-label={t.takeOverOf(name)}>{t.takeOver}</Button>
              <StopIcon name={name} onClick={() => setAsking(true)} />
            </div>
          )}
        </div>
      </div>
    </li>
  );
}

/**
 * The browser list: read now, then pushed over the dashboard socket (`bevent`: sessions, detected browsers, the scan's failure).
 * While the socket is down it is read every few seconds instead, only while the tab is visible. `fail` is the last read failure, `reload` tries again; `on` false reads nothing.
 */
export function useBrowserList(on = true) {
  const [list, setList] = useState<BrowserList | null>(null);
  const [fail, setFail] = useState<ReadFail | null>(null);
  const [okAt, setOkAt] = useState<number | null>(null);
  const [seenError, setSeenError] = useState<string | null>(null);
  const { feed, connected } = useBrowserFeed(undefined, on);
  const live = useRef(false);
  live.current = connected;
  const good = useCallback(() => { setFail(null); setOkAt(Date.now()); }, []);
  const load = useCallback(async () => {
    try {
      const body = await call<Partial<BrowserList>>("GET", SESSIONS);
      setList({ sessions: sessionsOf(body), seen: Array.isArray(body.seen) ? body.seen : [] });
      good();
    } catch (e) {
      setFail(failOf(e));
    }
  }, [good]);
  useEffect(() => {
    if (!on) return;
    void load();
    return startVisiblePoll(() => (live.current ? undefined : load()), BROWSER_POLL_MS);
  }, [load, on]);
  useEffect(() => {
    if (!feed) return;
    const stops = [
      feed.on("sessions", (sessions) => { setList((l) => ({ seen: [], ...l, sessions })); good(); }),
      feed.on("seen", (p) => { setList((l) => ({ sessions: [], ...l, seen: p.seen })); setSeenError(p.error); }),
    ];
    return () => stops.forEach((s) => s());
  }, [feed, good]);
  return { list, fail, okAt, seenError, reload: load, feed, connected };
}
export type BrowserListState = ReturnType<typeof useBrowserList>;

/** Previous and Next under a list of more than one page. */
function Pager({ page, last, onPage }: { page: number; last: number; onPage: (page: number) => void }) {
  const t = SAY();
  return (
    <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
      <Button size="icon-sm" variant="outline" className={TOUCH_ICON} aria-label={t.prev} disabled={page <= 1} onClick={() => onPage(page - 1)}><ChevronLeft aria-hidden /></Button>
      <span role="status" className="tabular-nums">{t.pageOf(page, last)}</span>
      <Button size="icon-sm" variant="outline" className={TOUCH_ICON} aria-label={t.next} disabled={page >= last} onClick={() => onPage(page + 1)}><ChevronRight aria-hidden /></Button>
    </div>
  );
}

/** Browsers as rows: the ones we started, then the ones we detected; `size` at a time, as pages (`paged`) or with Show more. */
function BrowserRows({ label, list, state: { feed, connected, reload }, nameOf, size, paged = false }: { label: string; list: BrowserList; state: BrowserListState; nameOf: ManagerNameOf; size: number; paged?: boolean }) {
  const now = useNow(SECOND_TICK_MS);
  const again = () => void reload();
  const rows = [...list.sessions.map((owned) => ({ owned })), ...list.seen.map((seen) => ({ seen }))];
  const grown = useShowMore(rows, { initial: size });
  const [page, setPage] = useState(1);
  const last = Math.max(1, Math.ceil(rows.length / size));
  const at = Math.min(page, last); // browsers closed under the open page
  const visible = paged ? rows.slice((at - 1) * size, at * size) : grown.visible;
  const call =(s: BrowserSession) => { const id = liveDriverId(s); return id ? nameOf(id) : undefined; };
  return (
    <>
      <ul aria-label={label} className="flex flex-col divide-y rounded-md border">
        {visible.map((r) => ("owned" in r
          ? <OwnedRow key={r.owned.id} session={r.owned} feed={feed} connected={connected} now={now} call={call(r.owned)} onStopped={again} />
          : <SeenRow key={r.seen.id} seen={r.seen} feed={feed} connected={connected} now={now} onStopped={again} />))}
      </ul>
      {paged ? last > 1 && <Pager page={at} last={last} onPage={setPage} /> : <ShowMore left={grown.left} onMore={grown.more} />}
    </>
  );
}

const SeenProblem = ({ text }: { text: string | null }) => (text ? <p className="text-xs text-muted-foreground">{SAY().outOfDate(text)}</p> : null);

/** The Browser card: every open browser, one page at a time; a waiting one first, then this chat's, then the rest. */
export function BrowserBody({ state, chat, nameOf = () => undefined }: { state: BrowserListState; chat?: string; nameOf?: ManagerNameOf }) {
  const { here, others } = splitBrowsers(state.list, chat);
  const all = { sessions: [...here, ...others.sessions], seen: others.seen };
  const t = SAY();
  return (
    <>
      <StaleNote what={t.stale} facts={state} onRetry={() => void state.reload()} />
      <SeenProblem text={state.seenError} />
      {openIn(all) > 0 ? <BrowserRows label={t.list} list={all} state={state} nameOf={nameOf} size={SHOW_MORE_WIDGET} paged /> : <NothingNow>{t.emptyTitle}</NothingNow>}
    </>
  );
}

export function useBrowserCard(on: boolean, chat: string | undefined): CardView {
  const state = useBrowserList(on);
  return browserCard(state, chat, useManagerNames(), on);
}

/** The Browser card: shows while any browser is open on this computer. */
export function browserCard(state: BrowserListState, chat: string | undefined, nameOf: ManagerNameOf, on: boolean): CardView {
  const count = state.fail ? undefined : browserCount(state.list);
  return {
    facts: { content: openIn(state.list) > 0, loading: on && !state.list && !state.fail, fail: state.fail, okAt: state.okAt },
    count,
    meta: browserMeta(state.list, count),
    body: <BrowserBody state={state} chat={chat} nameOf={nameOf} />,
  };
}

/** The expanded layer: every browser on this computer, with its own reading. */
export function BrowserPanelView({ state, nameOf = () => undefined }: { state: BrowserListState; nameOf?: ManagerNameOf }) {
  const { list } = state;
  const t = SAY();
  return (
    <div className="flex flex-col gap-2">
      <SeenProblem text={state.seenError} />
      {state.fail && <ReadError what={t.load} detail={state.fail.message} onRetry={() => void state.reload()} />}
      {!list && !state.fail && <Skeleton label={t.loading} rows={3} className="p-0" />}
      {list && list.sessions.length + list.seen.length === 0 && <EmptyState size="compact" icon={Globe} title={t.emptyTitle} line={t.emptyLine} />}
      {list && list.sessions.length + list.seen.length > 0 && <BrowserRows label={t.list}list={list} state={state} nameOf={nameOf} size={SHOW_MORE_PANEL} />}
    </div>
  );
}
export const BrowserPanel = () => <BrowserPanelView state={useBrowserList()} nameOf={useManagerNames()} />;
