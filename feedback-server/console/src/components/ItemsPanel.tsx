import { useMemo, useState } from "react";
import { bulk, mergeSelected, trashWithUndo } from "../lib/actions.ts";
import { useApi } from "../lib/api.ts";
import { toggle, toggleAll } from "../lib/query.ts";
import { EMPTY_FILTER, type Filter, type SortKey } from "../lib/types.ts";
import { Button } from "../ui/button.tsx";
import { BulkBar, type BulkRequest } from "./BulkBar.tsx";
import { ItemFilters } from "./ItemFilters.tsx";
import { ItemsTable } from "./ItemsTable.tsx";
import { useNotify } from "./Toasts.tsx";
import { useItemList } from "./useItemList.ts";

/** The list (mode "list") or the trash (mode "trash"): filters, sort, rows with checkboxes, bulk actions and "load more". */
export function ItemsPanel({ mode, onOpen }: { mode: "list" | "trash"; onOpen: (id: number) => void }) {
  const api = useApi();
  const notify = useNotify();
  const [filter, setFilter] = useState<Filter>(EMPTY_FILTER);
  const [sort, setSort] = useState<SortKey>("createdAt");
  const [order, setOrder] = useState<"asc" | "desc">("desc");
  const [selected, setSelected] = useState<Set<number>>(new Set());
  // The trash is the same list with the status fixed; the other filters still apply.
  const effective = useMemo(() => (mode === "trash" ? { ...filter, status: "trash" } : filter), [mode, filter]);
  const list = useItemList(effective, sort, order);

  const refresh = () => { setSelected(new Set()); list.reload(); };
  const run = async (r: BulkRequest) => {
    const ids = [...selected];
    if (r.action === "trash") await trashWithUndo(api, ids, notify, refresh);
    else if (r.action === "merge") await mergeSelected(api, ids, notify, refresh);
    else if (r.action === "delete-forever" && !window.confirm(`Delete ${ids.length} item(s) forever? This cannot be undone.`)) return;
    else await bulk(api, { ids, ...r }, notify, refresh);
  };

  return (
    <section className="flex flex-col gap-3">
      <ItemFilters filter={filter} sort={sort} order={order} hideStatus={mode === "trash"} onFilter={(f) => { setFilter(f); setSelected(new Set()); }} onSort={(s, o) => { setSort(s); setOrder(o); }} />
      <BulkBar count={selected.size} mode={mode} onRun={run} onClear={() => setSelected(new Set())} />
      {list.error && <p role="alert" className="text-sm text-destructive">{list.error}</p>}
      <ItemsTable items={list.items} selected={selected} onToggle={(id) => setSelected(toggle(selected, id))} onToggleAll={() => setSelected(toggleAll(selected, list.items.map((i) => i.id)))} onOpen={onOpen} />
      <div className="flex items-center gap-3 text-sm text-muted-foreground">
        <span>{list.loading ? "Loading…" : `${list.items.length} shown`}</span>
        {list.hasMore && <Button size="sm" variant="outline" onClick={() => void list.more()}>Load more</Button>}
      </div>
    </section>
  );
}
