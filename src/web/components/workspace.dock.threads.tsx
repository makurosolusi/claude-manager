import { useCallback, useEffect, useState } from "react";
import { MessagesSquare } from "lucide-react";
import { Button } from "@/components/ui/button.tsx";
import { EmptyState } from "@/components/empty.state.tsx";
import { SHOW_MORE_PANEL, SHOW_MORE_WIDGET, ShowMore, useShowMore } from "@/components/show.more.tsx";
import { cn } from "@/lib/cn.ts";
import { couldnt } from "@/lib/error.copy.ts";
import { LOOP_STOP } from "@/lib/inbox.thread.view.ts";
import { fetchReview } from "@/lib/messages.client.ts";
import { fetchThread, fetchThreads, postToThread, type PeerThread, type PeerThreadView } from "@/lib/peers.client.ts";
import { startVisiblePoll } from "@/lib/poll.visible.ts";
import { inboxPartHref } from "@/lib/shell.routes.ts";

/** The card is read again this often while the tab is visible. */
export const THREADS_POLL_MS = 15_000;
/** A thread between managers: the list entry plus who talks to whom and where they live. Pair and title come from other devices: text only. */
export type ManagerThread = PeerThread & { scope?: "device" | "project"; pair?: string };
/** The label the server gives the owner's own post. */
const OWNER_LABEL = "this device's owner";
const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));
const FOCUS = "outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring";

/** "Another computer" or "Another project", by where the thread's managers live. */
export const scopeText = (t: Pick<ManagerThread, "scope">): string => (t.scope === "device" ? "Another computer" : "Another project");

/** The server's "bot@Office Mac ⇄ alpha" as plain words: "bot on Office Mac and alpha"; the device shows only for another computer. */
export const pairText = (pair: string): string =>
  pair.split(" ⇄ ").map((m) => { const at = m.indexOf("@"); return at > 0 ? `${m.slice(0, at)} on ${m.slice(at + 1)}` : m; }).join(" and ");

/** The rows: one per thread, "kambing ⇄ rusa@office" with its scope chip, an unread dot and Paused; 5 at a time, then "See all" in the Inbox. */
export function ThreadRows({ threads, openId, onOpen, panel = false }: { threads: readonly ManagerThread[]; openId: string | null; onOpen: (id: string) => void; panel?: boolean }) {
  const { visible, left, more } = useShowMore(threads, { initial: panel ? SHOW_MORE_PANEL : SHOW_MORE_WIDGET });
  return (
    <>
      <ul aria-label="Manager chats" className="flex flex-col divide-y rounded-md border">
        {visible.map((t) => (
          <li key={t.id} className="min-w-0">
            <button type="button" aria-expanded={openId === t.id} onClick={() => onOpen(t.id)}
              className={cn("flex min-h-9 w-full min-w-0 max-w-full flex-col items-start gap-0.5 overflow-hidden px-2 py-1.5 text-left text-xs hover:bg-accent/50 max-sm:min-h-11", FOCUS)}>
              <span className="flex w-full min-w-0 items-center gap-1.5">
                {t.unread > 0 && <span role="img" aria-label={`${t.unread} unread`} className="size-2 shrink-0 rounded-full bg-primary" />}
                <span className={cn("min-w-0 truncate", t.unread > 0 && "font-semibold")}>{t.pair ? pairText(t.pair) : t.title || "(no title)"}</span>
              </span>
              <span className="flex w-full min-w-0 flex-wrap gap-1 text-[11px] text-muted-foreground">
                <span className="rounded-full border px-1.5">{scopeText(t)}</span>
                {t.paused && <span className="rounded-full border border-tone-warning-border px-1.5">{`Paused after ${LOOP_STOP} messages`}</span>}
                {t.pair && t.title && <span className="w-full min-w-0 truncate">{t.title}</span>}
              </span>
            </button>
          </li>
        ))}
      </ul>
      {left > 0 && <ShowMore left={left} onMore={more} seeAll={panel ? undefined : { href: "#/inbox?show=managers" }} />}
    </>
  );
}

/** One thread's messages as plain text; the owner's own posts carry an Owner chip. */
export function ThreadMessages({ view }: { view: PeerThreadView }) {
  if (view.messages.length === 0) return <p className="text-xs text-muted-foreground">Nothing was said yet.</p>;
  return (
    <ol aria-label="Messages" className="flex max-h-64 flex-col gap-1.5 overflow-y-auto">
      {view.messages.map((m) => (
        <li key={m.id} className="min-w-0 rounded-md bg-muted/40 px-2 py-1 text-xs">
          <span className="flex items-center gap-1 text-[11px] text-muted-foreground">
            {m.label === OWNER_LABEL ? <span className="rounded-full bg-primary px-1.5 text-primary-foreground">Owner</span> : <span className="min-w-0 truncate">{m.label}</span>}
          </span>
          <span className="whitespace-pre-wrap break-words">{m.text}</span>
        </li>
      ))}
    </ol>
  );
}

/** The thread with a "Post as Owner" composer. */
function OpenThread({ id, onPosted }: { id: string; onPosted: () => void }) {
  const [view, setView] = useState<PeerThreadView | null>(null);
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => fetchThread(id).then((v) => { setView(v); setError(null); }, (e: unknown) => setError(couldnt("open this chat", msg(e)))), [id]);
  useEffect(() => { void load(); }, [load]);
  const post = async () => {
    setBusy(true);
    try {
      await postToThread(id, text.trim());
      setText("");
      await load();
      onPosted();
    } catch (e) {
      setError(couldnt("post", msg(e)));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex flex-col gap-2 rounded-md border p-2">
      {error && <p role="alert" className="text-xs text-tone-danger-fg">{error}</p>}
      {view ? <ThreadMessages view={view} /> : !error && <p role="status" className="text-xs text-muted-foreground">Loading…</p>}
      <textarea aria-label="Post as Owner" rows={2} value={text} onChange={(e) => setText(e.target.value)} placeholder="Say something in this chat"
        className={cn("w-full resize-none rounded-md border bg-background px-2 py-1 text-xs max-sm:min-h-11", FOCUS)} />
      <Button size="sm" className="self-end max-sm:h-11" disabled={busy || !text.trim()} onClick={() => void post()}>Post as Owner</Button>
    </div>
  );
}

/** What the Manager chats card shows: the threads between managers, and how many friends' messages wait for review. */
export function ThreadsBody({ dataVersion = 0, panel = false }: { dataVersion?: number; panel?: boolean }) {
  const [threads, setThreads] = useState<ManagerThread[] | null>(null);
  const [inReview, setInReview] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const load = useCallback(async () => {
    try {
      const [list, review] = await Promise.all([fetchThreads(), fetchReview().catch(() => null)]);
      setThreads(list.threads as ManagerThread[]);
      setInReview(review?.items.length ?? 0);
      setError(null);
    } catch (e) {
      setError(couldnt("load manager chats", msg(e)));
    }
  }, []);
  useEffect(() => { void load(); }, [load, dataVersion]);
  useEffect(() => startVisiblePoll(load, THREADS_POLL_MS), [load]);
  return (
    <div className="flex flex-col gap-2">
      {error && (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-xs text-tone-danger-fg">
          {error}<Button size="sm" variant="outline" className="max-sm:h-11" onClick={() => void load()}>Try again</Button>
        </div>
      )}
      {inReview > 0 && (
        <a href={inboxPartHref("/messages")} className={cn("flex min-h-9 min-w-0 items-center rounded-md border border-tone-warning-border px-2 py-1 text-xs max-sm:min-h-11", FOCUS)}>
          {inReview === 1 ? "1 message from a friend waits for you. Review it" : `${inReview} messages from friends wait for you. Review them`}
        </a>
      )}
      {!threads && !error && <p role="status" className="text-xs text-muted-foreground">Loading…</p>}
      {threads?.length === 0 && (
        <EmptyState size="compact" icon={MessagesSquare} title="No manager chats yet"
          line="They appear when a manager writes to another one, or when you write to one yourself." action={{ label: "New message", href: "#/inbox?new=1" }} />
      )}
      {threads && threads.length > 0 && <ThreadRows panel={panel} threads={threads} openId={openId} onOpen={(id) => setOpenId((o) => (o === id ? null : id))} />}
      {openId && <OpenThread id={openId} onPosted={() => void load()} />}
    </div>
  );
}
