import { useCallback, useEffect, useState, type ComponentProps } from "react";
import { Send } from "lucide-react";
import { EmptyState } from "@/components/empty.state.tsx";
import { TelegramBubble } from "@/components/telegram.bubble.tsx";
import { DockCard } from "@/components/workspace.dock.cards.tsx";
import { SkeletonBar } from "@/components/ui/skeleton.tsx";
import { couldnt } from "@/lib/error.copy.ts";
import { hashHref } from "@/lib/hash.route.ts";
import { startVisiblePoll } from "@/lib/poll.visible.ts";
import { chatRows, fetchPage, widgetMeta } from "@/lib/telegram.history.client.ts";
import { whyFailed } from "@/lib/workspace.files.ts";
import { TELEGRAM_SETTINGS_HREF, TelegramView } from "@/pages/telegram.page.tsx";
import type { TgHistoryPage } from "../../telegram/telegram.verbs.types.ts";

/** The widget reads the newest messages this often while the tab is visible. */
export const TELEGRAM_WIDGET_POLL_MS = 30_000;
/** Messages the widget shows. */
export const TELEGRAM_WIDGET_SHOWN = 3;
const LINK = "focus-ring inline-flex min-h-8 items-center self-end rounded-md px-2 text-meta font-medium text-muted-foreground hover:bg-accent hover:text-foreground max-sm:min-h-touch";

/** The last messages as small bubbles, then Open Telegram; Set up when not linked. */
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
      <a href={hashHref("/telegram")} className={LINK}>Open Telegram</a>
    </div>
  );
}

/** The newest TELEGRAM_WIDGET_SHOWN messages, read every TELEGRAM_WIDGET_POLL_MS while the tab is visible. */
function useTelegramWidget() {
  const [page, setPage] = useState<TgHistoryPage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    try { setPage(await fetchPage({ limit: TELEGRAM_WIDGET_SHOWN })); setError(null); } catch (err) { setError(whyFailed(err)); }
  }, []);
  useEffect(() => { void load(); return startVisiblePoll(load, TELEGRAM_WIDGET_POLL_MS); }, [load]);
  return { page, error, reload: () => void load() };
}

/** The Telegram widget: "What did the bot and I say last?" Its header shows the newest message's time and start. */
export function TelegramCard(props: Omit<ComponentProps<typeof DockCard>, "meta" | "children">) {
  const { page, error, reload } = useTelegramWidget();
  return <DockCard {...props} meta={widgetMeta(page)}><TelegramWidgetView page={page} error={error} onRetry={reload} /></DockCard>;
}

/** The expanded layer: the full conversation, composer included. */
export function TelegramPanel() {
  return <div className="flex h-[min(80dvh,48rem)] min-h-0 flex-col overflow-hidden rounded-lg border"><TelegramView /></div>;
}
