import { useCallback, useEffect, useState } from "react";
import { ArrowLeft } from "lucide-react";
import { EmptyState } from "@/components/empty.state.tsx";
import { InboxList } from "@/components/inbox.list.tsx";
import { PageHeader } from "@/components/page.header.tsx";
import { ThreadView } from "@/components/peers.chat.tsx";
import { RemoteOnly } from "@/components/remote.only.tsx";
import { Button, buttonVariants } from "@/components/ui/button.tsx";
import { cn } from "@/lib/cn.ts";
import { couldnt } from "@/lib/error.copy.ts";
import { NAV_ICON } from "@/lib/icon.map.ts";
import { conversationHref, loadConversations, type Conversation, type InboxLoad } from "@/lib/inbox.conversations.ts";
import { startVisiblePoll } from "@/lib/poll.visible.ts";
import { MESSAGES_POLL_MS } from "@/pages/messages.page.tsx";
import { TelegramView } from "@/pages/telegram.page.tsx";

const DESCRIPTION = "Every conversation in one place, newest first. Friends' messages wait for your review.";
const REVIEW_HREF = "#/messages";
const LINK = "focus-ring inline-flex min-h-11 items-center rounded-md px-2 text-sm font-medium underline-offset-4 hover:underline sm:min-h-9";

/** The pane of one conversation. Nothing is delivered from here: friends' messages are let through in Messages › Review. */
function Pane({ c, onClose }: { c: Conversation; onClose: () => void }) {
  if (c.kind === "telegram") {
    return <div className="flex h-[min(70dvh,40rem)] min-h-80 min-w-0 flex-col overflow-hidden rounded-lg border"><TelegramView /></div>;
  }
  const review = c.waiting > 0 && (
    <p role="status" className="flex flex-wrap items-center gap-x-3 rounded-lg border border-tone-warning-border bg-tone-warning-bg px-3 text-sm text-tone-warning-fg">
      {c.waiting} {c.waiting === 1 ? "message waits" : "messages wait"} for your review
      <a href={REVIEW_HREF} className={LINK}>Open Review</a>
    </p>
  );
  if (c.kind === "waiting") {
    return (
      <section aria-label="Waiting for review" className="flex flex-col gap-2 rounded-lg border p-4 text-sm">
        <h2 className="font-medium">{c.title}</h2>
        {review}
        <p className="text-muted-foreground">Their message is not delivered until you let it through.</p>
      </section>
    );
  }
  return <div className="flex min-w-0 flex-col gap-3">{review}<ThreadView id={c.threadId!} onClose={onClose} /></div>;
}

/** `#/inbox`: the Inbox's All tab. A conversation list and, beside it (stacked on a phone), the one picked with `?c=`. */
export function InboxPage({ dataVersion, params }: { dataVersion: number; params: URLSearchParams }) {
  const [data, setData] = useState<InboxLoad | null>(null);
  const [error, setError] = useState<string | null>(null);
  const open = params.get("c");
  const load = useCallback(async () => {
    try {
      setData(await loadConversations());
      setError(null);
    } catch (e) {
      setError(couldnt("load the inbox", e instanceof Error ? e.message : String(e)));
    }
  }, []);
  useEffect(() => { void load(); }, [load, dataVersion]);
  useEffect(() => startVisiblePoll(load, MESSAGES_POLL_MS), [load]);

  if (data?.refused) return <RemoteOnly what="Inbox" />;
  const picked = data?.conversations.find((c) => c.id === open);
  const close = () => { location.hash = conversationHref(); };
  return (
    <div className="flex flex-col gap-4">
      <PageHeader icon={NAV_ICON.messages} title="Inbox" description={DESCRIPTION} />
      {[...(error ? [error] : []), ...(data?.failed.map((f) => couldnt(`read ${f}`, "it did not answer")) ?? [])].map((m) => (
        <div key={m} role="alert" className="flex flex-wrap items-center gap-2 text-sm text-tone-danger-fg">{m}<Button size="sm" variant="outline" onClick={() => void load()}>Try again</Button></div>
      ))}
      {!data && !error && <p role="status" className="text-sm text-muted-foreground">Loading the inbox…</p>}
      {data && data.conversations.length === 0 && (
        <EmptyState title="No conversations yet" icon={NAV_ICON.messages} line="Call a friend's manager from Contacts, or link Telegram, and the conversation shows here." action={{ label: "Open Contacts", href: "#/contacts" }} />
      )}
      {data && data.conversations.length > 0 && (
        <div className="grid items-start gap-4 md:grid-cols-[minmax(16rem,22rem)_1fr]">
          <div className={cn("min-w-0", open && "max-md:hidden")}><InboxList items={data.conversations} current={open ?? undefined} /></div>
          <div className={cn("flex min-w-0 flex-col gap-2", !open && "max-md:hidden")}>
            {open && <a href={conversationHref()} className={cn(buttonVariants({ variant: "ghost", size: "sm" }), "min-h-11 self-start md:hidden")}><ArrowLeft aria-hidden />Back to all</a>}
            {picked ? <Pane c={picked} onClose={close} />
              : open ? <p role="status" className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">This conversation is not in the list any more.</p>
              : <p className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">Pick a conversation</p>}
          </div>
        </div>
      )}
    </div>
  );
}
