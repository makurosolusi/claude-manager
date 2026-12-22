import { useEffect, useRef } from "react";
import { Globe, Power } from "lucide-react";
import { IconButton } from "@/components/ui/icon.button.tsx";
import { lastStepText } from "@/lib/browser.activity.ts";
import { BrowserCanvas } from "@/components/browser.canvas.tsx";
import { EmptyState } from "@/components/empty.state.tsx";
import { StatusPill } from "@/components/status.pill.tsx";
import { SkeletonBar } from "@/components/ui/skeleton.tsx";
import { Tooltip } from "@/components/ui/tooltip.tsx";
import { cn } from "@/lib/cn.ts";
import { Button } from "@/components/ui/button.tsx";
import { DriverName, type HistoryManager } from "@/components/browser.history.list.tsx";
import { elapsedText, liveTitle } from "@/lib/browser.card.ts";
import { askText } from "../../browser/browser.permissions.text.ts";
import { browserName, browserSummary,COPY_HINT, needsYouReason, profileLabel, stageMode, startedByText, statusOf, type BrowserSession, type ViewMode } from "@/lib/browser.view.ts";
import { liveDriver } from "@/lib/browser.who.ts";
import type { BrowserFeed } from "@/lib/use.browser.feed.ts";
import { useOnScreen } from "@/lib/use.browser.feed.hooks.ts";
import { cardPlace, SeenTile } from "@/components/browser.seen.tile.tsx";
import type { SeenView } from "../../server/browser.seen.hub.ts";

/** The page header line: browserSummary, with browsers started outside claude-manager counted as live and named, e.g. "2 live · 1 started outside". */
export function livePageSummary(sessions: Parameters<typeof browserSummary>[0], seen: number, profiles: number): string {
  const parts = browserSummary(sessions, profiles).split(" · ");
  if (seen > 0) parts.splice(0, 1, `${sessions.length + seen} live`, `${seen} started outside`);
  return parts.join(" · ");
}

/** Props of one grid tile. */
export interface BrowserTileProps {
  session: BrowserSession;
  feed: BrowserFeed | null;
  /** The stage for this session is open: the tile's subscription switches to full rate (no new stream). */
  staged: boolean;
  onOpen: (id: string) => void;
  /** Socket state for the status chip; defaults to the feed's own. */
  connected?: boolean;
  /** Epoch ms of this render: the status and "Last" read their ages from it. */
  now?: number;
  /** Asks to end the session (the page confirms first). */
  onEnd?: (s: BrowserSession) => void;
  /** The managers list: the driver's call name, animal and project come from it. */
  managers?: readonly HistoryManager[];
}

/** The end button's name: a browser the agent shares is ended, one of yours is closed. */
export const endLabel = (s: Pick<BrowserSession, "startedBy" | "attached" | "login">): string => (stageMode(s) === "shared" ? "End session" : "Close browser");

/**
 * Whether the tile watches and at which rate. One subscription serves tile and stage: opening or closing the stage only
 * switches its mode, so the server keeps the upstream stream instead of stopping and restarting it.
 */
export const tileWatch = (visible: boolean, staged: boolean): { watch: boolean; mode: ViewMode } => ({ watch: visible || staged, mode: staged ? "stage" : "thumb" });

/** One session in the grid: a live thumbnail, the page title and place, who drives it, its task, state and how long it has been open. Watches only while on screen. */
export function BrowserTile({ session: s, feed, staged, onOpen, connected, now = Date.now(), onEnd, managers = [] }: BrowserTileProps) {
  const ref = useRef<HTMLElement>(null);
  const visible = useOnScreen(ref);
  const { watch, mode } = tileWatch(visible, staged);
  useEffect(() => {
    if (!feed || !watch) return;
    return () => feed.unsubscribe(s.id);
  }, [feed, s.id, watch]);
  useEffect(() => {
    if (feed && watch) feed.subscribe(s.id, mode);
  }, [feed, s.id, watch, mode]);
  const status = statusOf(s, now);
  const needs = needsYouReason(s);
  const place = cardPlace(s.url);
  const title = s.title?.trim() || place || liveTitle(s);
  const driver = liveDriver(s, managers);
  const name = browserName(s, driver?.call);
  const takeOver = () => { feed?.control(s.id, true); onOpen(s.id); };
  return (
    <article ref={ref} aria-label={`${name}: ${title}`} className="flex min-w-0 flex-col gap-2 rounded-lg border bg-card p-3">
      <button type="button" onClick={() => onOpen(s.id)} aria-label={`Open ${name}`} className="group relative block aspect-video w-full overflow-hidden rounded-md border bg-muted outline-hidden focus-visible:ring-[3px] focus-visible:ring-ring/50">
        <BrowserCanvas feed={feed} id={s.id} connected={connected ?? feed?.connected ?? false} input={false} variant="thumb" label={`Live view of ${place || "the page"}`} placeholder={s.url ? "Waiting for a picture…" : "Page is blank"} />
      </button>
      <div className="flex min-w-0 flex-col">
        <p className="truncate text-sm font-semibold text-foreground" title={s.title || undefined}>{title}</p>
        <p className="truncate text-xs text-muted-foreground" title={s.url || undefined}>{place || "about:blank"}</p>
      </div>
      <div className="flex min-w-0 flex-wrap items-center gap-2 text-sm">
        {driver ? <DriverName driver={driver} className="min-w-0" /> : <span className="font-medium">You</span>}
        <span className="min-w-0 flex-1" />
        <StatusPill status={status} />
        <span className="text-xs text-muted-foreground tabular-nums" aria-label={`Open for ${elapsedText(now - s.createdAt)}`}>{elapsedText(now - s.createdAt)}</span>
      </div>
      {s.startedBy !== "owner" && <p className="line-clamp-2 text-sm text-foreground"><span className="sr-only">Task: </span>{s.owner.task ? `“${s.owner.task}”` : "No task given"}</p>}
      {s.lastAction && <p className="truncate text-xs text-fg-subtle" title={lastStepText(s, now)}>Last: {lastStepText(s, now)}</p>}
      {(needs || s.ask) && (
        <div role="alert" className="flex items-center gap-2 rounded-md border border-tone-warning-border bg-tone-warning-bg px-2 py-1.5">
          <p className="min-w-0 flex-1 text-xs font-medium text-tone-warning-fg">Needs you: {needs ?? askText(s.ask!.origin, s.ask!.wants)}</p>
          {s.ask
            ? <Button size="xs" onClick={() => onOpen(s.id)}>Answer</Button>
            : s.control === "owner"
            ? <Button size="xs" onClick={() => feed?.control(s.id, false)}>Hand over</Button>
            : <Button size="xs" onClick={takeOver}>Take over</Button>}
        </div>
      )}
      <div className="mt-auto flex flex-wrap items-center gap-2 border-t pt-2">
        <Tooltip content={s.clone ? COPY_HINT : `Profile ${s.profile}`}>
          <span className={cn("rounded-md border px-1.5 py-0.5 text-xs text-muted-foreground", s.clone && "border-dashed")}>{profileLabel(s)}</span>
        </Tooltip>
        <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">{startedByText(s, driver?.call)}</span>
        {!needs && stageMode(s) === "shared" && s.control !== "owner" && <Button size="xs" variant="secondary" onClick={takeOver} aria-label={`Take over ${name}`}>Take over</Button>}
        {onEnd && <IconButton label={`${endLabel(s)}: ${name}`} onClick={() => onEnd(s)} className="-my-1.5 -mr-1.5"><Power aria-hidden className="size-4" /></IconButton>}
      </div>
    </article>
  );
}

/** Props of the tile grid. */
export interface BrowserGridProps {
  sessions: BrowserSession[];
  /** Browsers started outside claude-manager: watch-only tiles after ours. */
  seen?: SeenView[];
  loading: boolean;
  feed: BrowserFeed | null;
  connected?: boolean;
  stageId: string | null;
  onOpen: (id: string) => void;
  /** Opens the New browser form. */
  onNew: () => void;
  now?: number;
  onEnd?: (s: BrowserSession) => void;
  managers?: readonly HistoryManager[];
}

const GRID = "grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3";
const SKELETON_CARDS = 3;

/** The tiles in a grid; before the first answer grey cards, with no sessions a New browser button. */
export function BrowserGrid({ sessions, seen = [], loading, feed, connected, stageId, onOpen, onNew, now, onEnd, managers }: BrowserGridProps) {
  if (sessions.length + seen.length > 0) {
    return (
      <div className={GRID}>
        {sessions.map((s) => <BrowserTile key={s.id} session={s} feed={feed} connected={connected} staged={s.id === stageId} onOpen={onOpen} now={now} onEnd={onEnd} managers={managers} />)}
        {seen.map((b) => <SeenTile key={b.id} seen={b} feed={feed} connected={connected ?? feed?.connected ?? false} now={now ?? Date.now()} />)}
      </div>
    );
  }
  if (loading) {
    return (
      <div role="status" aria-busy className={GRID}>
        <span className="sr-only">Loading browser sessions</span>
        {Array.from({ length: SKELETON_CARDS }, (_, i) => (
          <div key={i} className="flex flex-col gap-2 rounded-lg border p-3"><SkeletonBar className="aspect-video w-full" /><SkeletonBar className="h-4 w-2/3" /><SkeletonBar className="h-3 w-1/2" /></div>
        ))}
      </div>
    );
  }
  return <EmptyState icon={Globe} title="No browsers open" line="Start one yourself, or an agent opens one when it needs a web page." action={{ label: "New browser", onClick: onNew }} />;
}
