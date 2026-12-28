import { useEffect, useRef, useState } from "react";
import { CircleHelp, Ellipsis, Globe, History, TriangleAlert } from "lucide-react";
import { Mark } from "@/components/workspace.dock.marks.tsx";
import { openIn, unread, useBrowserList, type BrowserList, type BrowserListState } from "@/components/workspace.dock.browser.read.ts";
import { requestStop, STOP_SAY, StopConfirm, StopIcon } from "@/components/workspace.dock.browser.stop.tsx";
import { Button, buttonVariants } from "@/components/ui/button.tsx";
import { Popover } from "@/components/ui/popover.tsx";
import { Truncate } from "@/components/ui/truncate.tsx";
import { TAP, TAP_ROW } from "@/components/card.actions.tsx";
import { closeMenu } from "@/components/manager.session.menu.tsx";
import { MENU_ITEM } from "@/components/reminder.snooze.menu.tsx";
import { Skeleton } from "@/components/ui/skeleton.tsx";
import { EmptyState } from "@/components/empty.state.tsx";
import { ActMark } from "@/components/act.mark.tsx";
import { SHOW_MORE_PANEL, SHOW_MORE_WIDGET, ShowMore, useShowMore } from "@/components/show.more.tsx";
import { BrowserCanvas } from "@/components/browser.canvas.lazy.tsx";
import { tileWatch } from "@/components/browser.tile.tsx";
import { BrowserZoom, useZoom, ZoomTrigger } from "@/components/browser.zoom.tsx";
import { cardPlace, CloseThere, NoPicture, SeenPicture, seenCanWatch, seenStartedText, seenStarterText, useSeenWatch } from "@/components/browser.seen.tile.tsx";
import { useManagerNames, type ManagerNameOf } from "@/components/notes.author.tsx";
import { Pager, usePager } from "@/components/pager.tsx";
import { ReadError } from "@/components/read.error.tsx";
import { cardCount, NothingNow, StaleNote, type CardView } from "@/components/workspace.dock.cards.tsx";
import { cn } from "@/lib/cn.ts";
import { words } from "../../lang/lang.ts";
import { activityStatus, lastStepText } from "@/lib/browser.activity.ts";
import { TONE_CLASSES } from "@/lib/color.tokens.ts";
import { elapsedText, liveDriverId, liveTitle } from "@/lib/browser.card.ts";
import { browserName, waitsFor, type BrowserSession } from "@/lib/browser.view.ts";
import { useHeld } from "@/lib/held.use.ts";
import { SECOND_TICK_MS, useNow } from "@/lib/now.ts";
import type { BrowserFeed } from "@/lib/use.browser.feed.ts";
import { useOnScreen } from "@/lib/use.browser.feed.hooks.ts";
import { heldName } from "@/lib/workspace.dock.read.ts";
import { callNameOf } from "@/lib/manager.callname.ts";
import type { SeenView } from "../../server/browser.seen.hub.ts";

const SAY = words(
  {
    notOurs: "Not started here, so it is never closed automatically.",
    yours: "Your browser", whose: (name: string) => `${name}'s browser`, attached: (name: string) => `${name} attached`,
    one:"browser", many: "browsers", waits: (n: number) => (n === 1 ? "waits for you" : "wait for you"), open: "open", none: "None open",
    live: (place: string) => `Live view of ${place}`, page: "the page", waiting: "Waiting…", blank: "Blank",
    openFor: (age: string) => `${age} open`, waitsDot: "Waits for you", openDot: "Open", waitsBecause: (why: string) => `Waits for you: ${why}`, last: (step: string) => `Last: ${step}`,
    watchOf: (name: string) => `Watch ${name}`, watch: "Watch", answerOf: (name: string) => `Answer ${name}`, answer: "Answer", takeOverOf: (name: string) => `Take over ${name}`, takeOver: "Take over",
    actionsOf: (name: string) => `Actions for ${name}`, moreOf: (name: string) => `More actions for ${name}`,
    seen: (started: string, age: string) => `${started} · seen ${age}`, detected: (what: string) => `detected browser (${what})`, fallback: "Browser",
    noTakeOver: "A detected browser cannot be taken over.", outOfDate: (why: string) => `Detected browsers may be out of date. ${why}`,
    stale: "the browsers", list: "Browsers", unread: "Not checked yet", listed: (n: number) => (n === 1 ? "1 browser" : `${n} browsers`),
    load: "load browsers", loading: "Loading browsers", emptyTitle: "No browsers open", emptyLine: "When an agent opens one, it shows here.",
  },
  {
    notOurs: "Tidak dimulai dari sini, jadi tidak pernah ditutup otomatis.",
    yours: "Browser Anda", whose: (name) => `Browser ${name}`, attached: (name) => `dipakai ${name}`,
    one:"browser", many: "browser", waits: () => "menunggu Anda", open: "terbuka", none: "Tidak ada yang terbuka",
    live: (place) => `Tampilan langsung ${place}`, page: "halaman", waiting: "Menunggu…", blank: "Kosong",
    openFor: (age) => `terbuka ${age}`, waitsDot: "Menunggu Anda", openDot: "Terbuka", waitsBecause: (why) => `Menunggu Anda: ${why}`, last: (step) => `Terakhir: ${step}`,
    watchOf: (name) => `Tonton ${name}`, watch: "Tonton", answerOf: (name) => `Jawab ${name}`, answer: "Jawab", takeOverOf: (name) => `Ambil alih ${name}`, takeOver: "Ambil alih",
    actionsOf: (name) => `Aksi untuk ${name}`, moreOf: (name) => `Aksi lain untuk ${name}`,
    seen: (started, age) => `${started} · terlihat ${age}`, detected: (what) => `browser terdeteksi (${what})`, fallback: "Browser",
    noTakeOver: "Browser terdeteksi tidak bisa diambil alih.", outOfDate: (why) => `List browser terdeteksi mungkin sudah lama. ${why}`,
    stale: "browser", list: "Browser", unread: "Belum dicek", listed: (n) => `${n} browser`,
    load: "memuat browser", loading: "Memuat browser", emptyTitle: "Tidak ada browser terbuka", emptyLine: "Browser yang dibuka agent akan muncul di sini.",
  },
);

export { requestStop };

export { useBrowserList, type BrowserListState };

/** `here`: the browsers of this chat, and any that waits for the owner (those first). `others`: everything else open on this computer, listed after. */
export function splitBrowsers(list: BrowserList | null, chat: string | undefined): { here: BrowserSession[]; others: BrowserList } {
  const sessions = list?.sessions ?? [];
  const waits = sessions.filter((s) => waitsFor(s) !== null);
  const mine = sessions.filter((s) => !waits.includes(s) && !!chat && liveDriverId(s) === chat);
  return { here: [...waits, ...mine], others: { sessions: sessions.filter((s) => !waits.includes(s) && !mine.includes(s)), seen: list?.seen ?? [] } };
}

const waitingIn = (list: BrowserList) => list.sessions.filter((s) => waitsFor(s) !== null).length;

export const browserCount = (list: BrowserList | null) => cardCount(openIn(list), SAY().one, SAY().many, { warn: !!list && waitingIn(list) > 0 });

/** The closed card: "1 waits for you · 2 open". */
export function browserMeta(list: BrowserList | null): string {
  const waits = list ? waitingIn(list) : 0;
  const open = openIn(list) - waits;
  const t = SAY();
  return [waits ? `${waits} ${t.waits(waits)}` : "", open ? `${open} ${t.open}` : ""].filter(Boolean).join(" · ") || t.none;
}

export { seenStarterText };

const NBSP = " ";

/** Page shape before the first frame: a desktop page. */
const DEFAULT_RATIO = "16 / 10";

/**
 * A row's thumbnail box: the page's shape up to a height cap, cropped from the top, so a phone-shaped page stays short;
 * beside the text, and full width on top when the row (`@container/brow`) is under 22.5rem.
 */
const THUMB_BOX = "relative max-h-40 w-32 shrink-0 self-start overflow-hidden rounded-md bg-muted @max-[22.5rem]/brow:max-h-[140px] @max-[22.5rem]/brow:w-full";

/** The page's shape ("w / h") from the session's frames while `on`, held so the row is as tall when it is drawn again; a desktop shape until the first frame. */
function usePageRatio(feed: BrowserFeed | null, id: string, on: boolean): string {
  const { data, hold } = useHeld<string>(heldName("ui:browser.shape", id));
  useEffect(() => {
    if (!feed || !on) return;
    return feed.on("frame", (f) => { if (f.id === id && f.w > 0 && f.h > 0) hold(`${f.w} / ${f.h}`); });
  }, [feed, id, on, hold]);
  return data ?? DEFAULT_RATIO;
}

/** The thumbnail of an owned session: subscribes only while on screen or shown large. */
function Thumb({ feed, session, connected }: { feed: BrowserFeed | null; session: BrowserSession; connected: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const zoom = useZoom();
  const visible = useOnScreen(ref);
  const { watch, mode } = tileWatch(visible, zoom.open);
  const ratio = usePageRatio(feed, session.id, watch);
  useEffect(() => {
    if (!feed || !watch) return;
    return () => feed.unsubscribe(session.id);
  }, [feed, session.id, watch]);
  useEffect(() => {
    if (feed && watch) feed.subscribe(session.id, mode);
  }, [feed, session.id, watch, mode]);
  const place = cardPlace(session.url);
  const label = SAY().live(place || SAY().page);
  const placeholder = session.url ? SAY().waiting : SAY().blank;
  return (
    <div ref={ref} style={{ aspectRatio: ratio }} className={THUMB_BOX}>
      <ZoomTrigger zoom={zoom} site={place.split("/")[0] || session.title || ""}>
        <BrowserCanvas feed={feed} id={session.id} connected={connected} input={false} variant="thumb" label={label} placeholder={placeholder} />
      </ZoomTrigger>
      {zoom.open && <BrowserZoom feed={feed} id={session.id} connected={connected} title={liveTitle(session)} place={place} label={label} placeholder={placeholder} watch={watchHref(session.id)} opener={zoom.opener} onClose={zoom.close} />}
    </div>
  );
}

const watchHref = (id: string) => `#/browser?session=${encodeURIComponent(id)}`;

/** `restored`: the row is from before a reload, so the dot does not say that it is open now. */
function RowMark({ session, now, needs, restored }: { session: BrowserSession; now: number; needs: boolean; restored: boolean }) {
  const size = "size-3.5 shrink-0";
  return (
    <span className="inline-flex shrink-0">
      {restored ? <Globe aria-hidden className={cn(size, "text-muted-foreground")} />
        : needs ? <CircleHelp aria-hidden className={cn(size, TONE_CLASSES.warning.text)} />
        : activityStatus(session, now).key === "working" ? <ActMark act="web" />
        : <Globe aria-hidden className={cn(size, "text-muted-foreground")} />}
      <span className="sr-only">{restored ? SAY().unread : needs ? SAY().waitsDot : SAY().openDot}</span>
    </span>
  );
}

/** This chat's picture inside Working now: the first of its browsers (a waiting one first), drawn from the reading the Browser card already has. */
export function HerePicture({ list: { list, feed, connected, restored }, chat }: { list: Pick<BrowserListState, "list" | "feed" | "connected" | "restored">; chat?: string }) {
  const now = useNow(SECOND_TICK_MS);
  const s = splitBrowsers(list, chat).here[0];
  if (!s) return null;
  const needs = waitsFor(s)?.text;
  const t = SAY();
  return (
    <div className="@container/brow min-w-0">
      <div className="flex min-w-0 gap-2 @max-[22.5rem]/brow:flex-col">
        <Thumb key={s.id} feed={restored ? null : feed} session={s} connected={connected} />
        <div className="flex min-w-0 flex-1 flex-col gap-1 text-xs">
          <p className="flex min-w-0 items-center gap-1.5">
            <RowMark session={s} now={now} needs={!!needs} restored={restored} />
            <a href={watchHref(s.id)} aria-label={t.watchOf(ownedHead(s))} className={cn("focus-ring min-w-0 flex-1 rounded-sm hover:underline", TAP)}><Truncate>{ownedHead(s)}</Truncate></a>
          </p>
          {needs && <p className="line-clamp-2 break-words text-tone-warning-fg" title={needs}>{t.waitsBecause(needs)}</p>}
        </div>
      </div>
    </div>
  );
}

/** First line of an owned row: "claude-manager · This computer (port 5981)" (the page title, then the site without its path). */
export function ownedHead(s: Pick<BrowserSession, "title" | "url">): string {
  const place = cardPlace(s.url).split("/")[0] ?? "";
  const title = s.title?.trim();
  return title && place ? `${title} · ${place}` : liveTitle(s);
}

/** Meta line of an owned row: "robin's browser · QC batch 7 · 10:04 open" (whose it is, `call` when the name is known, the task, how long it is open; not the last when `now` is null). */
export function ownedMeta(s: Pick<BrowserSession, "startedBy" | "owner" | "attached" | "createdAt">, now: number | null, call?: string): string {
  const t = SAY();
  const yours = s.startedBy === "owner";
  const whose = yours ? t.yours : t.whose(call ?? callNameOf({ agent: s.owner.agent }));
  const attached = s.attached ? t.attached(call ?? callNameOf({ agent: s.attached.agent })) : "";
  return [whose, attached, yours ? "" : s.owner.task?.trim(), now === null ? "" : t.openFor(elapsedText(now - s.createdAt))].filter(Boolean).join(" · ");
}

/**
 * A browser we started: a live thumbnail in the page's shape (height-capped), "title · place", "who · task · time open",
 * the last step, then one row of actions: Watch, Take over and a Stop icon; when the text column is under 13rem,
 * Take over and Stop move into a "More actions" menu instead of wrapping. `restored` (from before a reload): as tall, but it
 * says nothing about now and only Watch can be pressed.
 */
export function OwnedRow({ session: s, feed, connected, now, call, onStopped, restored = false }: { session: BrowserSession; feed: BrowserFeed | null; connected: boolean; now: number; /** The call name of the manager that drives it. */ call?: string; onStopped: () => void; restored?: boolean }) {
  const name = `${browserName(s, call)} (${ownedHead(s)})`; // two browsers of one manager must not read the same beside Stop
  const wait = waitsFor(s);
  const needs = wait?.text;
  const answers = wait !== null && wait.kind !== "attention"; // a Yes or No stands in the live view
  const [asking, setAsking] = useState(false);
  const takeOver = () => { feed?.control(s.id, true); location.hash = watchHref(s.id); };
  const t = SAY();
  return (
    <li className="@container/brow min-w-0 p-2">
      <div className="flex min-w-0 gap-2 @max-[22.5rem]/brow:flex-col">
        <Thumb feed={feed} session={s} connected={connected} />
        <div className="@container/act flex min-w-0 flex-1 flex-col gap-1 text-xs">
          <p className="flex min-w-0 items-center gap-1.5 text-sm font-medium">
            <RowMark session={s} now={now} needs={!!needs} restored={restored} />
            <Truncate className="min-w-0 flex-1">{ownedHead(s)}</Truncate>
          </p>
          {needs && <p className="line-clamp-2 break-words text-tone-warning-fg" title={needs}>{t.waitsBecause(needs)}</p>}
          <Truncate className="min-w-0 text-muted-foreground tabular-nums">{ownedMeta(s, restored ? null : now, call)}</Truncate>
          {s.lastAction && <span className="flex min-w-0 items-center text-fg-subtle">{!restored && <Mark icon={History} />}<Truncate className="min-w-0">{restored ? NBSP : t.last(lastStepText(s, now))}</Truncate></span>}
          {asking ? <StopConfirm id={s.id} name={name} onStopped={() => { setAsking(false); onStopped(); }} onCancel={() => setAsking(false)} /> : (
            <div className={cn("mt-1 flex min-w-0 items-center gap-1.5", TAP_ROW)}>
              <a href={watchHref(s.id)} aria-label={answers ? t.answerOf(name) : t.watchOf(name)} className={cn(buttonVariants({ size: "xs" }), "focus-ring", TAP)}>{answers ? t.answer : t.watch}</a>
              <Button size="xs" variant="ghost" className={cn(TAP, "@max-[13rem]/act:hidden")} aria-label={t.takeOverOf(name)} disabled={restored} onClick={takeOver}>{t.takeOver}</Button>
              <StopIcon name={name} disabled={restored} onClick={() => setAsking(true)} className="@max-[13rem]/act:hidden" />
              <span className="hidden @max-[13rem]/act:inline-flex">
                <Popover label={t.actionsOf(name)} align="end"
                  trigger={(p) => <Button size="icon-xs" variant="ghost" aria-label={t.moreOf(name)} disabled={restored} className={TAP} {...p}><Ellipsis aria-hidden /></Button>}>
                  <div role="menu" className="flex w-56 flex-col py-1">
                    <button type="button" role="menuitem" className={MENU_ITEM} onClick={(e) => closeMenu(e, takeOver)}>{t.takeOver}</button>
                    <button type="button" role="menuitem" className={cn(MENU_ITEM, "border-t text-tone-danger-fg")} onClick={(e) => closeMenu(e, () => setAsking(true))}>{STOP_SAY().stop}</button>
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
export const seenMeta = (b: Pick<SeenView, "starter" | "copy" | "firstSeen">, now: number): string => SAY().seen(seenStartedText(b), elapsedText(now - b.firstSeen));

/**
 * A browser we only detected, laid out like OwnedRow: a read-only live thumbnail (page-shaped, height-capped) when it has a
 * debugging port, else a sentence saying why there is none; "title · place", "starter · seen time" (why it is never closed
 * on hover); then Take over (disabled, only beside a picture) and a Stop icon in one row, or a line saying it can only be
 * closed where it was opened. Stop may still be refused.
 */
export function SeenRow({ seen: b, now, onStopped, feed = null, connected = false, restored = false }: { seen: SeenView; now: number; onStopped: () => void; feed?: BrowserFeed | null; connected?: boolean; restored?: boolean }) {
  const ref = useRef<HTMLLIElement>(null);
  const zoom = useZoom();
  const page = useSeenWatch(feed, b, ref, zoom.open);
  const t = SAY();
  const name = t.detected([page.title ? ownedHead({ title: page.title, url: page.url }) : "", seenStarterText(b)].filter(Boolean).join(", "));
  const watchable = seenCanWatch(b);
  const ratio = usePageRatio(feed, b.id, watchable);
  const [asking, setAsking] = useState(false);
  const meta = seenMeta(b, now);
  return (
    <li ref={ref} className="@container/brow min-w-0 p-2">
      <div className="flex min-w-0 gap-2 @max-[22.5rem]/brow:flex-col">
        {watchable && <div style={{ aspectRatio: ratio }} className={page.outside ? "hidden" : THUMB_BOX}><SeenPicture seen={b} feed={feed} connected={connected} page={page} zoom={zoom} className="relative size-full" /></div>}
        <div className="flex min-w-0 flex-1 flex-col gap-1 text-xs">
          <span className="flex min-w-0 items-center">{!page.title && !b.program && <Mark icon={Globe} />}<Truncate className="min-w-0 text-sm font-medium">{page.title ? ownedHead({ title: page.title, url: page.url }) : (b.program ?? t.fallback)}</Truncate></span>
          <p className="line-clamp-3 min-w-0 break-words text-muted-foreground tabular-nums" title={`${meta}. ${t.notOurs}`}>{meta}<span className="sr-only">. {t.notOurs}</span></p>
          <NoPicture seen={b} page={page} />
          {asking ? <StopConfirm id={b.id} name={name} onStopped={() => { setAsking(false); onStopped(); }} onCancel={() => setAsking(false)} /> : (
            <div className={cn("mt-1 flex min-w-0 items-center gap-1.5", TAP_ROW)}>
              {!page.outside && <Button size="xs" variant="secondary" className={TAP} disabled title={t.noTakeOver} aria-label={t.takeOverOf(name)}>{t.takeOver}</Button>}
              {b.canStop !== false && <StopIcon name={name} disabled={restored} onClick={() => setAsking(true)} />}
            </div>
          )}
          <CloseThere seen={b} />
        </div>
      </div>
    </li>
  );
}

/** Browsers as rows: the ones we started, then the ones we detected; `size` at a time, as pages (`paged`) or with Show more. */
function BrowserRows({ label, list, state: { feed: live, connected, reload, restored }, nameOf, size, paged = false }: { label: string; list: BrowserList; state: BrowserListState; nameOf: ManagerNameOf; size: number; paged?: boolean }) {
  const feed = restored ? null : live;
  const now = useNow(SECOND_TICK_MS);
  const again = () => void reload();
  const rows = [...list.sessions.map((owned) => ({ owned })), ...list.seen.map((seen) => ({ seen }))];
  const grown = useShowMore(rows, { initial: size });
  const pages = usePager(rows, size);
  const { visible } = paged ? pages : grown;
  const call =(s: BrowserSession) => { const id = liveDriverId(s); return id ? nameOf(id) : undefined; };
  return (
    <>
      <ul aria-label={label} className="flex flex-col gap-1.5 [&>li]:rounded-md [&>li]:bg-foreground/[0.04]">
        {visible.map((r) => ("owned" in r
          ? <OwnedRow key={r.owned.id} session={r.owned} feed={feed} connected={connected} now={now} call={call(r.owned)} onStopped={again} restored={restored} />
          : <SeenRow key={r.seen.id} seen={r.seen} feed={feed} connected={connected} now={now} onStopped={again} restored={restored} />))}
      </ul>
      {paged ? <Pager {...pages.pager} label={label} /> : <ShowMore left={grown.left} onMore={grown.more} />}
    </>
  );
}

const SeenProblem = ({ text }: { text: string | null }) => (text ? <p className="text-xs text-muted-foreground"><Mark icon={TriangleAlert} />{SAY().outOfDate(text)}</p> : null);

/** The Browser card: every open browser, one page at a time; a waiting one first, then this chat's, then the rest. */
export function BrowserBody({ state, chat, nameOf = () => undefined }: { state: BrowserListState; chat?: string; nameOf?: ManagerNameOf }) {
  const { here, others } = splitBrowsers(state.list, chat);
  const all = { sessions: [...here, ...others.sessions], seen: others.seen };
  const t = SAY();
  return (
    <>
      <StaleNote what={t.stale} facts={state} onRetry={() => void state.reload()} />
      <SeenProblem text={state.seenError} />
      {openIn(all) > 0 ? <BrowserRows label={t.list} list={all} state={state} nameOf={nameOf} size={SHOW_MORE_WIDGET} paged /> : <NothingNow mark={unread(state) ? <Mark icon={CircleHelp} /> : undefined}>{unread(state) ? t.unread : t.emptyTitle}</NothingNow>}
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
  const nothing = unread(state);
  return {
    facts: { content: openIn(state.list) > 0, loading: on && nothing && !state.fail, fail: state.fail, okAt: state.okAt },
    count,
    meta: nothing ? SAY().unread : state.restored ? SAY().listed(openIn(state.list)) : browserMeta(state.list),
    unread: SAY().unread,
    body: <BrowserBody state={state} chat={chat} nameOf={nameOf} />,
  };
}

/** The expanded layer: every browser on this computer, with its own reading. */
export function BrowserPanelView({ state, nameOf = () => undefined }: { state: BrowserListState; nameOf?: ManagerNameOf }) {
  const { list } = state;
  const nothing = unread(state);
  const t = SAY();
  return (
    <div className="flex flex-col gap-2">
      <SeenProblem text={state.seenError} />
      {state.fail && <ReadError what={t.load} detail={state.fail.message} onRetry={() => void state.reload()} />}
      {nothing && !state.fail && <Skeleton label={t.loading} rows={3} className="p-0" />}
      {!nothing && openIn(list) === 0 && <EmptyState size="compact" icon={Globe} title={t.emptyTitle} line={t.emptyLine} />}
      {list && openIn(list) > 0 &&<BrowserRows label={t.list}list={list} state={state} nameOf={nameOf} size={SHOW_MORE_PANEL} />}
    </div>
  );
}
export const BrowserPanel = () => <BrowserPanelView state={useBrowserList()} nameOf={useManagerNames()} />;
