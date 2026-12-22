import { useEffect, useState } from "react";
import { ArrowLeft, Search, Send, Settings, X } from "lucide-react";
import { EmptyState } from "@/components/empty.state.tsx";
import { LiveDot } from "@/components/live.dot.tsx";
import { TelegramChat, TgSearchBar } from "@/components/telegram.chat.tsx";
import { TelegramComposer } from "@/components/telegram.composer.tsx";
import { SkeletonBar } from "@/components/ui/skeleton.tsx";
import { buttonVariants, Button } from "@/components/ui/button.tsx";
import { cn } from "@/lib/cn.ts";
import { couldnt } from "@/lib/error.copy.ts";
import { UI_ICON } from "@/lib/icon.map.ts";
import { useNow } from "@/lib/now.ts";
import { settingsHref } from "@/lib/settings.routes.ts";
import { atCap, chatRows, useTelegramHistory, type HistoryState } from "@/lib/telegram.history.client.ts";
import { CHAT_COLUMN } from "@/lib/workspace.layout.ts";

/** Telegram's own place in Settings (the Telegram entry of the Notifications section). */
export const TELEGRAM_SETTINGS_HREF = settingsHref("notifications", { focus: "telegram" });
const SEARCH_DEBOUNCE_MS = 300;
const ICON_BTN = "size-11 shrink-0 sm:size-9";

/** Linked · listening, Not linked, or Host stopped, from one page. */
export function tgStatus(page: HistoryState["page"]): { text: string; tone: "success" | "neutral" | "danger" } {
  if (page?.hostDown) return { text: "Host stopped", tone: "danger" };
  return page?.linked ? { text: "Linked · listening", tone: "success" } : { text: "Not linked", tone: "neutral" };
}

/** Why the composer is off, or null. */
export const composerOff = (page: HistoryState["page"]): string | null =>
  !page ? "Loading…" : page.hostDown ? "The background service is off. Start it to send notes." : !page.linked ? "Link Telegram in Settings to send notes." : null;

/** The bar on top: the bot's initial in an accent circle, its name and @username, the status, Search and Settings. */
function TgHeader({ page, searching, onSearch, onBack }: { page: HistoryState["page"]; searching: boolean; onSearch: () => void; onBack?: () => void }) {
  const bot = page?.bot;
  const status = tgStatus(page);
  return (
    <header className="sticky top-0 z-20 border-b bg-background/95 backdrop-blur">
      <div className={cn(CHAT_COLUMN, "flex min-w-0 items-center gap-2.5 py-1.5 max-sm:px-2")}>
        {onBack && <Button type="button" variant="ghost" size="icon" className={cn(ICON_BTN, "md:hidden")} aria-label="Back" onClick={onBack}><ArrowLeft aria-hidden /></Button>}
        <span aria-hidden className="flex size-9 shrink-0 items-center justify-center rounded-full bg-primary font-semibold text-primary-foreground">
          {bot?.name ? bot.name.charAt(0).toUpperCase() : <Send className="size-4" />}
        </span>
        <div className="flex min-w-0 flex-1 flex-col">
          <h1 className="truncate text-sm font-semibold">{bot?.name ?? "Telegram"}{bot?.username && <span className="ml-1.5 font-normal text-muted-foreground">@{bot.username}</span>}</h1>
          <p className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground"><LiveDot tone={status.tone} pulse={status.tone === "success"} label="" /><span className="truncate">{status.text}</span></p>
        </div>
        <Button type="button" variant="ghost" size="icon" className={ICON_BTN} aria-label={searching ? "Close search" : "Search"} aria-pressed={searching} onClick={onSearch}>
          {searching ? <X aria-hidden /> : <Search aria-hidden />}
        </Button>
        <a href={TELEGRAM_SETTINGS_HREF} aria-label="Telegram settings" title="Telegram settings" className={cn(buttonVariants({ variant: "ghost", size: "icon" }), ICON_BTN)}><Settings aria-hidden /></a>
      </div>
    </header>
  );
}

/** Three grey bubbles while the first page loads. */
function TgLoading() {
  return (
    <div role="status" aria-busy className={cn(CHAT_COLUMN, "flex flex-1 flex-col justify-end gap-2 py-4 max-sm:px-2")}>
      <span className="sr-only">Loading the conversation</span>
      <SkeletonBar className="h-10 w-1/2 rounded-2xl" />
      <SkeletonBar className="h-14 w-2/3 self-end rounded-2xl" />
      <SkeletonBar className="h-8 w-2/5 rounded-2xl" />
    </div>
  );
}

interface EmptyProps { page: HistoryState["page"]; rows: number; q: string; error: string | null; onRetry: () => void; onClear: () => void }

/** What stands in for the list, each with its one action: could not load, host down, not linked, no matches, no messages yet. */
export function TgEmpty({ page, rows, q, error, onRetry, onClear }: EmptyProps) {
  const retry = (label: string) => ({ label, onClick: onRetry });
  if (!page) return error ? <EmptyState title="Couldn't load the conversation" icon={UI_ICON.error} line={couldnt("load the Telegram conversation", error)} action={retry("Try again")} /> : null;
  if (page.hostDown) return <EmptyState title="The background service is off" icon={UI_ICON.offline} line="Telegram history needs it running." action={retry("Retry")} />;
  if (rows) return null;
  if (!page.linked) return <EmptyState title="Telegram is not linked" icon={Send} line="Link your bot to read your conversation here and send notes to your phone." action={{ label: "Set up Telegram", href: TELEGRAM_SETTINGS_HREF }} />;
  if (q) return <EmptyState title="No matches" icon={UI_ICON.noMatch} line={`Nothing in the conversation says "${q}".`} action={{ label: "Clear search", onClick: onClear }} />;
  return <EmptyState title="No messages yet" icon={Send} line="Send /status to your bot." />;
}

/** The whole conversation (the page, the expanded widget and the Inbox pane): header, search, list or its state, and the composer pinned below. */
export function TelegramView({ onBack }: { onBack?: () => void }) {
  const now = useNow();
  const [searching, setSearching] = useState(false);
  const [draft, setDraft] = useState("");
  const [q, setQ] = useState("");
  useEffect(() => { const t = setTimeout(() => setQ(draft.trim()), SEARCH_DEBOUNCE_MS); return () => clearTimeout(t); }, [draft]);
  const h = useTelegramHistory(q);
  const page = h.page;
  const rows = page ? chatRows({ messages: h.messages, queued: q ? [] : page.queued }) : [];
  const clear = () => { setDraft(""); setQ(""); };
  const toggleSearch = () => { if (searching) clear(); setSearching(!searching); };
  const empty = <TgEmpty page={page} rows={rows.length} q={q} error={h.error} onRetry={() => void h.reload()} onClear={clear} />;
  const body = page && rows.length ? <TelegramChat rows={rows} now={now} q={q} more={page.more} older={h.older} full={atCap(h.messages)} onOlder={() => void h.loadOlder()} botName={page.bot?.name} />
    : !page && !h.error ? <TgLoading />
    : <div className="flex flex-1 items-center justify-center overflow-y-auto p-3">{empty}</div>;
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      <TgHeader page={page} searching={searching} onSearch={toggleSearch} onBack={onBack} />
      {searching && <TgSearchBar value={draft} onChange={(v) => { setDraft(v); if (!v) setQ(""); }} count={q && page ? h.messages.length : null} />}
      {page && h.error && <p role="alert" className="border-b bg-tone-danger-bg px-3 py-1.5 text-center text-xs text-tone-danger-fg">{couldnt("refresh the conversation", h.error)}</p>}
      <div className="flex min-h-0 flex-1 flex-col">{body}</div>
      <TelegramComposer disabledReason={composerOff(page)} onSent={() => void h.poll()} />
    </div>
  );
}

/** `#/telegram`: the owner↔bot conversation, full height under the top bar. */
export function TelegramPage() {
  return (
    <div className="-mx-4 -my-6 flex h-[calc(100dvh-3rem)] min-h-80 min-w-0 flex-col sm:-mx-6">
      <TelegramView />
    </div>
  );
}
