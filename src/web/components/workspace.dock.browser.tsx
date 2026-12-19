import { useCallback, useEffect, useRef, useState, type ComponentProps } from "react";
import { Globe } from "lucide-react";
import { Button } from "@/components/ui/button.tsx";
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

/** The thumbnail of an owned session: subscribes only while on screen. */
function Thumb({ feed, session, connected }: { feed: BrowserFeed | null; session: BrowserSession; connected: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const visible = useOnScreen(ref);
  useEffect(() => {
    if (!feed || !visible) return;
    feed.subscribe(session.id, "thumb");
    return () => feed.unsubscribe(session.id);
  }, [feed, session.id, visible]);
  return (
    <div ref={ref} className="relative aspect-video w-24 shrink-0 overflow-hidden rounded-md border bg-muted max-sm:w-full">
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

/** Stop with an inline question; a refusal (409) shows its reason as the server wrote it. */
function StopButton({ id, name, onStopped }: { id: string; name: string; onStopped: () => void }) {
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const stop = async () => {
    setBusy(true);
    const failed = await requestStop(id, name);
    setBusy(false);
    setError(failed);
    if (!failed) {
      setAsking(false);
      onStopped();
    }
  };
  if (!asking) return <Button size="sm" variant="outline" className={TARGET} aria-label={`Stop ${name}`} onClick={() => setAsking(true)}>Stop</Button>;
  return (
    <div className="flex w-full flex-col gap-1.5">
      {error && <p role="alert" className="text-xs text-tone-danger-fg">{error}</p>}
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <span>Stop {name}?</span>
        <Button size="sm" variant="destructive" className={TARGET} disabled={busy} onClick={() => void stop()}>{error ? "Try again" : "Stop"}</Button>
        <Button size="sm" variant="outline" className={TARGET} disabled={busy} onClick={() => { setAsking(false); setError(null); }}>Cancel</Button>
      </div>
    </div>
  );
}

const watchHref = (id: string) => `#/browser?session=${encodeURIComponent(id)}`;

/** A browser we started: live thumbnail, title and place, who started it, the task, the last step and elapsed time; Watch, Take over, Stop. */
export function OwnedRow({ session: s, feed, connected, now, onStopped }: { session: BrowserSession; feed: BrowserFeed | null; connected: boolean; now: number; onStopped: () => void }) {
  const name = browserName(s);
  const takeOver = () => { feed?.control(s.id, true); location.hash = watchHref(s.id); };
  return (
    <li className="flex min-w-0 flex-col gap-2 p-2 sm:flex-row">
      <Thumb feed={feed} session={s} connected={connected} />
      <div className="flex min-w-0 flex-1 flex-col gap-1 text-xs">
        <p className="flex min-w-0 items-center gap-1.5 text-sm font-medium">
          <LiveDot label="Open" />
          <span className="min-w-0 truncate" title={s.title || undefined}>{s.title?.trim() || cardPlace(s.url) || liveTitle(s)}</span>
        </p>
        <p className="truncate text-muted-foreground" title={s.url || undefined}>{cardPlace(s.url) || "about:blank"}</p>
        <p className="truncate text-muted-foreground">{startedByText(s)}</p>
        {s.startedBy !== "owner" && <p className="line-clamp-2 break-words">{s.owner.task ? `“${s.owner.task}”` : "No task given"}</p>}
        {s.lastAction && <p className="truncate text-fg-subtle">Last: {lastStepText(s, now)}</p>}
        <p className="text-muted-foreground tabular-nums">Open for {elapsedText(now - s.createdAt)}</p>
        <div className="flex flex-wrap items-center gap-2">
          <a href={watchHref(s.id)} aria-label={`Watch ${name}`} className={cn("focus-ring inline-flex min-h-9 items-center rounded-md border px-3 hover:bg-accent/50", TARGET)}>Watch</a>
          <Button size="sm" variant="secondary" className={TARGET} aria-label={`Take over ${name}`} onClick={takeOver}>Take over</Button>
          <StopButton id={s.id} name={name} onStopped={onStopped} />
        </div>
      </div>
    </li>
  );
}

/**
 * A browser we only detected: a read-only live thumbnail with its page title and place when it has a debugging port,
 * else a sentence saying why there is none; its starter, Take over disabled; Stop may be refused.
 */
export function SeenRow({ seen: b, now, onStopped, feed = null, connected = false }: { seen: SeenView; now: number; onStopped: () => void; feed?: BrowserFeed | null; connected?: boolean }) {
  const starter = seenStarterText(b);
  const name = `detected browser (${starter})`;
  const ref = useRef<HTMLLIElement>(null);
  const page = useSeenWatch(feed, b, ref);
  const watchable = seenCanWatch(b);
  return (
    <li ref={ref} className="flex min-w-0 flex-col gap-2 p-2 sm:flex-row">
      {watchable && <SeenPicture seen={b} feed={feed} connected={connected} page={page} className="relative aspect-video w-24 shrink-0 overflow-hidden rounded-md border bg-muted max-sm:w-full" />}
      <div className="flex min-w-0 flex-1 flex-col gap-1 text-xs">
        <p className="min-w-0 truncate text-sm font-medium" title={page.title || undefined}>{page.title || "Browser"}</p>
        {page.url && <p className="min-w-0 truncate text-muted-foreground" title={page.url}>{cardPlace(page.url) || page.url}</p>}
        <p className="min-w-0 truncate text-muted-foreground" title={starter}>{seenStartedText(b)}</p>
        {!watchable && <SeenPicture seen={b} feed={feed} connected={connected} page={page} />}
        <p className="min-w-0 truncate text-muted-foreground tabular-nums" title={NOT_OURS}>Seen for {elapsedText(now - b.firstSeen)}<span className="sr-only">. {NOT_OURS}</span></p>
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="secondary" className={TARGET} disabled title="A detected browser cannot be taken over." aria-label={`Take over ${name}`}>Take over</Button>
          <StopButton id={b.id} name={name} onStopped={onStopped} />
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
