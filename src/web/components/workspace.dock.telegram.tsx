import { CircleHelp, Send, TriangleAlert, WifiOff } from "lucide-react";
import { Mark } from "@/components/workspace.dock.marks.tsx";
import { EmptyState } from "@/components/empty.state.tsx";
import { TelegramBubble } from "@/components/telegram.bubble.tsx";
import { cardCount, NothingNow, StaleNote, type CardView } from "@/components/workspace.dock.cards.tsx";
import { hasApps, isUnread, MessagesApps, tallyCount, tallyText, useMessages } from "@/components/workspace.dock.messages.tsx";
import { Pager, usePager } from "@/components/pager.tsx";
import { SHOW_MORE_WIDGET, ShowMore } from "@/components/show.more.tsx";
import { fmtInt } from "@/lib/format.ts";
import { useNow } from "@/lib/now.ts";
import { words } from "../../lang/lang.ts";
import { inboxPartHref } from "@/lib/shell.routes.ts";
import { chatRows, fetchPage, TELEGRAM_SETTINGS_HREF, widgetMeta, type ChatMsg } from "@/lib/telegram.history.client.ts";
import { COULDNT, useDockRead } from "@/lib/workspace.dock.read.ts";
import { lazyPage } from "@/lib/lazy.page.tsx";
import type { TgHistoryPage } from "../../telegram/telegram.verbs.types.ts";

// Shown only in the card's expanded layer: downloaded right after first paint (lazy.page.tsx).
const TelegramView = lazyPage("TelegramView", () => import("@/pages/telegram.page.tsx").then((m) => m.TelegramView), { quiet: true });

/** The widget reads the newest messages this often while the tab is visible. */
export const TELEGRAM_WIDGET_POLL_MS = 30_000;
/** Messages the widget shows a page. */
export const TELEGRAM_WIDGET_SHOWN = SHOW_MORE_WIDGET;
/** Newest messages read: the pages, and one that could not be sent. */
const RECENT = 30;
/** A message that could not be sent is news for this long. */
const UNSENT_MS = 24 * 3_600_000;
const readRecent = () => fetchPage({ limit: RECENT });
const NO_MORE = () => {};

const SAY = words(
  {
    loadFailed: "Couldn't load Telegram", load: "load the conversation", retry: "Try again", unchecked: "Not checked yet", off: "The background service is off", again: "Retry",
    unlinked: "Telegram is not linked", setUp: "Set up", latest: "Latest Telegram messages", empty: "No messages yet. Send /status to your bot.", seeAll: "See all",
    one: "message not sent", many: "messages not sent", unsentCount: (n: number) => `${n} ${n === 1 ? "message" : "messages"} could not be sent`,
    unsentList: "Telegram messages that could not be sent", stale: "Telegram", none: "No messages", bot: "claude-manager on Telegram",
  },
  {
    loadFailed: "Telegram tidak bisa dimuat", load: "memuat percakapan", retry: "Coba lagi", unchecked: "Belum dicek", off: "Layanan latar belakang mati", again: "Coba lagi",
    unlinked: "Telegram belum terhubung", setUp: "Siapkan", latest: "Pesan Telegram terbaru", empty: "Belum ada pesan. Kirim /status ke bot Anda.", seeAll: "Lihat semua",
    one: "pesan tidak terkirim", many: "pesan tidak terkirim", unsentCount: (n) => `${fmtInt(n)} pesan tidak terkirim`,
    unsentList: "Pesan Telegram yang tidak terkirim", stale: "Telegram", none: "Belum ada pesan", bot: "claude-manager di Telegram",
  },
);

/** The last messages as small bubbles, then See all (the Inbox's Telegram conversation), like the other widgets; Set up when not linked. */
export function TelegramWidgetView({ page, error, onRetry }: { page: TgHistoryPage | null; error: string | null; onRetry: () => void }) {
  const t = SAY();
  // The first page has the newest ones; each page reads downwards, like the conversation.
  const { visible, pager } = usePager(page ? chatRows(page).reverse() : [], TELEGRAM_WIDGET_SHOWN);
  const rows = visible.reverse();
  if (!page && error) return <EmptyState size="compact" icon={TriangleAlert} title={t.loadFailed} line={COULDNT()(t.load, error)} action={{ label: t.retry, onClick: onRetry }} />;
  if (!page) return <p role="status" aria-busy className="text-xs text-muted-foreground"><Mark icon={CircleHelp} />{t.unchecked}</p>;
  if (page.hostDown) return <EmptyState size="compact" icon={WifiOff} title={t.off} action={{ label: t.again, onClick: onRetry }} />;
  if (!page.linked) return <EmptyState size="compact" icon={Send} title={t.unlinked} action={{ label: t.setUp, href: TELEGRAM_SETTINGS_HREF }} />;
  return (
    <div className="flex min-w-0 flex-col gap-1">
      {rows.length ? (
        <ul aria-label={t.latest} className="flex min-w-0 flex-col rounded-lg bg-muted/30 p-1.5">
          {rows.map((m) => <TelegramBubble key={m.id} msg={m} tight={false} tail compact />)}
        </ul>
      ) : <NothingNow>{t.empty}</NothingNow>}
      <Pager {...pager} label={t.latest} />
      <ShowMore left={0} onMore={NO_MORE} seeAll={{ href: inboxPartHref("/telegram"), label: t.seeAll }} />
    </div>
  );
}

/** The messages of the last day that could not be sent, newest first. */
export const unsent = (page: TgHistoryPage | null, now: number): ChatMsg[] =>
  (page ? chatRows(page) : []).filter((m) => m.status === "dropped" && now - Date.parse(m.at) < UNSENT_MS).reverse();

export const telegramCount = (failed: readonly ChatMsg[]) => cardCount(failed.length, SAY().one, SAY().many);

/** "1 message could not be sent". */
export const unsentText = (n: number): string => SAY().unsentCount(n);

/** The messages that could not be sent, above the latest ones. */
export function UnsentView({ rows }: { rows: readonly ChatMsg[] }) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <p className="text-xs text-tone-danger-fg"><Mark icon={TriangleAlert} />{unsentText(rows.length)}</p>
      <ul aria-label={SAY().unsentList} className="flex min-w-0 flex-col rounded-lg bg-muted/30 p-1.5">
        {rows.slice(0, TELEGRAM_WIDGET_SHOWN).map((m) => <TelegramBubble key={m.id} msg={m} tight={false} tail compact />)}
      </ul>
    </div>
  );
}

/** The closed line: his unread messages, then those the bot could not send; with neither, the bot's last message. */
function closedLine(apps: { text: string; news: boolean }, page: TgHistoryPage | null, failed: number): string {
  const news = [apps.news ? apps.text : "", failed ? unsentText(failed) : ""].filter(Boolean).join(" · ");
  const quiet = page?.linked ? widgetMeta(page) || apps.text : apps.text || widgetMeta(page);
  return news || quiet || SAY().none;
}

const BotHeading = () => <h3 className="text-xs font-medium text-muted-foreground">{SAY().bot}</h3>;

/** The Messages card: his chat apps, then the bot's part: what could not be sent and the latest messages. */
export function useTelegramCard(on: boolean): CardView {
  const messages = useMessages(on);
  const { data, tally } = messages;
  const { data: page, fail, okAt, reload } = useDockRead(readRecent, { on, ms: TELEGRAM_WIDGET_POLL_MS, name: "card:telegram" });
  const failed = unsent(page, useNow());
  const facts = { fail, okAt };
  const apps = data && tally ? tallyText(data, tally) : { text: "", news: false };
  return {
    facts: {
      ...(fail || !messages.fail ? facts : { fail: messages.fail, okAt: messages.okAt }),
      loading: on && ((!page && !fail) || (!data && !messages.fail)),
      content: (!!page?.linked && chatRows(page).length > 0) || !!tally?.rows.length,
      still: failed.length === 0 && !tally?.rows.some(isUnread),
    },
    count: (tally && !messages.fail ? tallyCount(tally) : undefined) ?? (fail ? undefined : telegramCount(failed)),
    unread: SAY().unchecked,
    meta: closedLine(apps, page, failed.length),
    body: (
      <>
        <MessagesApps messages={messages} />
        {hasApps(messages) && <BotHeading />}
        {page && <StaleNote what={SAY().stale} facts={facts} onRetry={() => void reload()} />}
        {failed.length > 0 && <UnsentView rows={failed} />}
        <TelegramWidgetView page={page} error={fail && !fail.offline ? fail.message : null} onRetry={() => void reload()} />
      </>
    ),
  };
}

/** The expanded layer: the chat apps, then the bot's full conversation, composer included. */
export function TelegramPanel() {
  const messages = useMessages(true);
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <MessagesApps messages={messages} />
      {hasApps(messages) && <BotHeading />}
      <div className="flex h-[min(80dvh,48rem)] min-h-0 flex-col overflow-hidden rounded-lg bg-card"><TelegramView /></div>
    </div>
  );
}
