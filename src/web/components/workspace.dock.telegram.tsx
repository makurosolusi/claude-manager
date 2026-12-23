import { Send } from "lucide-react";
import { EmptyState } from "@/components/empty.state.tsx";
import { TelegramBubble } from "@/components/telegram.bubble.tsx";
import { cardCount, StaleNote, type CardCount, type CardView } from "@/components/workspace.dock.cards.tsx";
import { ShowMore } from "@/components/show.more.tsx";
import { SkeletonBar } from "@/components/ui/skeleton.tsx";
import { couldnt } from "@/lib/error.copy.ts";
import { useNow } from "@/lib/now.ts";
import { inboxPartHref } from "@/lib/shell.routes.ts";
import { chatRows, fetchPage, widgetMeta, type ChatMsg } from "@/lib/telegram.history.client.ts";
import { useDockRead } from "@/lib/workspace.dock.read.ts";
import { TELEGRAM_SETTINGS_HREF, TelegramView } from "@/pages/telegram.page.tsx";
import type { TgHistoryPage } from "../../telegram/telegram.verbs.types.ts";

/** The widget reads the newest messages this often while the tab is visible. */
export const TELEGRAM_WIDGET_POLL_MS = 30_000;
/** Messages the widget shows. */
export const TELEGRAM_WIDGET_SHOWN = 3;
/** Newest messages looked at for one that could not be sent. */
const RECENT = 30;
/** A message that could not be sent is news for this long. */
const UNSENT_MS = 24 * 3_600_000;
const readRecent = () => fetchPage({ limit: RECENT });
const NO_MORE = () => {};

/** The last messages as small bubbles, then See all (the Inbox's Telegram conversation), like the other widgets; Set up when not linked. */
export function TelegramWidgetView({ page, error, onRetry }: { page: TgHistoryPage | null; error: string | null; onRetry: () => void }) {
  if (!page && error) return <EmptyState size="compact" title="Couldn't load Telegram" line={couldnt("load the conversation", error)} action={{ label: "Try again", onClick: onRetry }} />;
  if (!page) return <div role="status" aria-busy className="flex flex-col gap-1.5"><span className="sr-only">Loading Telegram</span><SkeletonBar className="h-6 w-2/3 rounded-xl" /><SkeletonBar className="h-6 w-1/2 self-end rounded-xl" /></div>;
  if (page.hostDown) return <EmptyState size="compact" title="The background service is off" action={{ label: "Retry", onClick: onRetry }} />;
  if (!page.linked) return <EmptyState size="compact" icon={Send} title="Telegram is not linked" action={{ label: "Set up", href: TELEGRAM_SETTINGS_HREF }} />;
  const rows = chatRows(page).slice(-TELEGRAM_WIDGET_SHOWN);
  return (
    <div className="flex min-w-0 flex-col gap-1">
      {rows.length ? (
        <ul aria-label="Latest Telegram messages" className="flex min-w-0 flex-col rounded-lg bg-muted/30 p-1.5">
          {rows.map((m) => <TelegramBubble key={m.id} msg={m} tight={false} tail compact />)}
        </ul>
      ) : <p className="text-xs text-muted-foreground">No messages yet. Send /status to your bot.</p>}
      <ShowMore left={0} onMore={NO_MORE} seeAll={{ href: inboxPartHref("/telegram"), label: "See all" }} />
    </div>
  );
}

/** The messages of the last day that could not be sent, newest first. */
export const unsent = (page: TgHistoryPage | null, now: number): ChatMsg[] =>
  (page ? chatRows(page) : []).filter((m) => m.status === "dropped" && now - Date.parse(m.at) < UNSENT_MS).reverse();

export const telegramCount = (failed: readonly ChatMsg[]) => cardCount(failed.length, "message not sent", "messages not sent");

/** "1 message could not be sent"; beside `count`, only "could not be sent". */
export const unsentText = (n: number, count?: CardCount): string => (n === count?.n ? "could not be sent" : `${n} ${n === 1 ? "message" : "messages"} could not be sent`);

/** The messages that could not be sent, and the conversation one click away. */
export function UnsentView({ rows }: { rows: readonly ChatMsg[] }) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <p className="text-xs text-tone-danger-fg">{unsentText(rows.length)}</p>
      <ul aria-label="Telegram messages that could not be sent" className="flex min-w-0 flex-col rounded-lg bg-muted/30 p-1.5">
        {rows.slice(0, TELEGRAM_WIDGET_SHOWN).map((m) => <TelegramBubble key={m.id} msg={m} tight={false} tail compact />)}
      </ul>
      <ShowMore left={0} onMore={NO_MORE} seeAll={{ href: inboxPartHref("/telegram"), label: "Open Telegram" }} />
    </div>
  );
}

/** The Telegram card: only when a message could not be sent. An owner who turned it on (`kept`) has the last messages. */
export function useTelegramCard(on: boolean, kept: boolean): CardView {
  const { data: page, fail, okAt, reload } = useDockRead(readRecent, { on, ms: TELEGRAM_WIDGET_POLL_MS });
  const failed = unsent(page, useNow());
  const facts = { loading: on && !page && !fail, fail, okAt };
  const count = fail ? undefined : telegramCount(failed);
  if (!kept) return { facts: { ...facts, content: failed.length > 0 }, count, meta: failed.length ? unsentText(failed.length, count) : "", body: failed.length ? <UnsentView rows={failed} /> : <StaleNote what="Telegram" facts={facts} onRetry={() => void reload()} /> };
  return {
    facts: { ...facts, content: !!page?.linked && chatRows(page).length > 0 },
    count,
    meta: failed.length ? unsentText(failed.length, count) : widgetMeta(page) || "No messages",
    body: <TelegramWidgetView page={page} error={fail && !fail.offline ? fail.message : null} onRetry={() => void reload()} />,
  };
}

/** The expanded layer: the full conversation, composer included. */
export function TelegramPanel() {
  return <div className="flex h-[min(80dvh,48rem)] min-h-0 flex-col overflow-hidden rounded-lg border"><TelegramView /></div>;
}
