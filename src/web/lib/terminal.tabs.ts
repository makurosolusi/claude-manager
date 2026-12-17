import { useCallback, useState } from "react";

// Names the owner gives terminal tabs: kept in sessionStorage per shell id, so they last as long as the browser tab.

const KEY = "terminal.tab.names";
const MAX_NAME = 60;

type Store = Pick<Storage, "getItem" | "setItem">;

export const readNames = (store: Store | undefined = typeof sessionStorage === "undefined" ? undefined : sessionStorage): Record<string, string> => {
  try { return JSON.parse(store?.getItem(KEY) ?? "{}") as Record<string, string>; } catch { return {}; } // unreadable or private mode: no custom names
};

/** The new name set: a trimmed non-empty `name` is kept (cut to 60 characters), an empty one removes the custom name. */
export function withName(names: Record<string, string>, id: string, name: string): Record<string, string> {
  const { [id]: _old, ...rest } = names;
  const clean = name.trim().slice(0, MAX_NAME);
  return clean ? { ...rest, [id]: clean } : rest;
}

/** Custom tab names by shell id, and a setter that saves them for the session. */
export function useTabNames() {
  const [names, setNames] = useState(() => readNames());
  const rename = useCallback((id: string, name: string) => setNames((n) => {
    const next = withName(n, id, name);
    try { sessionStorage.setItem(KEY, JSON.stringify(next)); } catch { /* storage full or blocked: the name lasts until reload */ }
    return next;
  }), []);
  return { names, rename };
}
