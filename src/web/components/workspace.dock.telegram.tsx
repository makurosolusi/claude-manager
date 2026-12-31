import type { ReactNode } from "react";
import { CircleHelp, Send, TriangleAlert, WifiOff } from "lucide-react";
import type { ChatRow } from "../../chats/chats.types.ts";
import { Mark } from "@/components/workspace.dock.marks.tsx";
import { TAP } from "@/components/card.actions.tsx";
import { EmptyState } from "@/components/empty.state.tsx";
import { TelegramBubble } from "@/components/telegram.bubble.tsx";
import { cardCount, NothingNow, StaleNote, type CardView } from "@/components/workspace.dock.cards.tsx";
import { hasApps, isUnread, LINK, MessagesApps, named, noAppsText, tallyCount, tallyText, useMessages, withoutTelegram } from "@/components/workspace.dock.messages.tsx";
import { newestFirst } from "@/components/chats.list.tsx";
import { ChatsCard, ChatsNotice, ChatsPanel } from "@/components/chats.view.tsx";
import { Pager, usePager } from "@/components/pager.tsx";
import { SHOW_MORE_WIDGET, ShowMore } from "@/components/show.more.tsx";
import { CHATS_SAY } from "@/lib/chats.say.ts";
import { useChats, useChatsPart, type ChatsPart } from "@/lib/chats.use.ts";
import { chatTitle } from "@/lib/chats.words.ts";
import { cn } from "@/lib/cn.ts";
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
    unlinked: "The Telegram bot is not linked", botUnlinked: "Your agents can also reach you in Telegram.", setUp: "Set up", latest: "Latest Telegram messages", empty: "No messages yet. Send /status to your bot.", seeAll: "See all",
    one: "message not sent", many: "messages not sent", unsentCount: (n: number) => `${n} ${n === 1 ? "message" : "messages"} could not be sent`,
    unsentList: "Telegram messages that could not be sent", stale: "Telegram", none: "No messages", unknown: "Couldn't check", bot: "claude-manager on Telegram",
    connect: "Connect your Telegram", connectAgain: "Connect Telegram again",
  },
  {
    loadFailed: "Telegram tidak bisa dimuat", load: "memuat percakapan", retry: "Coba lagi", unchecked: "Belum dicek", off: "Layanan latar belakang mati", again: "Coba lagi",
    unlinked: "Bot Telegram belum terhubung", botUnlinked: "Kabar dari agent juga bisa masuk ke Telegram Anda.", setUp: "Siapkan", latest: "Pesan Telegram terbaru", empty: "Belum ada pesan. Kirim /status ke bot Anda.", seeAll: "Lihat semua",
    one: "pesan tidak terkirim", many: "pesan tidak terkirim", unsentCount: (n) => `${fmtInt(n)} pesan tidak terkirim`,
    unsentList: "Pesan Telegram yang tidak terkirim", stale: "Telegram", none: "Belum ada pesan", unknown: "Tidak bisa memeriksa", bot: "claude-manager di Telegram",
    connect: "Hubungkan Telegram Anda", connectAgain: "Hubungkan Telegram lagi",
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

/** The closed line: his unread messages, then those the bot could not send; with neither, the bot's last message (`last`). */
function closedLine(apps: { text: string; news: boolean }, last: string, failed: number): string {
  return [apps.news ? apps.text : "", failed ? unsentText(failed) : ""].filter(Boolean).join(" · ") || last || apps.text;
}

/** The bot's part under the chat apps. */
const BOT_PART = "flex min-w-0 flex-col gap-2 border-t pt-2";
const BotHeading = () => <h3 className="text-xs font-medium text-muted-foreground">{SAY().bot}</h3>;
/** Under the chat apps a bot that is not linked is no news: one line, not the big empty state. */
const BotUnlinked = () => <p className="text-xs text-muted-foreground">{SAY().botUnlinked}{" "}<a href={TELEGRAM_SETTINGS_HREF} className={cn(LINK, TAP)}>{SAY().setUp}</a></p>;
const isUnlinked = (page: TgHistoryPage | null): boolean => !!page && !page.hostDown && !page.linked;

const useBot = (on: boolean) => useDockRead(readRecent, { on, ms: TELEGRAM_WIDGET_POLL_MS, name: "card:telegram" });

/** Letters of a conversation's name on the closed card, so a long one leaves room for the next. */
const CLOSED_NAME_MAX = 28;
/** "Ana 2" */
function unreadName(chat: ChatRow): string {
  const letters = [...chatTitle(chat)];
  return `${letters.length > CLOSED_NAME_MAX ? `${letters.slice(0, CLOSED_NAME_MAX - 1).join("").trimEnd()}…` : letters.join("")} ${fmtInt(chat.unread)}`;
}
const readyOf = ({ state }: ChatsPart) => (state?.step === "ready" ? state : null);

/** The Messages card: his Telegram conversations and chat apps, then the bot's part: what could not be sent and the latest messages. */
export function useTelegramCard(on: boolean): CardView {
  const chats = useChatsPart(on);
  const ready = readyOf(chats);
  const watched = chats.trouble?.kind === "watched";
  // As with the apps: after a failed read the old numbers stay inside the card.
  const known = chats.trouble ? null : ready;
  const wrote = (known?.chats ?? []).filter((c) => c.unread > 0 && !c.muted).sort(newestFirst).map(unreadName);
  const all = useMessages(on);
  const messages = ready ? withoutTelegram(all) : all;
  const { data, tally } = messages;
  const { data: page, fail, okAt, reload } = useBot(on);
  const failed = unsent(page, useNow());
  const facts = { fail, okAt };
  const last = page?.linked ? widgetMeta(page) : "";
  // Only what a half's last read said: after a failed one its old numbers stay inside the card, under their notice.
  const counted = messages.fail ? null : tally;
  const line = closedLine(data && counted ? tallyText(data, counted, wrote) : { text: named(wrote), news: wrote.length > 0 }, fail ? "" : last, fail ? 0 : failed.length);
  const broken = [facts, messages].filter((half) => half.fail);
  const offline = broken.find((half) => half.fail?.offline);
  // A half that failed does not blank the line of the other one; a server that is gone is always told, by the column.
  const told = line ? offline : broken.find((half) => !half.fail?.offline) ?? offline;
  /** Something of his own stands above the bot's part. */
  const above = !!ready || hasApps(messages);
  const unlinked = above && isUnlinked(page);
  const quiet = ready ? (known ? CHATS_SAY().allRead : SAY().unknown) : unlinked ? noAppsText(data!) : widgetMeta(page);
  const bot = (
    <>
      {above && !unlinked && <BotHeading />}
      {page && <StaleNote what={SAY().stale} facts={facts} onRetry={() => void reload()} />}
      {failed.length > 0 && <UnsentView rows={failed} />}
      {unlinked ? <BotUnlinked /> : <TelegramWidgetView page={page} error={fail && !fail.offline ? fail.message : null} onRetry={() => void reload()} />}
    </>
  );
  const closed = line || (told ? last || SAY().unknown : quiet || SAY().none);
  const warn = !!counted?.rows.some(isUnread) || wrote.length > 0;
  // That his own Telegram can stand here is said first, but never before what is unread or could not be sent.
  const offered = !chats.trouble && chats.state?.step === "unlinked" && !warn && (fail || !failed.length) ? chats.state : null;
  return {
    facts: {
      fail: told?.fail ?? null, okAt: (told ?? facts).okAt,
      loading: on && ((!page && !fail) || (!data && !messages.fail) || (!chats.state && !chats.trouble)),
      content: (!!page?.linked && chatRows(page).length > 0) || !!tally?.rows.length || !!ready?.chats.length || watched,
      // Reading the last unread message must not fold the card around the conversation he has open, nor hiding the chats over the reason.
      still: failed.length === 0 && !tally?.rows.some(isUnread) && !wrote.length && !chats.open && !watched,
    },
    count: tallyCount({ sum: (counted?.sum ?? 0) + (known?.unread ?? 0), least: !!counted?.least }) ?? (fail ? undefined : telegramCount(failed)),
    unread: SAY().unchecked,
    meta: offered ? `${offered.ended ? SAY().connectAgain : SAY().connect} · ${closed}` : closed,
    privateMeta: true,
    warn,
    body: <ChatsCard><MessagesApps messages={messages} />{above ? <div className={BOT_PART}>{bot}</div> : bot}</ChatsCard>,
  };
}

/** The expanded layer: his conversations beside the open one, or the chat apps with the bot's full conversation; only the latter without a linked Telegram. */
export function TelegramPanel() {
  const chats = useChats(true);
  if (chats.state?.step === "ready" || chats.thread) return <ChatsPanel view={chats} bot={<BotPanel linked />} />;
  return <BotPanel notice={<ChatsNotice view={chats} />} />;
}

/** The chat apps, then the bot's full conversation, composer included. */
function BotPanel({ linked = false, notice }: { /** His Telegram has its own place. */ linked?: boolean; /** Above the apps. */ notice?: ReactNode }) {
  const all = useMessages(true);
  const messages = linked ? withoutTelegram(all) : all;
  const { data: page } = useBot(true);
  if (hasApps(messages) && isUnlinked(page)) return <>{notice}<MessagesApps messages={messages} /><div className={BOT_PART}><BotUnlinked /></div></>;
  return (
    // min-h-0: in a low window the panel gets smaller than its height, so the composer stays in view.
    <div className="flex h-[min(80dvh,48rem)] min-h-0 min-w-0 flex-col gap-2">
      <div className="-m-1 max-h-1/2 shrink-0 overflow-y-auto p-1 empty:hidden">{notice}<MessagesApps messages={messages} /></div>
      {hasApps(messages) && <div className={BOT_PART}><BotHeading /></div>}
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-lg bg-card"><TelegramView /></div>
    </div>
  );
}
