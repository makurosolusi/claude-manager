// What he waved away, remembered in one way. Each place says at its call how long that lasts.

/** `page`: until the page is loaded again. `tab`: also after a reload, until this tab is closed. `browser`: for good, in this browser. */
export type Lasts = "page" | "tab" | "browser";

const page = new Map<string, string>();
const storeOf = (lasts: Exclude<Lasts, "page">): Storage | undefined => (lasts === "tab" ? globalThis.sessionStorage : globalThis.localStorage);

/** One word kept under `key`: the newest thing he dismissed there, or just that he did. */
export function dismissedMark(lasts: Lasts, key: string) {
  return {
    get(): string | null {
      if (lasts === "page") return page.get(key) ?? null;
      try { return storeOf(lasts)?.getItem(key) ?? null; } catch { return null; } // storage blocked: it shows
    },
    /** False when the browser did not keep it: it shows again after a reload. */
    set(mark: string): boolean {
      if (lasts === "page") { page.set(key, mark); return true; }
      try { const s = storeOf(lasts); s?.setItem(key, mark); return !!s; } catch (e) { console.warn(`could not remember a dismissal (${key}): ${(e as Error).message}`); return false; }
    },
  };
}

/** Several things kept under `key`, each by a name of its own. */
export function dismissedKeys(lasts: Lasts, key: string) {
  const mark = dismissedMark(lasts, key);
  const all = (): Set<string> => {
    try {
      const list: unknown = JSON.parse(mark.get() ?? "[]");
      return new Set(Array.isArray(list) ? list as string[] : []);
    } catch { return new Set(); } // an unreadable list means nothing is dismissed yet
  };
  return { all, has: (name: string): boolean => all().has(name), add: (name: string): boolean => mark.set(JSON.stringify([...all().add(name)])) };
}
