import { useEffect, useState } from "react";
import { useApi } from "../lib/api.ts";
import { EMPTY_FILTER, type Filter, type Suggestion } from "../lib/types.ts";
import { Button } from "../ui/button.tsx";

/** The Clean view filter for a suggestion. */
export const suggestionFilter = (s: Suggestion): Filter => ({ ...EMPTY_FILTER, status: s.filter.status, olderThanDays: String(s.filter.olderThanDays) });

/** Ready-made clean-ups from the server; picking one fills the filter and previews it through the usual clean preview. */
export function CleanSuggestions({ onPick }: { onPick: (f: Filter) => void }) {
  const api = useApi();
  const [list, setList] = useState<Suggestion[]>([]);
  // A failed load only means no shortcuts: the manual filter below still works.
  useEffect(() => { api.call<{ suggestions: Suggestion[] }>("GET", "/v1/admin/suggestions").then((r) => setList(r.suggestions)).catch(() => setList([])); }, [api]);
  if (list.length === 0) return null;
  return (
    <div className="flex flex-wrap items-center gap-2" aria-label="Suggested clean-ups">
      <span className="text-sm text-muted-foreground">Suggested:</span>
      {list.map((s) => <Button key={s.id} size="sm" variant="outline" onClick={() => onPick(suggestionFilter(s))}>{s.label} ({s.count})</Button>)}
    </div>
  );
}
