import { useState, type FormEvent } from "react";
import { Search } from "lucide-react";
import { ThreadView } from "@/components/peers.chat.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import { couldnt } from "@/lib/error.copy.ts";
import { PEERS_PATH } from "@/lib/peers.client.ts";
import { apiJson } from "@/lib/workspace.files.ts";

// Search over the messages of every conversation (server: GET /api/peers/search, at most 50 hits, newest first). Titles, names
// and text were written by other devices: React text nodes only, never markdown or HTML.

export interface SearchHit { id: string; threadId: string; device: string; at: number; title: string; from: string; text: string }
export const SEARCH_EMPTY = "No message holds that text.";
/** How much of a hit's text the list shows; the whole message is in the thread. */
export const SNIPPET_MAX = 200;

export const searchMessages = (q: string) => apiJson<{ hits: SearchHit[] }>("GET", `${PEERS_PATH}/search?q=${encodeURIComponent(q)}`);

/** The part of `text` around the first match of `q`, cut to SNIPPET_MAX characters. */
export function snippet(text: string, q: string): string {
  if (text.length <= SNIPPET_MAX) return text;
  const at = Math.max(0, text.toLowerCase().indexOf(q.trim().toLowerCase()));
  const start = Math.max(0, Math.min(at - SNIPPET_MAX / 4, text.length - SNIPPET_MAX));
  return `${start > 0 ? "…" : ""}${text.slice(start, start + SNIPPET_MAX)}${start + SNIPPET_MAX < text.length ? "…" : ""}`;
}

/** The hits as a list; choosing one opens its conversation. */
export function SearchResults({ hits, query, onOpen }: { hits: SearchHit[]; query: string; onOpen: (threadId: string) => void }) {
  if (hits.length === 0) return <p role="status" className="text-sm text-muted-foreground">{SEARCH_EMPTY}</p>;
  return (
    <ul aria-label="Search results" className="flex flex-col divide-y rounded-lg border">
      {hits.map((h) => (
        <li key={`${h.device}:${h.id}`}>
          <button type="button" onClick={() => onOpen(h.threadId)} className="focus-ring flex w-full min-w-0 flex-col gap-0.5 px-3 py-2 text-left hover:bg-surface-hover">
            <span className="break-words text-xs text-muted-foreground">{h.title || "Conversation"} · {h.from} · {new Date(h.at).toLocaleString()}</span>
            <span className="whitespace-pre-wrap break-words text-sm">{snippet(h.text, query)}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}

/** The search box of the Messages page, its results, and the conversation a result opens. */
export function MessagesSearch() {
  const [q, setQ] = useState("");
  const [done, setDone] = useState<{ query: string; hits: SearchHit[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  async function submit(e?: FormEvent) {
    e?.preventDefault();
    const query = q.trim();
    if (!query || busy) return;
    setBusy(true);
    setError(null);
    try {
      setDone({ query, hits: (await searchMessages(query)).hits });
    } catch (err) {
      setError(couldnt("search the messages", err instanceof Error ? err.message : String(err)));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section aria-label="Search messages" className="flex flex-col gap-3">
      <form role="search" onSubmit={(e) => void submit(e)} className="flex items-center gap-2">
        <div className="relative flex-1">
          <Search aria-hidden className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input aria-label="Search messages" placeholder="Search messages" value={q} onChange={(e) => setQ(e.target.value)} className="pl-8" />
        </div>
        <Button type="submit" size="sm" variant="outline" disabled={busy || !q.trim()}>{busy ? "Searching…" : "Search"}</Button>
        {done && <Button type="button" size="sm" variant="ghost" onClick={() => { setDone(null); setQ(""); setOpen(null); }}>Clear</Button>}
      </form>
      {error && (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-tone-danger-fg">
          {error}<Button size="sm" variant="outline" onClick={() => void submit()}>Try again</Button>
        </div>
      )}
      {done && <SearchResults hits={done.hits} query={done.query} onOpen={setOpen} />}
      {open && <ThreadView id={open} onClose={() => setOpen(null)} />}
    </section>
  );
}
