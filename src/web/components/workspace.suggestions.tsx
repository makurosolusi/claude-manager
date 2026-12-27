import { Lightbulb, X } from "lucide-react";
import { IconButton } from "@/components/workspace.panel.ui.tsx";
import type { Suggestion } from "@/lib/workspace.shells.ts";
import { words } from "../../lang/lang.ts";
import { personName } from "../../host/manager.people.ts";

const FOCUS = "focus-ring";
const SAY = words(
  { region: "Suggested commands", suggests: (by: string) => `${by} suggests:`, run: "Run", copy: "Copy", dismiss: "Dismiss suggestion" },
  { region: "Perintah yang disarankan", suggests: (by) => `${by} menyarankan:`, run: "Jalankan", copy: "Salin", dismiss: "Tutup saran" },
);

/** Suggestions still offered at `now` (they expire after 30 minutes); pure. */
export const liveSuggestions = (items: readonly Suggestion[] | undefined, now: number): Suggestion[] => (items ?? []).filter((s) => s.expiresAt > now);

/** Chips above a terminal: what an agent suggests, with Run (the owner's own click types it and presses Enter), Copy and a dismiss. */
export function SuggestionChips({ items, onRun, onCopy, onDismiss }: { items: readonly Suggestion[]; onRun: (s: Suggestion) => void; onCopy: (s: Suggestion) => void; onDismiss: (s: Suggestion) => void }) {
  if (items.length === 0) return null;
  const t = SAY();
  return (
    <div role="region" aria-label={t.region}className="flex flex-none flex-col border-b bg-muted/40">
      {items.map((s) => (
        <div key={s.id} data-suggestion={s.id} className="flex flex-wrap items-center gap-x-2 gap-y-1 px-3 py-1.5 text-[13px]">
          <Lightbulb aria-hidden className="size-3.5 flex-none text-tone-info-fg" />
          <span className="min-w-0 flex-1 [overflow-wrap:anywhere]"><span className="font-medium">{t.suggests(personName(s.by))}</span> <code className="font-mono">{s.command}</code></span>
          <button type="button" onClick={() => onRun(s)} className={`rounded-md border px-2 py-0.5 text-xs font-medium hover:bg-accent max-sm:min-h-11 ${FOCUS}`}>{t.run}</button>
          <button type="button" onClick={() => onCopy(s)} className={`rounded-md border px-2 py-0.5 text-xs font-medium hover:bg-accent max-sm:min-h-11 ${FOCUS}`}>{t.copy}</button>
          <IconButton label={t.dismiss}onClick={() => onDismiss(s)} className="size-6"><X aria-hidden className="size-3" /></IconButton>
        </div>
      ))}
    </div>
  );
}
