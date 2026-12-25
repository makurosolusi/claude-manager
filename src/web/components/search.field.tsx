// The one search box: magnifier, a clear button, Esc clears (as GitHub, Gmail and the platform search fields).
import { useId, useRef, type KeyboardEvent, type Ref } from "react";
import { Search, X } from "lucide-react";
import { cn } from "@/lib/cn.ts";
import { words } from "../../lang/lang.ts";

const SAY = words({ clear: "Clear search" }, { clear: "Hapus pencarian" });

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
}

/** Esc empties a filled field and goes no further; on an empty one it is left to the dialog or panel around it. */
export function searchKey(e: Pick<KeyboardEvent, "key" | "preventDefault" | "stopPropagation">, value: string, onChange: (v: string) => void): void {
  if (e.key !== "Escape" || !value) return;
  e.preventDefault();
  e.stopPropagation();
  onChange("");
}

export function SearchField({ value, onChange, label, placeholder, className, ref, onEnter, controls }: SearchFieldProps) {
  const id = useId();
  const own = useRef<HTMLInputElement | null>(null);
  const attach = (el: HTMLInputElement | null) => {
    own.current = el;
    if (typeof ref === "function") ref(el);
    else if (ref) ref.current = el;
  };
  return (
    <div className={cn("flex h-11 min-w-0 items-center gap-2 rounded-md border border-input bg-background pl-3 focus-within:ring-[3px] focus-within:ring-ring/50 sm:h-9 dark:bg-input/30", className)}>
      <Search aria-hidden className="size-4 shrink-0 text-muted-foreground" />
      <input ref={attach} id={id} type="search" value={value} aria-label={label} placeholder={placeholder ?? label}
        aria-controls={controls} onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && onEnter) { e.preventDefault(); onEnter(); }
          searchKey(e, value, onChange);
        }}
        className="h-full min-w-0 flex-1 bg-transparent text-sm outline-hidden placeholder:text-muted-foreground [&::-webkit-search-cancel-button]:appearance-none" />
      {value && (
        <button type="button" aria-label={SAY().clear} onClick={() => { onChange(""); own.current?.focus(); }}
          className="flex size-11 shrink-0 cursor-pointer items-center justify-center rounded-sm text-muted-foreground outline-hidden hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring sm:size-8">
          <X aria-hidden className="size-4" />
        </button>
      )}
    </div>
  );
}
