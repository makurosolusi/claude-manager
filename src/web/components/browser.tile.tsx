import { useEffect, useRef } from "react";
import { Globe, Power } from "lucide-react";
import { IconButton } from "@/components/ui/icon.button.tsx";
import { lastStepText } from "@/lib/browser.activity.ts";
import { BrowserCanvas } from "@/components/browser.canvas.tsx";
import { EmptyState } from "@/components/empty.state.tsx";
import { StatusPill } from "@/components/status.pill.tsx";
import { Tooltip } from "@/components/ui/tooltip.tsx";
import { cn } from "@/lib/cn.ts";
import { Button } from "@/components/ui/button.tsx";
import { browserName, COPY_HINT, needsYouReason, profileLabel, stageMode, startedByText, statusOf, whoOf, type BrowserSession, type ViewMode } from "@/lib/browser.view.ts";
import type { BrowserFeed } from "@/lib/use.browser.feed.ts";
import { useOnScreen } from "@/lib/use.browser.feed.hooks.ts";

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
}

/** The end button's name: a browser the agent shares is ended, one of yours is closed. */
export const endLabel = (s: Pick<BrowserSession, "startedBy" | "attached" | "login">): string => (stageMode(s) === "shared" ? "End session" : "Close browser");

/**
 * Whether the tile watches and at which rate. One subscription serves tile and stage: opening or closing the stage only
 * switches its mode, so the server keeps the upstream stream instead of stopping and restarting it.
 */
export const tileWatch = (visible: boolean, staged: boolean): { watch: boolean; mode: ViewMode } => ({ watch: visible || staged, mode: staged ? "stage" : "thumb" });

/** One session in the grid: a live thumbnail, who started it and who drives, on what, and where it is. Watches only while on screen. */
export function BrowserTile({ session: s, feed, staged, onOpen, connected, now = Date.now(), onEnd }: BrowserTileProps) {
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
  return (
    <article ref={ref} className="flex min-w-0 flex-col gap-2 rounded-lg border bg-card p-3">
      <button type="button" onClick={() => onOpen(s.id)} aria-label={`Open ${browserName(s)}`} className="group relative block aspect-video w-full overflow-hidden rounded-md border bg-muted outline-hidden focus-visible:ring-[3px] focus-visible:ring-ring/50">
        <BrowserCanvas feed={feed} id={s.id} connected={connected ?? feed?.connected ?? false} input={false} variant="thumb" label={`Live view of ${s.url || "the page"}`} placeholder={s.url ? "Waiting for a picture…" : "Page is blank"} />
      </button>
      <div className="flex flex-wrap items-center gap-2">
        <span className="rounded-md bg-muted px-1.5 py-0.5 text-xs font-medium">{whoOf(s)}</span>
        <StatusPill status={status} />
        <Tooltip content={s.clone ? COPY_HINT : `Profile ${s.profile}`}>
          <span className={cn("rounded-md border px-1.5 py-0.5 text-xs text-muted-foreground", s.clone && "border-dashed")}>{profileLabel(s)}</span>
        </Tooltip>
        <span className="min-w-0 flex-1" />
        {onEnd && <IconButton label={`${endLabel(s)}: ${browserName(s)}`} onClick={() => onEnd(s)} className="-my-1.5 -mr-1.5"><Power aria-hidden className="size-4" /></IconButton>}
      </div>
      {needs && (
        <div role="alert" className="flex items-center gap-2 rounded-md border border-tone-warning-border bg-tone-warning-bg px-2 py-1.5">
          <p className="min-w-0 flex-1 text-xs font-medium text-tone-warning-fg">Needs you: {needs}</p>
          {s.control === "owner"
            ? <Button size="xs" onClick={() => feed?.control(s.id, false)}>Hand over</Button>
            : <Button size="xs" onClick={() => { feed?.control(s.id, true); onOpen(s.id); }}>Take over</Button>}
        </div>
      )}
      <p className="text-xs text-muted-foreground">{startedByText(s)}</p>
      {s.startedBy !== "owner" && <p className="line-clamp-2 text-sm text-foreground">{s.owner.task || "No task given"}</p>}
      <p className="truncate text-xs text-muted-foreground" title={s.url}>{s.url || "about:blank"}</p>
      {s.lastAction && <p className="truncate text-xs text-fg-subtle" title={lastStepText(s, now)}>Last: {lastStepText(s, now)}</p>}
    </article>
  );
}

/** Props of the tile grid. */
export interface BrowserGridProps {
  sessions: BrowserSession[];
  loading: boolean;
  feed: BrowserFeed | null;
  connected?: boolean;
  stageId: string | null;
  onOpen: (id: string) => void;
  /** Opens the New browser form. */
  onNew: () => void;
  now?: number;
  onEnd?: (s: BrowserSession) => void;
}

/** The tiles in a grid; before the first answer a loading line, with no sessions a New browser button. */
export function BrowserGrid({ sessions, loading, feed, connected, stageId, onOpen, onNew, now, onEnd }: BrowserGridProps) {
  if (sessions.length > 0) {
    return (
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {sessions.map((s) => <BrowserTile key={s.id} session={s} feed={feed} connected={connected} staged={s.id === stageId} onOpen={onOpen} now={now} onEnd={onEnd} />)}
      </div>
    );
  }
  if (loading) return <p role="status" className="py-4 text-sm text-muted-foreground">Loading…</p>;
  return <EmptyState icon={Globe} title="No browsers open" line="Start one yourself, or an agent opens one when it needs a web page." action={{ label: "New browser", onClick: onNew }} />;
}
