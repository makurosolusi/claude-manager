import { Lightbulb, X } from "lucide-react";
import { IconButton } from "@/components/workspace.panel.ui.tsx";
import type { Suggestion } from "@/lib/workspace.shells.ts";

const FOCUS = "focus-ring";

/** Suggestions still offered at `now` (they expire after 30 minutes); pure. */
export const liveSuggestions = (items: readonly Suggestion[] | undefined, now: number): Suggestion[] => (items ?? []).filter((s) => s.expiresAt > now);

/** Chips above a terminal: what an agent suggests, with Run (the owner's own click types it and presses Enter), Copy and a dismiss. */
export function SuggestionChips({ items, onRun, onCopy, onDismiss }: { items: readonly Suggestion[]; onRun: (s: Suggestion) => void; onCopy: (s: Suggestion) => void; onDismiss: (s: Suggestion) => void }) {
  if (items.length === 0) return null;
  return (
    <div role="region" aria-label="Suggested commands" className="flex flex-none flex-col border-b bg-muted/40">
      {items.map((s) => (
        <div key={s.id} data-suggestion={s.id} className="flex flex-wrap items-center gap-x-2 gap-y-1 px-3 py-1.5 text-[13px]">
          <Lightbulb aria-hidden className="size-3.5 flex-none text-tone-info-fg" />
          <span className="min-w-0 flex-1 [overflow-wrap:anywhere]"><span className="font-medium">{s.by} suggests:</span> <code className="font-mono">{s.command}</code></span>
          <button type="button" onClick={() => onRun(s)} className={`rounded-md border px-2 py-0.5 text-xs font-medium hover:bg-accent max-sm:min-h-11 ${FOCUS}`}>Run</button>
          <button type="button" onClick={() => onCopy(s)} className={`rounded-md border px-2 py-0.5 text-xs font-medium hover:bg-accent max-sm:min-h-11 ${FOCUS}`}>Copy</button>
          <IconButton label="Dismiss suggestion" onClick={() => onDismiss(s)} className="size-6"><X aria-hidden className="size-3" /></IconButton>
        </div>
      ))}
    </div>
  );
}
