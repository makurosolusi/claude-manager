import { useCallback, useEffect, useRef, useState } from "react";
import { errorText, useApi } from "../lib/api.ts";
import { listPath } from "../lib/query.ts";
import { type Filter, type Item, type ItemList, type SortKey } from "../lib/types.ts";

/** The pending search text is applied after this pause, so a request does not go out for every key. */
const SEARCH_DEBOUNCE_MS = 250;

/** Loads the item list for a filter and sort; `more` appends the next cursor page; `reload` starts again from the first page. */
export function useItemList(filter: Filter, sort: SortKey, order: "asc" | "desc") {
  const api = useApi();
  const [items, setItems] = useState<Item[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // A response from an older query must not overwrite a newer one.
  const seq = useRef(0);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    const mine = ++seq.current;
    setLoading(true);
    const timer = setTimeout(() => {
      api.call<ItemList>("GET", listPath({ filter, sort, order }))
        .then((r) => { if (mine === seq.current) { setItems(r.items); setCursor(r.nextCursor); setError(null); } })
        .catch((e: unknown) => { if (mine === seq.current) setError(errorText(e)); })
        .finally(() => { if (mine === seq.current) setLoading(false); });
    }, SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [api, filter, sort, order, tick]);

  const more = useCallback(async () => {
    if (!cursor) return;
    try {
      const r = await api.call<ItemList>("GET", listPath({ filter, sort, order, cursor }));
      setItems((all) => [...all, ...r.items]);
      setCursor(r.nextCursor);
    } catch (e) {
      setError(errorText(e));
    }
  }, [api, cursor, filter, sort, order]);

  const reload = useCallback(() => setTick((t) => t + 1), []);
  return { items, loading, error, hasMore: cursor !== null, more, reload };
}
