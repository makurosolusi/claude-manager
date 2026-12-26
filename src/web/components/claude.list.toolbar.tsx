import { useState } from "react";
import { Input } from "@/components/ui/input.tsx";
import { claudeHref, type ClaudeTab } from "@/lib/claude.params.ts";
import { cn } from "@/lib/cn.ts";
import { CHIP_FILL, CHIP_ON } from "@/lib/chip.style.ts";
import { UI_ICON } from "@/lib/icon.map.ts";
import { PAGE_SAY } from "@/lib/claude.page.words.ts";

/** A source filter chip; `id` null is "All". */
export interface SourceChip { id: string; label: string }

const CHIP = "inline-flex min-h-11 items-center rounded-full px-3 text-xs outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring max-sm:min-w-11 max-sm:justify-center sm:min-h-7";

/**
 * Search box bound to the `q` hash param (replaced, so typing adds no history entries) plus optional source chips.
 * Filtering happens in the caller: pass `q` to `matchesQuery` and `source` to your own filter.
 */
export function ClaudeListToolbar({ tab, project, q, placeholder = PAGE_SAY().search, chips = [], source, onSource }: {
  tab: ClaudeTab; project: string | undefined; q: string; placeholder?: string;
  chips?: SourceChip[]; source?: string | null; onSource?: (id: string | null) => void;
}) {
  // Local text so a trailing space survives while typing; the URL keeps the trimmed value.
  const [text, setText] = useState(q);
  const Search = UI_ICON.search;
  return (
    <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
      <label className="relative flex min-w-0 items-center sm:w-72">
        <Search aria-hidden className="pointer-events-none absolute left-2 size-4 text-muted-foreground" />
        <Input
          type="search" aria-label={placeholder} placeholder={placeholder} value={text} className="h-11 pl-8 sm:h-8"
          onChange={(e) => { setText(e.target.value); location.replace(claudeHref(tab, project, e.target.value)); }}
        />
      </label>
      {chips.length > 0 && onSource && (
        <div role="group" aria-label={PAGE_SAY().filterBySource} className="flex flex-wrap gap-1.5">
          {[{ id: null, label: PAGE_SAY().all }, ...chips].map((c) => (
            <button
              key={c.id ?? ""} type="button" aria-pressed={(source ?? null) === c.id} onClick={() => onSource(c.id)}
              className={cn(CHIP, (source ?? null) === c.id ? CHIP_ON : cn("text-muted-foreground hover:text-foreground", CHIP_FILL))}
            >{c.label}</button>
          ))}
        </div>
      )}
    </div>
  );
}
