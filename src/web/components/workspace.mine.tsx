// "Your messages": only the owner's own messages of the chat on screen, newest first, with a filter. A row jumps to that message.
import { useEffect, useId, useRef, useState } from "react";
import { X } from "lucide-react";
import { Button } from "@/components/ui/button.tsx";
import { askLocate } from "@/lib/chat.locate.ts";
import { mineMessages, readingText, SEARCH_DEBOUNCE_MS, type MinePage } from "@/lib/chat.search.client.ts";
import { focusInitial } from "@/lib/dialog.focus.ts";
import { fmtTime } from "@/lib/format.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    title: "Your messages", close: "Close", filter: "Filter your messages", loading: "Loading…", none: "No messages from you in this chat yet.",
    noMatch: "None of your messages match.", failed: "Your messages did not load.", retry: "Try again", older: "Show older",
    gap: "Older messages you sent while the manager was working may be missing.",
  },
  {
    title: "Pesan Anda", close: "Tutup", filter: "Saring pesan Anda", loading: "Memuat…", none: "Belum ada pesan Anda di chat ini.",
    noMatch: "Tidak ada pesan Anda yang cocok.", failed: "Pesan Anda tidak termuat.", retry: "Coba lagi", older: "Tampilkan yang lebih lama",
    gap: "Pesan lama yang Anda kirim saat manajer sedang bekerja mungkin tidak ada di sini.",
  },
);

export interface Mine {
  /** Null until the first page of this filter is in. */
  page: MinePage | null;
  busy: boolean;
  failed: boolean;
  /** Loads the next, older page. */
  older(): void;
  /** Asks again for what failed. */
  retry(): void;
}

interface Got { key: string; page: MinePage | null; busy: boolean; failed: boolean }

export function useMine(session: string, q: string): Mine {
  const key = `${session}\n${q.trim()}`;
  const [got, setGot] = useState<Got>({ key: "", page: null, busy: true, failed: false });
  const [attempt, setAttempt] = useState(0);
  /** The filter on screen: an answer for another one is dropped. */
  const now = useRef(key);
  now.current = key;
  const load = (had: MinePage | null) => {
    setGot({ key, page: had, busy: true, failed: false });
    mineMessages(session, q, had?.before ?? null).then(
      (next) => { if (now.current === key) setGot({ key, page: { ...next, messages: [...(had?.messages ?? []), ...next.messages] }, busy: false, failed: false }); },
      (err: unknown) => {
        console.warn(`your messages of ${session}: ${(err as Error).message}`);
        if (now.current === key) setGot({ key, page: had, busy: false, failed: true });
      },
    );
  };
  useEffect(() => {
    const timer = setTimeout(() => load(null), q.trim() ? SEARCH_DEBOUNCE_MS : 0);
    return () => clearTimeout(timer);
  }, [key, attempt]);
  const mine = got.key === key ? got : { ...got, busy: true, failed: false }; // the last rows stay until the new ones are here
  return {
    page: mine.page, busy: mine.busy, failed: mine.failed,
    older: () => load(mine.page),
    retry: () => (mine.page ? load(mine.page) : setAttempt((n) => n + 1)),
  };
}

export function MineList({ mine, filtered, onPick }: { mine: Mine; filtered: boolean; onPick: (id: string) => void }) {
  const t = SAY();
  const { page, busy, failed } = mine;
  const note = "px-4 py-3 text-sm text-muted-foreground";
  return (
    <>
      <ul>
        {page?.messages.map((m) => (
          <li key={m.id} className="border-b last:border-b-0">
            <button type="button" data-mine={m.id} onClick={() => onPick(m.id)} className="flex min-h-11 w-full flex-col items-start gap-0.5 px-4 py-2 text-left text-sm focus-ring hover:bg-accent">
              <time dateTime={m.at} className="text-xs text-muted-foreground">{fmtTime(m.at)}</time>
              <span className="w-full break-words">{m.line}</span>
            </button>
          </li>
        ))}
      </ul>
      {busy && <p role="status" className={note}>{t.loading}</p>}
      {failed && (
        <div role="alert" className="flex flex-wrap items-center gap-3 px-4 py-3 text-sm">
          <p>{t.failed}</p>
          <Button type="button" variant="outline" className="min-h-11" onClick={mine.retry}>{t.retry}</Button>
        </div>
      )}
      {!busy && !failed && page && (
        <>
          {page.messages.length === 0 && <p role="status" className={note}>{filtered ? t.noMatch : t.none}</p>}
          {page.before !== null && <div className="px-4 py-2"><Button type="button" variant="outline" className="min-h-11 w-full" onClick={mine.older}>{t.older}</Button></div>}
          {page.state === "reading" && <p role="status" className={note}>{readingText()}</p>}
          <p className="px-4 py-3 text-xs text-muted-foreground">{t.gap}</p>
        </>
      )}
    </>
  );
}

export function MineDialog({ session, onClose }: { session: string; onClose: () => void }) {
  const t = SAY();
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  const [q, setQ] = useState("");
  const mine = useMine(session, q);
  useEffect(() => {
    const d = ref.current!;
    d.showModal();
    focusInitial(d);
  }, []);
  const pick = (message: string) => {
    ref.current?.close(); // first, so the jump can focus the message
    onClose();
    askLocate({ kind: "msg", id: message, words: "" });
  };
  return (
    <dialog ref={ref} aria-labelledby={id} onClose={onClose} className="m-auto w-[min(32rem,calc(100vw-1rem))] rounded-lg border border-border bg-card p-0 text-card-foreground shadow-lg backdrop:bg-black/50">
      <div className="flex h-[min(36rem,calc(100dvh-4rem))] flex-col">
        <div className="flex items-center justify-between gap-2 py-1 pr-1 pl-4">
          <h2 id={id} className="text-base font-semibold">{t.title}</h2>
          <button type="button" aria-label={t.close} onClick={onClose} className="inline-flex size-11 flex-none items-center justify-center rounded-md focus-ring hover:bg-accent"><X aria-hidden className="size-4" /></button>
        </div>
        <div className="border-b px-4 pb-3">
          <input type="search" value={q} onChange={(e) => setQ(e.target.value)} aria-label={t.filter} placeholder={t.filter}
            className="h-11 w-full rounded-md border border-input bg-transparent px-3 text-base focus-ring sm:text-sm dark:bg-input/30" />
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain"><MineList mine={mine} filtered={q.trim() !== ""} onPick={pick} /></div>
      </div>
    </dialog>
  );
}
