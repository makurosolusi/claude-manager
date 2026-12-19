import { useCallback, useEffect, useRef, useState, type ComponentProps } from "react";
import { Button } from "@/components/ui/button.tsx";
import { BrowserCanvas } from "@/components/browser.canvas.tsx";
import { DockCard } from "@/components/workspace.dock.cards.tsx";
import { cn } from "@/lib/cn.ts";
import { couldnt } from "@/lib/error.copy.ts";
import { lastStepText } from "@/lib/browser.activity.ts";
import { elapsedText, liveTitle } from "@/lib/browser.card.ts";
import { placeLabel } from "@/lib/browser.labels.ts";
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
const FOCUS = "outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring";
const TARGET = "max-sm:min-h-11";
const UNKNOWN_HINT = "Not started by claude-manager and no known starter. It is never closed automatically.";

/** What GET /api/browser/sessions answers: the sessions we started and the browsers we only detected. */
export interface BrowserList { sessions: BrowserSession[]; seen: SeenView[]; /** Most browsers at once on the server (its memory sets it); absent from an older server. */ cap?: number }

/** The header summary: how many browsers there are, "of <cap>" when the server told its cap. */
export const browserMeta = (count: number, cap?: number): string => (typeof cap === "number" ? `${count} of ${cap}` : String(count));

/** The detected browser's starter as text: the agent kind and folder, or "Unknown" (never closed automatically). */
export function seenStarterText(s: Pick<SeenView, "starter">): string {
  if (!s.starter) return "Unknown";
  const dir = s.starter.cwd?.split("/").filter(Boolean).pop();
  return [s.starter.agentType ?? "Agent", dir].filter(Boolean).join(" · ");
}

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
      <BrowserCanvas feed={feed} id={session.id} connected={connected} input={false} variant="thumb" label={`Live view of ${placeLabel(session.url) || "the page"}`} placeholder={session.url ? "Waiting…" : "Blank"} />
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
        <p className="truncate text-sm font-medium" title={s.title || undefined}>{liveTitle(s)}</p>
        <p className="truncate text-muted-foreground" title={s.url || undefined}>{placeLabel(s.url) || "about:blank"}</p>
        <p className="truncate text-muted-foreground">{startedByText(s)}</p>
        {s.startedBy !== "owner" && <p className="line-clamp-2 break-words">{s.owner.task ? `“${s.owner.task}”` : "No task given"}</p>}
        {s.lastAction && <p className="truncate text-fg-subtle">Last: {lastStepText(s, now)}</p>}
        <p className="text-muted-foreground tabular-nums">Open for {elapsedText(now - s.createdAt)}</p>
        <div className="flex flex-wrap items-center gap-2">
          <a href={watchHref(s.id)} aria-label={`Watch ${name}`} className={cn("inline-flex min-h-9 items-center rounded-md border px-3 hover:bg-accent/50", TARGET, FOCUS)}>Watch</a>
          <Button size="sm" variant="secondary" className={TARGET} aria-label={`Take over ${name}`} onClick={takeOver}>Take over</Button>
          <StopButton id={s.id} name={name} onStopped={onStopped} />
        </div>
      </div>
    </li>
  );
}

/** A browser we only detected: no thumbnail, a Detected chip, its starter (or Unknown), Take over disabled; Stop may be refused. */
export function SeenRow({ seen: b, now, onStopped }: { seen: SeenView; now: number; onStopped: () => void }) {
  const starter = seenStarterText(b);
  const name = `detected browser (${starter})`;
  return (
    <li className="flex min-w-0 flex-col gap-1 p-2 text-xs">
      <p className="flex flex-wrap items-center gap-1.5">
        <span className="text-sm font-medium">{b.starter ? "Browser" : "Unknown browser"}</span>
        <span title="Detected: this browser was not started through claude-manager." className="rounded-full border px-1.5 text-[11px] text-muted-foreground">Detected</span>
      </p>
      <p className="truncate text-muted-foreground" title={b.starter ? undefined : UNKNOWN_HINT}>Started by {starter}</p>
      <p className="text-muted-foreground tabular-nums">Seen for {elapsedText(now - b.firstSeen)}</p>
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="secondary" className={TARGET} disabled title="A detected browser cannot be taken over." aria-label={`Take over ${name}`}>Take over</Button>
        <StopButton id={b.id} name={name} onStopped={onStopped} />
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

/** What the Browser card shows: every browser we started and every one we detected. */
export function BrowserBody({ state: { list, error, seenError, reload, feed, connected } }: { state: BrowserListState }) {
  const now = useNow(SECOND_TICK_MS);
  const sessions = list?.sessions ?? [];
  const seen = list?.seen ?? [];
  const again = () => void reload();
  return (
    <div className="flex flex-col gap-2">
      {seenError && <p className="text-xs text-muted-foreground">Detected browsers may be out of date. {seenError}</p>}
      {error && (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-xs text-tone-danger-fg">
          {error}<Button size="sm" variant="outline" className="max-sm:h-11" onClick={again}>Try again</Button>
        </div>
      )}
      {!list && !error && <p role="status" className="text-xs text-muted-foreground">Loading…</p>}
      {list && sessions.length + seen.length === 0 && <p className="text-xs text-muted-foreground">No browsers open. When an agent opens one, it shows here.</p>}
      {list && sessions.length + seen.length > 0 && (
        <ul aria-label="Browsers" className="flex flex-col divide-y rounded-md border">
          {sessions.map((s) => <OwnedRow key={s.id} session={s} feed={feed} connected={connected} now={now} onStopped={again} />)}
          {seen.map((b) => <SeenRow key={b.id} seen={b} now={now} onStopped={again} />)}
        </ul>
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
  return <BrowserBody state={useBrowserList()} />;
}
