import { useEffect, useState } from "react";
import { ArrowLeft, Search, Send, Settings, X } from "lucide-react";
import { EmptyState } from "@/components/empty.state.tsx";
import { LiveDot } from "@/components/live.dot.tsx";
import { TelegramChat, TgSearchBar } from "@/components/telegram.chat.tsx";
import { TelegramComposer } from "@/components/telegram.composer.tsx";
import { SkeletonBar } from "@/components/ui/skeleton.tsx";
import { buttonVariants, Button } from "@/components/ui/button.tsx";
import { cn } from "@/lib/cn.ts";
import { COULDNT } from "@/lib/error.copy.ts";
import { TG_SAY } from "@/lib/telegram.words.ts";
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
  const t = TG_SAY();
  if (page?.hostDown) return { text: t.hostStopped, tone: "danger" };
  return page?.linked ? { text: t.listening, tone: "success" } : { text: t.notLinked, tone: "neutral" };
}

/** Under the list: the composer once linked; unlinked with messages still shown, the way to set it up; otherwise nothing. */
export function TgFooter({ page, rows, onSent }: { page: HistoryState["page"]; rows: number; onSent: () => void }) {
  if (page?.linked) return <TelegramComposer disabledReason={page.hostDown ? TG_SAY().offHost : null} onSent={onSent} />;
  // Unlinked with nothing to read, the set-up card asks; a second ask here would be one too many.
  if (!page || page.hostDown || !rows) return null;
  return (
    <div className="flex justify-center border-t p-2">
      <a href={TELEGRAM_SETTINGS_HREF} className={cn(buttonVariants(), "max-sm:min-h-11")}>{TG_SAY().setUp}</a>
    </div>
  );
}

/** The bar on top: the bot's initial in an accent circle, its name and @username, the status, Search and Settings. */
function TgHeader({ page, searching, onSearch, onBack }: { page: HistoryState["page"]; searching: boolean; onSearch: () => void; onBack?: () => void }) {
  const bot = page?.bot;
  const status = tgStatus(page);
  return (
    <header className="sticky top-0 z-20 border-b bg-background/95 backdrop-blur">
      <div className={cn(CHAT_COLUMN, "flex min-w-0 items-center gap-2.5 py-1.5 max-sm:px-2")}>
        {onBack && <Button type="button" variant="ghost" size="icon" className={cn(ICON_BTN, "md:hidden")} aria-label={TG_SAY().back} onClick={onBack}><ArrowLeft aria-hidden /></Button>}
        <span aria-hidden className="flex size-9 shrink-0 items-center justify-center rounded-full bg-primary font-semibold text-primary-foreground">
          {bot?.name ? bot.name.charAt(0).toUpperCase() : <Send className="size-4" />}
        </span>
        <div className="flex min-w-0 flex-1 flex-col">
          <h1 className="truncate text-sm font-semibold">{bot?.name ?? "Telegram"}{bot?.username && <span className="ml-1.5 font-normal text-muted-foreground">@{bot.username}</span>}</h1>
          <p className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground"><LiveDot tone={status.tone} pulse={status.tone === "success"} label="" /><span className="truncate">{status.text}</span></p>
        </div>
        <Button type="button" variant="ghost" size="icon" className={ICON_BTN} aria-label={searching ? TG_SAY().closeSearch : TG_SAY().search} aria-pressed={searching} onClick={onSearch}>
          {searching ? <X aria-hidden /> : <Search aria-hidden />}
        </Button>
        <a href={TELEGRAM_SETTINGS_HREF} aria-label={TG_SAY().settings} title={TG_SAY().settings} className={cn(buttonVariants({ variant: "ghost", size: "icon" }), ICON_BTN)}><Settings aria-hidden /></a>
      </div>
    </header>
  );
}

/** Three grey bubbles while the first page loads. */
function TgLoading() {
  return (
    <div role="status" aria-busy className={cn(CHAT_COLUMN, "flex flex-1 flex-col justify-end gap-2 py-4 max-sm:px-2")}>
      <span className="sr-only">{TG_SAY().loadingChat}</span>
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
  const t = TG_SAY();
  if (!page) return error ? <EmptyState title={t.loadTitle} icon={UI_ICON.error} line={COULDNT()(t.loadWhat, error)} action={retry(t.tryAgain)} /> : null;
  if (page.hostDown) return <EmptyState title={t.hostTitle} icon={UI_ICON.offline} line={t.hostLine} action={retry(t.retry)} />;
  if (rows) return null;
  if (!page.linked) return <EmptyState title={t.linkTitle} icon={Send} line={t.linkLine} action={{ label: t.setUp, href: TELEGRAM_SETTINGS_HREF }} />;
  if (q) return <EmptyState title={t.noMatch} icon={UI_ICON.noMatch} line={t.noMatchLine(q)} action={{ label: t.clear, onClick: onClear }} />;
  return <EmptyState title={t.noneTitle} icon={Send} line={t.noneLine} />;
}

/** The whole conversation (the Inbox pane and the expanded widget): header, search, list or its state, and the footer pinned below. */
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
      {page && h.error && <p role="alert" className="border-b bg-tone-danger-bg px-3 py-1.5 text-center text-xs text-tone-danger-fg">{COULDNT()(TG_SAY().refreshWhat, h.error)}</p>}
      <div className="flex min-h-0 flex-1 flex-col">{body}</div>
      <TgFooter page={page} rows={rows.length} onSent={() => void h.poll()} />
    </div>
  );
}
