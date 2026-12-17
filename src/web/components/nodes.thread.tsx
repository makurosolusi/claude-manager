import { useCallback, useEffect, useRef, useState } from "react";
import { Markdown } from "@/components/claude.md.preview.tsx";
import { Badge } from "@/components/ui/badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import { cn } from "@/lib/cn.ts";
import { TONE_CLASSES } from "@/lib/color.tokens.ts";
import { couldnt } from "@/lib/error.copy.ts";
import { fmtRelative } from "@/lib/format.ts";
import { fetchNodeThread, isLongBody, prependOlder, refreshNewest, THREAD_CLAMP_LINES, type ThreadMessage, type ThreadPager } from "@/lib/nodes.thread.ts";
import { kindTone } from "@/components/remote.reports.tsx";

/** Messages per page of the conversation. */
export const THREAD_PAGE = 50;

/** A message body cut at about 6 lines, with Show more / Show less. The text is a machine's own: markdown without links, never HTML. */
export function ThreadBody({ body }: { body: string }) {
  const [open, setOpen] = useState(false);
  const long = isLongBody(body);
  return (
    <div className="min-w-0">
      <div className={cn("text-sm break-words", long && !open && "line-clamp-6")}><Markdown text={body} links={false} /></div>
      {long && (
        <button type="button" aria-expanded={open} onClick={() => setOpen((o) => !o)}
          className="mt-1 inline-flex min-h-11 items-center rounded px-1 text-xs text-primary outline-hidden hover:underline focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring sm:min-h-6">
          {open ? "Show less" : `Show more (over ${THREAD_CLAMP_LINES} lines)`}
        </button>
      )}
    </div>
  );
}

/** One message: a report (kind badge, bold title, body) on the left, or a message from this laptop on the right. */
export function ThreadItem({ m, now, peer = "this laptop" }: { m: ThreadMessage; now: number; peer?: string }) {
  const mine = m.dir === "out";
  const iso = new Date(m.at).toISOString();
  return (
    <li className={cn("flex flex-col gap-1 rounded-md border px-3 py-2 sm:max-w-[85%]", mine ? "self-end bg-surface-hover" : "self-start")}>
      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        {mine ? <span>{m.byOwner ? "You" : `${m.from} (${peer})`}</span> : (
          <><Badge variant="outline" className={cn("uppercase", TONE_CLASSES[kindTone(m.kind)].badge)}>{m.kind}</Badge><span className="truncate">from {m.from}</span></>
        )}
        <time dateTime={iso} className="ml-auto">{fmtRelative(iso, now)}</time>
      </div>
      {m.title && <p className="text-sm font-bold break-words">{m.title}</p>}
      {m.body && <ThreadBody body={m.body} />}
    </li>
  );
}

/**
 * The conversation with one machine, oldest first and newest at the bottom: the reports and what came back. Read-only: there is no reply API yet.
 * On the laptop `name` is a remote and the pages come from it; on a node `pager` reads the conversation with its principal, named `peer`.
 */
export function NodeThreadView({ name, unread, now, pager, peer }: { name: string; unread: number; now: number; pager?: ThreadPager; peer?: string }) {
  const read = useRef<ThreadPager>(pager ?? ((q) => fetchNodeThread(name, q)));
  read.current = pager ?? ((q) => fetchNodeThread(name, q));
  const [messages, setMessages] = useState<ThreadMessage[] | null>(null);
  const [next, setNext] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const alive = useRef(0);

  const loadNewest = useCallback(async () => {
    const id = ++alive.current;
    try {
      const page = await read.current({ limit: THREAD_PAGE });
      if (id !== alive.current) return;
      setMessages((old) => (old ? refreshNewest(old, page.messages) : page.messages));
      setNext((old) => (old === null || page.next === null ? page.next : old));
      setProblem(null);
    } catch (e) {
      if (id === alive.current) setProblem(couldnt("load the conversation", e instanceof Error ? e.message : String(e)));
    }
  }, [name]);
  // A new report (the unread count moves) reads the newest page again.
  useEffect(() => { void loadNewest(); }, [loadNewest, unread]);

  const older = async () => {
    if (next === null) return;
    setLoadingOlder(true);
    try {
      const page = await read.current({ limit: THREAD_PAGE, before: next });
      setMessages((old) => prependOlder(old ?? [], page.messages));
      setNext(page.next);
    } catch (e) {
      setProblem(couldnt("load earlier messages", e instanceof Error ? e.message : String(e)));
    } finally {
      setLoadingOlder(false);
    }
  };

  return (
    <section aria-label={`Conversation with ${name}`} className="flex flex-col gap-2">
      <h4 className="text-[13px] font-medium text-muted-foreground">Conversation</h4>
      {problem && <p role="alert" className="text-sm text-tone-danger-fg">{problem}</p>}
      {!messages && !problem && <p role="status" className="text-sm text-muted-foreground">Loading the conversation…</p>}
      {messages && messages.length === 0 && !problem && <p className="text-sm text-muted-foreground">No conversations yet. Reports are listed above.</p>}
      {next !== null && <Button size="xs" variant="outline" className="self-center" disabled={loadingOlder} onClick={() => void older()}>{loadingOlder ? "Loading…" : "Show earlier messages"}</Button>}
      {messages && messages.length > 0 && <ul className="flex flex-col gap-2">{messages.map((m) => <ThreadItem key={`${m.dir}:${m.id}`} m={m} now={now} peer={peer} />)}</ul>}
    </section>
  );
}
