// The one search box: magnifier, a clear button, Esc clears (as GitHub, Gmail and the platform search fields).
import { useEffect, useId, useRef, useState, type KeyboardEvent, type Ref } from "react";
import { Search, X } from "lucide-react";
import { cn } from "@/lib/cn.ts";
import { words } from "../../lang/lang.ts";

const SAY = words({ clear: "Clear search" }, { clear: "Kosongkan pencarian" });

export interface SearchFieldProps {
  value: string;
  onChange: (value: string) => void;
  /** The accessible name ("Search settings"). */
  label: string;
  placeholder?: string;
  /** Classes of the box around the field (width, borders). */
  className?: string;
  ref?: Ref<HTMLInputElement>;
  /** Enter was pressed, e.g. to open the first result. */
  onEnter?: () => void;
  /** Id of the list the search fills. */
  controls?: string;
  id?: string;
  /** The page moves here on "/": show the key while the field is empty. The page owns the listener. */
  shortcut?: boolean;
  /** Pass typed text on after this pause (emptying is passed on at once). */
  debounce?: number;
}

/** Esc empties a filled field and goes no further; on an empty one it is left to the dialog or panel around it. */
export function searchKey(e: Pick<KeyboardEvent, "key" | "preventDefault" | "stopPropagation">, value: string, onChange: (v: string) => void): void {
  if (e.key !== "Escape" || !value) return;
  e.preventDefault();
  e.stopPropagation();
  onChange("");
}

/** What the field shows and how typing leaves it: straight through, or held for `debounce` ms. */
function useDebounced(value: string, onChange: (v: string) => void, debounce: number | undefined): [string, (v: string) => void] {
  const [text, setText] = useState(value);
  const sent = useRef(value);
  const change = useRef(onChange);
  change.current = onChange;
  // Changed elsewhere (Reset, Back, a link): show that. What this field sent itself must not undo newer typing.
  useEffect(() => { if (value !== sent.current) { sent.current = value; setText(value); } }, [value]);
  useEffect(() => {
    if (debounce === undefined || text === sent.current) return;
    const t = setTimeout(() => { sent.current = text; change.current(text); }, text ? debounce : 0);
    return () => clearTimeout(t);
  }, [text, debounce]);
  return debounce === undefined ? [value, onChange] : [text, setText];
}

export function SearchField({ value, onChange, label, placeholder, className, ref, onEnter, controls, id, shortcut, debounce }: SearchFieldProps) {
  const autoId = useId();
  const [shown, type] = useDebounced(value, onChange, debounce);
  const own = useRef<HTMLInputElement | null>(null);
  const attach = (el: HTMLInputElement | null) => {
    own.current = el;
    if (typeof ref === "function") ref(el);
    else if (ref) ref.current = el;
  };
  return (
    <div className={cn("flex h-11 min-w-0 items-center gap-2 rounded-md border border-input bg-background pl-3 focus-within:ring-[3px] focus-within:ring-ring/50 sm:h-9 dark:bg-input/30", className)}>
      <Search aria-hidden className="size-4 shrink-0 text-muted-foreground" />
      <input ref={attach} id={id ?? autoId} type="search" value={shown} aria-label={label} placeholder={placeholder ?? label}
        aria-controls={controls} aria-keyshortcuts={shortcut ? "/" : undefined} onChange={(e) => type(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && onEnter) { e.preventDefault(); onEnter(); }
          searchKey(e, shown, type);
        }}
        className="h-full min-w-0 flex-1 bg-transparent text-sm outline-hidden placeholder:text-muted-foreground [&::-webkit-search-cancel-button]:appearance-none" />
      {shortcut && !shown && <kbd aria-hidden className="mr-2 shrink-0 rounded bg-foreground/[0.06] px-1.5 font-mono text-[11px] text-muted-foreground max-sm:hidden [@media(pointer:coarse)]:hidden">/</kbd>}
      {shown && (
        <button type="button" aria-label={SAY().clear} onClick={() => { type(""); own.current?.focus(); }}
          className="flex size-11 shrink-0 cursor-pointer items-center justify-center rounded-sm text-muted-foreground outline-hidden hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring sm:size-8">
          <X aria-hidden className="size-4" />
        </button>
      )}
    </div>
  );
}
