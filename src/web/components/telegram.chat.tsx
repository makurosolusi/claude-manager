import { Search, X } from "lucide-react";
import { ChatLog } from "@/components/chat.log.tsx";
import { TelegramBubble } from "@/components/telegram.bubble.tsx";
import { Button } from "@/components/ui/button.tsx";
import { cn } from "@/lib/cn.ts";
import { CHAT_COLUMN } from "@/lib/workspace.layout.ts";
import { LIST_MAX, noticeKey, type ChatMsg } from "@/lib/telegram.history.client.ts";

/** The search bar: filters the list on the server, "N matches"; Esc or Clear goes back to the latest messages. */
export function TgSearchBar({ value, onChange, count }: { value: string; onChange: (q: string) => void; count: number | null }) {
  return (
    <div role="search" className={cn(CHAT_COLUMN, "flex items-center gap-2 border-b py-1.5 max-sm:px-2")}>
      <Search aria-hidden className="size-4 shrink-0 text-muted-foreground" />
      <input autoFocus type="search" value={value} aria-label="Search the conversation" placeholder="Search messages" maxLength={100}
        onChange={(e) => onChange(e.target.value)} onKeyDown={(e) => { if (e.key === "Escape") onChange(""); }}
        className="min-h-11 min-w-0 flex-1 bg-transparent text-base outline-hidden sm:min-h-9 sm:text-sm" />
      {count !== null && value.trim() && <span role="status" className="shrink-0 text-xs text-muted-foreground tabular-nums">{count} match{count === 1 ? "" : "es"}</span>}
      <Button type="button" variant="ghost" size="icon" className="size-11 shrink-0 sm:size-9" aria-label="Clear search" onClick={() => onChange("")}><X aria-hidden /></Button>
    </div>
  );
}

export interface ChatListProps {
  rows: ChatMsg[];
  now: number;
  q: string;
  /** Older messages exist on the server. */
  more: boolean;
  /** An older page is loading. */
  older: boolean;
  /** The list holds LIST_MAX already: search reaches older ones. */
  full: boolean;
  onOlder: () => void;
  /** The bot's name, shown on its messages. */
  botName?: string;
}

/** The Telegram conversation on the shared chat log. */
export function TelegramChat({ rows, now, q, more, older, full, onOlder, botName = "Bot" }: ChatListProps) {
  return (
    <ChatLog rows={rows} now={now} label="Telegram conversation" senderOf={(m) => m.from} noticeOf={noticeKey} more={more} older={older} onOlder={onOlder}
      fullNote={full ? `Showing the latest ${LIST_MAX}. Search to find older messages.` : undefined}
      renderRow={(m, run) => <TelegramBubble key={m.id} msg={m} tight={run.tight} tail={run.tail} q={q} flash={run.flash} onQuote={run.jumpTo} botName={botName} action={run.fold} />} />
  );
}
