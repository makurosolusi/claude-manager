import { useState } from "react";
import { errorText, useApi } from "../lib/api.ts";
import { fmtDate } from "../lib/format.ts";
import { filterBody, hasFilter } from "../lib/query.ts";
import { EMPTY_FILTER, type CleanPreview, type Filter } from "../lib/types.ts";
import { Button } from "../ui/button.tsx";
import { Input } from "../ui/input.tsx";
import { CleanSuggestions } from "./CleanSuggestions.tsx";
import { ItemFilters } from "./ItemFilters.tsx";
import { useNotify } from "./Toasts.tsx";

/** The preview of a clean-up: how many items match and a few samples. Text only. */
export function CleanPreviewView({ preview, onApply }: { preview: CleanPreview; onApply: () => void }) {
  return (
    <div className="flex flex-col gap-2 rounded-md border p-3">
      <p className="font-medium">{preview.count === 0 ? "Nothing matches." : `${preview.count} item${preview.count === 1 ? "" : "s"} would move to the trash.`}</p>
      <ul className="text-sm text-muted-foreground">
        {preview.samples.map((s) => <li key={s.id}>#{s.id} {s.title} <span className="text-fg-subtle">({s.status}, {fmtDate(s.createdAt)})</span></li>)}
      </ul>
      {preview.count > preview.samples.length && <p className="text-sm text-muted-foreground">…and {preview.count - preview.samples.length} more.</p>}
      <div><Button variant="destructive" disabled={preview.count === 0} onClick={onApply}>Move {preview.count} to the trash</Button></div>
    </div>
  );
}

/** Clean-up: set a filter, preview what matches (dry run), then apply. Applying only moves items to the trash. */
export function CleanView({ onTrashed }: { onTrashed?: () => void }) {
  const api = useApi();
  const notify = useNotify();
  const [filter, setFilter] = useState<Filter>(EMPTY_FILTER);
  const [preview, setPreview] = useState<CleanPreview | null>(null);
  const change = (f: Filter) => { setFilter(f); setPreview(null); };
  const run = async (dryRun: boolean, f: Filter = filter) => {
    try {
      const r = await api.call<CleanPreview | { dryRun: false; trashed: number }>("POST", "/v1/admin/clean", { filter: filterBody(f), dryRun });
      if (r.dryRun) setPreview(r);
      else { notify({ text: `Moved ${r.trashed} to the trash` }); setPreview(null); onTrashed?.(); }
    } catch (e) {
      notify({ text: errorText(e), tone: "error" });
    }
  };
  return (
    <section className="flex flex-col gap-3">
      <p className="text-sm text-muted-foreground">Pick a filter, preview the matches, then move them to the trash (30 days to restore them).</p>
      <CleanSuggestions onPick={(f) => { setFilter(f); void run(true, f); }} />
      <ItemFilters filter={filter} onFilter={change} />
      <label className="flex items-center gap-2 text-sm">Older than
        <Input className="w-20" type="number" min={1} aria-label="Older than days" value={filter.olderThanDays} onChange={(e) => change({ ...filter, olderThanDays: e.target.value })} /> days
      </label>
      <div><Button variant="outline" disabled={!hasFilter(filter)} onClick={() => void run(true)}>Preview</Button></div>
      {preview && <CleanPreviewView preview={preview} onApply={() => void run(false)} />}
    </section>
  );
}
