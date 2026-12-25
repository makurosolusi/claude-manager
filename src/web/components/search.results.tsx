// What Tasks and "My requests" say about a search, and the magnifier that opens it in a card. The box itself is search.field.tsx.
import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Search } from "lucide-react";
import { TAP, TAP_ROW } from "@/components/card.actions.tsx";
import { SearchField } from "@/components/search.field.tsx";
import { Button } from "@/components/ui/button.tsx";
import { cn } from "@/lib/cn.ts";
import { fmtInt } from "@/lib/format.ts";
import { words } from "../../lang/lang.ts";

export const FIND_WORDS = words(
  { tasks: "Search tasks", requests: "Search requests", matches: (n: number) => `${fmtInt(n)} ${n === 1 ? "match" : "matches"}`, nothing: (q: string) => `Nothing matches “${q}”`, clear: "Clear" },
  { tasks: "Cari Tasks", requests: "Cari permintaan", matches: (n: number) => `${fmtInt(n)} cocok`, nothing: (q: string) => `Tidak ada yang cocok dengan “${q}”`, clear: "Hapus" },
);

/** How long typing rests before the search is run. */
export const SEARCH_DEBOUNCE_MS = 300;

export function NothingMatches({ q, onClear }: { q: string; onClear?: () => void }) {
  const t = FIND_WORDS();
  return (
    <div className={cn("flex min-w-0 flex-wrap items-center gap-2", TAP_ROW)}>
      <p role="status" className="min-w-0 text-xs break-words text-muted-foreground">{t.nothing(q.trim())}</p>
      {onClear && <Button type="button" size="xs" variant="outline" className={TAP} onClick={onClear}>{t.clear}</Button>}
    </div>
  );
}

export interface CardSearch {
  /** What was typed, "" while the search is closed. */
  q: string;
  button: ReactNode;
  /** The box, or nothing while closed: the card is no taller then. */
  field: ReactNode;
  clear: () => void;
}

/** A card's search: the button opens the box in place; a second press, or Esc on the empty box, closes and clears it. */
export function useCardSearch(label: string): CardSearch {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  useEffect(() => { if (open) input.current?.focus(); }, [open]);
  const close = () => { setOpen(false); setQ(""); };
  const onKeyDown = (e: KeyboardEvent) => {
    // A filled box empties itself and keeps the key; this one is Esc on an empty box.
    if (e.key !== "Escape") return;
    e.preventDefault();
    e.stopPropagation();
    close();
    toggle.current?.focus();
  };
  return {
    q,
    button: (
      <Button ref={toggle} type="button" size="icon-xs" variant="ghost" className={cn(TAP, "shrink-0 text-muted-foreground")} aria-label={label} title={label} aria-expanded={open} aria-controls={open ? id : undefined} onClick={() => (open ? close() : setOpen(true))}>
        <Search aria-hidden />
      </Button>
    ),
    field: open ? (
      <div id={id} className="min-w-0" onKeyDown={onKeyDown}>
        <SearchField ref={input} label={label} value={q} onChange={setQ} debounce={SEARCH_DEBOUNCE_MS} />
      </div>
    ) : null,
    clear: () => { setQ(""); input.current?.focus(); },
  };
}
