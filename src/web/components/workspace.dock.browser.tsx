import { useCallback, useEffect, useRef, useState, type ComponentProps } from "react";
import { Ellipsis, Globe, Square } from "lucide-react";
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
import { DockCard } from "@/components/workspace.dock.cards.tsx";
import { cn } from "@/lib/cn.ts";
import { couldnt } from "@/lib/error.copy.ts";
import { lastStepText } from "@/lib/browser.activity.ts";
import { elapsedText, liveTitle } from "@/lib/browser.card.ts";
import { browserName, sessionsOf, startedByText, type BrowserSession } from "@/lib/browser.view.ts";
import { call, whyOf } from "@/lib/managers.client.ts";
import { SECOND_TICK_MS, useNow } from "@/lib/now.ts";
import { startVisiblePoll } from "@/lib/poll.visible.ts";
import type { BrowserFeed } from "@/lib/use.browser.feed.ts";
import { useBrowserFeed, useOnScreen } from "@/lib/use.browser.feed.hooks.ts";
import type { SeenView } from "../../server/browser.seen.hub.ts";

/** The list is read again this often while the tab is visible. */
export const BROWSER_POLL_MS = 5_000;
const SESSIONS = "/api/browser/sessions";
const TARGET = "max-sm:min-h-11";
/** Why a detected browser is left alone: on hover of its "Seen for" line, not repeated on every row. */
const NOT_OURS = "Not started here, so it is never closed automatically.";

/** What GET /api/browser/sessions answers: the sessions we started and the browsers we only detected. */
export interface BrowserList { sessions: BrowserSession[]; seen: SeenView[]; /** Most browsers at once on the server (its memory sets it); absent from an older server. */ cap?: number }

/** The header summary: "" when none are open, "2 open", and "2 open (max 5)" at or over the server's cap. */
export const browserMeta = (count: number, cap?: number): string => (count <= 0 ? "" : typeof cap === "number" && count >= cap ? `${count} open (max ${cap})` : `${count} open`);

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
      <BrowserCanvas feed={feed} id={session.id} connected={connected} input={false} variant="thumb" label={`Live view of ${cardPlace(session.url) || "the page"}`} placeholder={session.url ? "Waiting…" : "Blank"} />
    </div>
  );
}

/** Stops one browser (ours or detected); null when it worked, else the owner's words, e.g. a 409 refusal with the server's reason. */
export async function requestStop(id: string, name: string, send: typeof call = call): Promise<string | null> {
  try {
    await send("DELETE", `${SESSIONS}/${encodeURIComponent(id)}`);
    return null;
  } catch (e) {
    return couldnt(`stop ${name}`, whyOf(e));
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
  return (
    <div className="flex w-full flex-col gap-1.5">
      {error && <p role="alert" className="text-xs text-tone-danger-fg">{error}</p>}
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <span className="min-w-0 break-words">Stop {name}?</span>
        <Button size="sm" variant="destructive" className={TARGET} disabled={busy} onClick={() => void stop()}>{error ? "Try again" : "Stop"}</Button>
        <Button size="sm" variant="outline" className={TARGET} disabled={busy} onClick={onCancel}>Cancel</Button>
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
    <Button size="icon-sm" variant="ghost" title="Stop" aria-label={`Stop ${name}`} onClick={onClick}
      className={cn("text-muted-foreground hover:bg-tone-danger-bg hover:text-tone-danger-fg", className, TOUCH_ICON)}><Square aria-hidden /></Button>
  );
}

/** First line of an owned row: "claude-manager · This computer (port 5981)" (the page title, then the site without its path). */
export function ownedHead(s: Pick<BrowserSession, "title" | "url">): string {
  const place = cardPlace(s.url).split("/")[0] ?? "";
  const title = s.title?.trim();
  return title && place ? `${title} · ${place}` : liveTitle(s);
}

/** Meta line of an owned row: "manager · QC batch 7 · 10:04 open" (who started it, the task, how long it is open). */
export function ownedMeta(s: Pick<BrowserSession, "startedBy" | "owner" | "attached" | "createdAt">, now: number): string {
  const who = startedByText(s).replace(/^Started by /, "");
  return [who, s.startedBy === "owner" ? "" : s.owner.task?.trim(), `${elapsedText(now - s.createdAt)} open`].filter(Boolean).join(" · ");
}

/**
 * A browser we started: a live thumbnail in the page's shape (height-capped), "title · place", "who · task · time open",
 * the last step, then one row of actions: Watch, Take over and a Stop icon; when the text column is under 13rem,
 * Take over and Stop move into a "More actions" menu instead of wrapping.
 */
export function OwnedRow({ session: s, feed, connected, now, onStopped }: { session: BrowserSession; feed: BrowserFeed | null; connected: boolean; now: number; onStopped: () => void }) {
  const name = browserName(s);
  const [asking, setAsking] = useState(false);
  const takeOver = () => { feed?.control(s.id, true); location.hash = watchHref(s.id); };
  return (
    <li className="@container/brow min-w-0 p-2">
      <div className="flex min-w-0 gap-2 @max-[22.5rem]/brow:flex-col">
        <Thumb feed={feed} session={s} connected={connected} />
        <div className="@container/act flex min-w-0 flex-1 flex-col gap-1 text-xs">
          <p className="flex min-w-0 items-center gap-1.5 text-sm font-medium">
            <LiveDot label="Open" />
            <Truncate className="min-w-0 flex-1">{ownedHead(s)}</Truncate>
          </p>
          <Truncate className="min-w-0 text-muted-foreground tabular-nums">{ownedMeta(s, now)}</Truncate>
          {s.lastAction && <Truncate className="min-w-0 text-fg-subtle">{`Last: ${lastStepText(s, now)}`}</Truncate>}
          {asking ? <StopConfirm id={s.id} name={name} onStopped={() => { setAsking(false); onStopped(); }} onCancel={() => setAsking(false)} /> : (
            <div className="mt-1 flex min-w-0 items-center gap-1.5">
              <a href={watchHref(s.id)} aria-label={`Watch ${name}`} className={cn(buttonVariants({ size: "sm" }), "focus-ring", TOUCH)}>Watch</a>
              <Button size="sm" variant="secondary" className={cn(TOUCH, "@max-[13rem]/act:hidden")} aria-label={`Take over ${name}`} onClick={takeOver}>Take over</Button>
              <StopIcon name={name} onClick={() => setAsking(true)} className="@max-[13rem]/act:hidden" />
              <span className="hidden @max-[13rem]/act:inline-flex">
                <Popover label={`Actions for ${name}`} align="end"
                  trigger={(t) => <Button size="icon-sm" variant="ghost" aria-label={`More actions for ${name}`} className={TOUCH_ICON} {...t}><Ellipsis aria-hidden /></Button>}>
                  <div role="menu" className="flex w-56 flex-col py-1">
                    <button type="button" role="menuitem" className={MENU_ITEM} onClick={(e) => closeMenu(e, takeOver)}>Take over</button>
                    <button type="button" role="menuitem" className={cn(MENU_ITEM, "border-t text-tone-danger-fg")} onClick={(e) => closeMenu(e, () => setAsking(true))}>Stop</button>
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
export const seenMeta = (b: Pick<SeenView, "starter" | "firstSeen">, now: number): string => `${seenStartedText(b)} · seen ${elapsedText(now - b.firstSeen)}`;

/**
 * A browser we only detected, laid out like OwnedRow: a read-only live thumbnail (page-shaped, height-capped) when it has a
 * debugging port, else a sentence saying why there is none; "title · place", "starter · seen time" (why it is never closed
 * on hover); then Take over (disabled) and a Stop icon in one row. Stop may be refused.
 */
export function SeenRow({ seen: b, now, onStopped, feed = null, connected = false }: { seen: SeenView; now: number; onStopped: () => void; feed?: BrowserFeed | null; connected?: boolean }) {
  const name = `detected browser (${seenStarterText(b)})`;
  const ref = useRef<HTMLLIElement>(null);
  const page = useSeenWatch(feed, b, ref);
  const watchable = seenCanWatch(b);
  const ratio = usePageRatio(feed, b.id, watchable);
  const [asking, setAsking] = useState(false);
  const meta = seenMeta(b, now);
  return (
    <li ref={ref} className="@container/brow min-w-0 p-2">
      <div className="flex min-w-0 gap-2 @max-[22.5rem]/brow:flex-col">
        {watchable && <div style={{ aspectRatio: ratio }} className={THUMB_BOX}><SeenPicture seen={b} feed={feed} connected={connected} page={page} className="relative size-full" /></div>}
        <div className="flex min-w-0 flex-1 flex-col gap-1 text-xs">
          <Truncate className="min-w-0 text-sm font-medium">{page.title ? ownedHead({ title: page.title, url: page.url }) : "Browser"}</Truncate>
          <p className="min-w-0 truncate text-muted-foreground tabular-nums" title={`${meta}. ${NOT_OURS}`}>{meta}<span className="sr-only">. {NOT_OURS}</span></p>
          {!watchable && <SeenPicture seen={b} feed={feed} connected={connected} page={page} />}
          {page.outside ? null : asking ? <StopConfirm id={b.id} name={name} onStopped={() => { setAsking(false); onStopped(); }} onCancel={() => setAsking(false)} /> : (
            <div className="mt-1 flex min-w-0 items-center gap-1.5">
              <Button size="sm" variant="secondary" className={TOUCH} disabled title="A detected browser cannot be taken over." aria-label={`Take over ${name}`}>Take over</Button>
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
 * While the socket is down it is read every few seconds instead, only while the tab is visible. `error` is the last read failure, `reload` tries again.
 */
export function useBrowserList(dataVersion = 0) {
  const [list, setList] = useState<BrowserList | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [seenError, setSeenError] = useState<string | null>(null);
  const { feed, connected } = useBrowserFeed();
  const live = useRef(false);
  live.current = connected;
  const load = useCallback(async () => {
    try {
      const body = await call<Partial<BrowserList>>("GET", SESSIONS);
      setList({ sessions: sessionsOf(body), seen: Array.isArray(body.seen) ? body.seen : [], cap: typeof body.cap === "number" ? body.cap : undefined });
      setError(null);
    } catch (e) {
      setError(couldnt("load browsers", whyOf(e)));
    }
  }, []);
  useEffect(() => { void load(); }, [load, dataVersion]);
  useEffect(() => startVisiblePoll(() => (live.current ? undefined : load()), BROWSER_POLL_MS), [load]);
  useEffect(() => {
    if (!feed) return;
    const stops = [
      feed.on("sessions", (sessions) => { setList((l) => ({ seen: [], ...l, sessions })); setError(null); }),
      feed.on("seen", (p) => { setList((l) => ({ sessions: [], ...l, seen: p.seen, ...(p.cap !== null && { cap: p.cap }) })); setSeenError(p.error); }),
    ];
    return () => stops.forEach((s) => s());
  }, [feed]);
  return { list, error, seenError, reload: load, feed, connected };
}
export type BrowserListState = ReturnType<typeof useBrowserList>;

type BrowserRow = { owned: BrowserSession } | { seen: SeenView };

/** What the Browser card shows: the browsers we started, then the ones we detected, 5 at a time with "See all" (`panel`: 20, no "See all"). */
export function BrowserBody({ state: { list, error, seenError, reload, feed, connected }, panel = false }: { state: BrowserListState; panel?: boolean }) {
  const now = useNow(SECOND_TICK_MS);
  const rows: BrowserRow[] = [...(list?.sessions ?? []).map((owned) => ({ owned })), ...(list?.seen ?? []).map((seen) => ({ seen }))];
  const { visible, left, more } = useShowMore(rows, { initial: panel ? SHOW_MORE_PANEL : SHOW_MORE_WIDGET });
  const again = () => void reload();
  return (
    <div className="flex flex-col gap-2">
      {seenError && <p className="text-xs text-muted-foreground">Detected browsers may be out of date. {seenError}</p>}
      {error && (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-xs text-tone-danger-fg">
          {error}<Button size="sm" variant="outline" className="max-sm:h-11" onClick={again}>Try again</Button>
        </div>
      )}
      {!list && !error && <Skeleton label="Loading browsers" rows={3} className="p-0" />}
      {list && rows.length === 0 && (
        <EmptyState size="compact" icon={Globe} title="No browsers open" line="When an agent opens one, it shows here."
          action={panel ? undefined : { label: "Open Browser page", href: "#/browser" }} />
      )}
      {rows.length > 0 && (
        <>
          <ul aria-label="Browsers" className="flex flex-col divide-y rounded-md border">
            {visible.map((r) => ("owned" in r
              ? <OwnedRow key={r.owned.id} session={r.owned} feed={feed} connected={connected} now={now} onStopped={again} />
              : <SeenRow key={r.seen.id} seen={r.seen} feed={feed} connected={connected} now={now} onStopped={again} />))}
          </ul>
          <ShowMore left={left} onMore={more} seeAll={panel ? undefined : { href: "#/browser" }} />
        </>
      )}
    </div>
  );
}

/** The dock card: its header carries "N of 5" (detected browsers). */
export function BrowserCard(props: Omit<ComponentProps<typeof DockCard>, "title" | "meta" | "children">) {
  const state = useBrowserList();
  return <DockCard {...props} title="Browser" meta={browserMeta((state.list?.sessions.length ?? 0) + (state.list?.seen.length ?? 0), state.list?.cap)}><BrowserBody state={state} /></DockCard>;
}

/** The expanded layer: the same list, with its own reading. */
export function BrowserPanel() {
  return <BrowserBody state={useBrowserList()} panel />;
}
