import { Search } from "lucide-react";
import { HitLine } from "@/components/chat.hit.line.tsx";
import { RelativeTime } from "@/components/relative.time.tsx";
import { FOCUS } from "@/components/workspace.header.tsx";
import { CHAT_ROW_ATTR, ROW } from "@/components/workspace.recents.tsx";
import { hitHref, READING_TEXT, SEARCH_FAILED_TEXT, searchEverywhere, type ChatFound } from "@/lib/chat.search.client.ts";
import { cn } from "@/lib/cn.ts";
import { fmtInt } from "@/lib/format.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  { searching: "Searching…", nothing: (q: string) => `Nothing here matches “${q}”.`, said: "Said in these chats", archived: "Archived · ", found: (n: number) => `${n} found in these chats`, everywhere: "Search everywhere" },
  { searching: "Mencari…", nothing: (q) => `Tidak ada yang cocok dengan “${q}”.`, said: "Disebut di chat ini", archived: "Diarsipkan · ", found: (n) => `${fmtInt(n)} ditemukan di chat ini`, everywhere: "Cari di semua tempat" },
);

interface Props { query: string; found: ChatFound; /** A chat's title matched too, in the list above. */ titles: boolean; names: Readonly<Record<string, string>>; onOpen: () => void }

/** Under the chats whose title matches: what was said in this project's chats, each line opening its message, and the way to search everywhere. */
export function ChatsFound({ query, found, titles, names, onOpen }: Props) {
  const none = found.hits.length === 0;
  const t = SAY();
  const says = found.failed ? SEARCH_FAILED_TEXT : found.busy ? (none && !titles ? t.searching : null) : found.reading ? READING_TEXT : none && !titles ? t.nothing(query) : null;
  return (
    <section aria-label={t.said} aria-busy={found.busy} className="pt-2">
      {!none && <h3 className="px-2 pb-1 text-xs font-medium text-fg-subtle">{t.said}</h3>}
      <ul className="flex flex-col gap-px">
        {found.hits.map((h) => (
          <li key={`${h.session}:${h.message}`} {...{ [CHAT_ROW_ATTR]: `${h.session}:${h.message}` }}>
            <a href={hitHref(h, query)} onClick={onOpen} className={cn("flex w-full min-w-0 flex-col gap-0.5 rounded-md px-2 py-1.5 text-sm leading-tight hover:bg-accent", FOCUS)}>
              <span className="flex min-w-0 items-center gap-2"><span className="min-w-0 flex-1 truncate">{names[h.session] ?? h.title}</span>
                <span className="flex-none text-xs text-muted-foreground">{h.archived && t.archived}<RelativeTime iso={h.at} /></span></span>
              <span className="line-clamp-2 text-xs break-words text-muted-foreground"><HitLine line={h.line} marks={h.marks} /></span>
            </a>
          </li>
        ))}
      </ul>
      <p role="status" className={says ? "px-2 py-2 text-sm text-muted-foreground" : "sr-only"}>{says ?? (found.busy ? "" : t.found(found.hits.length))}</p>
      <button type="button" onClick={() => searchEverywhere(query)} className={cn(ROW, "mt-1 text-muted-foreground")}><Search aria-hidden className="size-4 flex-none" />{t.everywhere}</button>
    </section>
  );
}
