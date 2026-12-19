import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ChevronDown, Search, X } from "lucide-react";
import { msgDomId, TelegramBubble } from "@/components/telegram.bubble.tsx";
import { Button } from "@/components/ui/button.tsx";
import { cn } from "@/lib/cn.ts";
import { CHAT_COLUMN } from "@/lib/workspace.layout.ts";
import { groupRuns, LIST_MAX, nearBottom, type ChatMsg } from "@/lib/telegram.history.client.ts";

const FLASH_MS = 1_200;
const reduced = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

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
}

/**
 * The conversation: sticky day pills, runs of bubbles, a sentinel near the top that loads older (keeping the scroll place) with a
 * Load older button as the fallback, and Jump to newest with the count of new messages when scrolled up. It sticks to the bottom when there.
 */
export function TelegramChat({ rows, now, q, more, older, full, onOlder }: ChatListProps) {
  const box = useRef<HTMLDivElement>(null);
  const top = useRef<HTMLDivElement>(null);
  const [away, setAway] = useState(false);
  const [seen, setSeen] = useState<number | string | undefined>(undefined);
  const [flash, setFlash] = useState<number | null>(null);
  const keep = useRef<number | null>(null);
  const firstId = rows[0]?.id;
  const lastId = rows.at(-1)?.id;
  const unseen = away && seen !== undefined ? rows.length - 1 - rows.findIndex((r) => r.id === seen) : 0;

  const toBottom = (smooth: boolean) => { const el = box.current; el?.scrollTo({ top: el.scrollHeight, behavior: smooth && !reduced() ? "smooth" : "auto" }); };
  // Older rows went in on top: hold the place the owner was reading. New rows at the bottom: follow them only when already there.
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    if (keep.current !== null) { el.scrollTop = el.scrollHeight - keep.current; keep.current = null; return; }
    if (!away) { toBottom(false); setSeen(lastId); }
  }, [firstId, lastId]); // only when the ends of the list change, not on every scroll
  const older_ = () => { const el = box.current; if (el) keep.current = el.scrollHeight - el.scrollTop; onOlder(); };
  useEffect(() => {
    const t = top.current;
    if (!t || !more || full || typeof IntersectionObserver !== "function") return;
    const io = new IntersectionObserver((e) => { if (e[0]?.isIntersecting && !older) older_(); }, { root: box.current, rootMargin: "200px 0px 0px 0px" });
    io.observe(t);
    return () => io.disconnect();
  }, [more, full, older, firstId]);
  const onScroll = () => { const el = box.current; if (!el) return; const far = !nearBottom(el); setAway(far); if (!far) setSeen(lastId); };
  const jumpTo = (id: number) => {
    const el = document.getElementById(msgDomId(id));
    if (!el) return;
    el.scrollIntoView({ block: "center", behavior: reduced() ? "auto" : "smooth" });
    setFlash(id);
    setTimeout(() => setFlash((f) => (f === id ? null : f)), FLASH_MS);
  };

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <div ref={box} onScroll={onScroll} role="log" aria-label="Telegram conversation" aria-live="polite" className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto bg-muted/30">
        <div className={cn(CHAT_COLUMN, "flex flex-col pb-3 max-sm:px-2")}>
          <div ref={top} aria-hidden className="h-px" />
          {full ? <p className="py-2 text-center text-xs text-muted-foreground">Showing the latest {LIST_MAX}. Search to find older messages.</p>
            : more && <Button type="button" variant="ghost" size="sm" className="mx-auto my-2 max-sm:min-h-11" disabled={older} onClick={older_}>{older ? "Loading…" : "Load older"}</Button>}
          {groupRuns(rows, now).map((day) => (
            <section key={day.key} aria-label={day.label} className="flex flex-col">
              <h3 className="sticky top-2 z-10 mx-auto mt-3 rounded-full bg-background/90 px-2.5 py-0.5 text-xs font-medium text-muted-foreground shadow-sm">{day.label}</h3>
              <ul className="flex flex-col">
                {day.rows.map((r) => <TelegramBubble key={r.msg.id} msg={r.msg} tight={r.tight} tail={r.tail} q={q} flash={flash === r.msg.id} onQuote={jumpTo} />)}
              </ul>
            </section>
          ))}
        </div>
      </div>
      {away && (
        <button type="button" onClick={() => toBottom(true)} aria-label={unseen > 0 ? `Jump to newest, ${unseen} new` : "Jump to newest"}
          className="focus-ring absolute right-3 bottom-3 flex size-11 items-center justify-center rounded-full border bg-background text-foreground shadow-md hover:bg-accent">
          <ChevronDown aria-hidden className="size-5" />
          {unseen > 0 && <span className="absolute -top-1.5 -right-1 min-w-5 rounded-full bg-primary px-1 text-center text-[11px] leading-5 text-primary-foreground tabular-nums">{unseen}</span>}
        </button>
      )}
    </div>
  );
}
