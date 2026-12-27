import { useState } from "react";
import { Brain } from "lucide-react";
import { Button } from "@/components/ui/button.tsx";

import { words } from "../../lang/lang.ts";

const SAY = words(
  { title: "Decisions", saving: "Saving…", save: "Save decision to brain" },
  { title: "Keputusan", saving: "Menyimpan…", save: "Simpan keputusan ke brain" },
);

/** One bullet under `## Decisions`: its key (for the API) and text. */
export interface Decision { key: string; text: string }

/** The bullets under "## Decisions" with "Save decision to brain": the project's brain keeps it for every manager. */
export function NoteDecisions({ items, canSave, onSave }: { items: readonly Decision[]; canSave: boolean; onSave: (key: string) => Promise<void> }) {
  const [busy, setBusy] = useState<string | null>(null);
  if (items.length === 0) return null;
  const save = async (key: string) => { setBusy(key); try { await onSave(key); } finally { setBusy(null); } };
  const t = SAY();
  return (
    <section aria-label={t.title} className="rounded-lg bg-card p-3">
      <h2 className="mb-2 flex items-center gap-1.5 text-ui font-medium"><Brain aria-hidden className="size-4 text-muted-foreground" />{t.title}</h2>
      <ul className="flex flex-col gap-1">
        {items.map((d) => (
          <li key={d.key} className="flex min-w-0 flex-wrap items-center gap-2 py-0.5">
            <span className="min-w-0 flex-1 text-sm [overflow-wrap:anywhere]">{d.text}</span>
            <Button size="xs" variant="outline" busy={busy === d.key && "write"} disabled={!canSave || busy !== null} onClick={() => void save(d.key)}>{busy === d.key ? t.saving : t.save}</Button>
          </li>
        ))}
      </ul>
    </section>
  );
}
