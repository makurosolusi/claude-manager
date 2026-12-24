// Search in notes and project documents (GET /api/memory/search), for the quick search: one hook, one link, its texts.
import { useEffect, useState } from "react";
import { words } from "../../lang/lang.ts";
import { SEARCH_LIMIT_MAX, SEARCH_MAX_CHARS, searchWords } from "../../search/search.types.ts";
import type { MemoryHit, MemoryPage } from "../../server/memory.api.ts";
import { withQuery } from "./api.client.ts";
import { SEARCH_DEBOUNCE_MS } from "./chat.search.client.ts";
import { hashHref } from "./hash.route.ts";
import { GLOBAL_KEY, memoryHref } from "./memory.model.ts";
import { apiJson } from "./workspace.files.ts";

export type { MemoryHit };

const SAY = words(
  { reading: "Still reading documents. More may turn up in a moment.", replaced: "Replaced", expired: "No longer current", everywhere: "All projects", copy: "Copy path", copied: "Path copied.", notCopied: "Could not copy the path" },
  { reading: "Dokumen masih dibaca. Sebentar lagi mungkin ada hasil tambahan.", replaced: "Sudah diganti", expired: "Sudah tidak berlaku", everywhere: "Semua proyek", copy: "Salin path", copied: "Path disalin.", notCopied: "Path tidak bisa disalin" },
);
/** While the documents are still being read, a missing hit is no proof. */
export const documentsReadingText = (): string => SAY().reading;
export const memoryCopyTexts = (): { copy: string; copied: string; notCopied: string } => SAY();
/** Where a note is from, and, quietly, that it no longer holds. */
export function noteHint(h: Pick<MemoryHit, "projectName" | "replacedBy" | "until">, today = new Date().toISOString().slice(0, 10)): string {
  const stale = h.replacedBy ? SAY().replaced : h.until && h.until < today ? SAY().expired : "";
  return [h.projectName || SAY().everywhere, stale].filter(Boolean).join(" · ");
}

/** The note on the Memory page. */
export const noteHref = (h: Pick<MemoryHit, "key" | "ref">): string => memoryHref(h.key ?? GLOBAL_KEY, { n: h.ref });

/** The document in the Workspace; "" when the page cannot open its project. */
export const documentHref = (h: Pick<MemoryHit, "root" | "ref">): string => (h.root ? hashHref("/workspace", { root: h.root, file: h.ref }) : "");

export interface MemoryFoundHits { hits: MemoryHit[]; busy: boolean; reading: boolean; failed: boolean }
const NONE: MemoryFoundHits = { hits: [], busy: false, reading: false, failed: false };

/** What matches `query` in notes and documents; waits for a pause in typing, and an older answer never replaces a newer one. */
export function useMemorySearch(query: string): MemoryFoundHits {
  const q = query.trim().slice(0, SEARCH_MAX_CHARS);
  const asks = searchWords(q).length > 0;
  const [got, setGot] = useState<MemoryFoundHits & { q: string }>({ ...NONE, q: "" });
  useEffect(() => {
    if (!asks) return;
    let live = true;
    const timer = setTimeout(() => {
      // Tasks are dropped from the answer, so ask for the most there is to have enough notes and documents left.
      apiJson<MemoryPage>("GET", withQuery("/api/memory/search", { q, limit: SEARCH_LIMIT_MAX })).then(
        (r) => { if (live) setGot({ hits: r.hits, busy: false, reading: !!r.reading, failed: false, q }); },
        (e: unknown) => { if (live) { console.warn("memory search failed", e); setGot({ ...NONE, failed: true, q }); } },
      );
    }, SEARCH_DEBOUNCE_MS);
    return () => { live = false; clearTimeout(timer); };
  }, [q, asks]);
  if (!asks) return NONE;
  return got.q === q ? got : { ...got, busy: true }; // the last hits stay until the new ones are here
}
