import { useSyncExternalStore } from "react";
import { currentLang, INTERFACE_INDONESIAN, setCurrentLang, type Lang } from "../../lang/lang.ts";

// The page's language: /api/meta says it (sync.meta.ts), this browser remembers it for the next first paint. Only App calls useLang(),
// and its redraw reaches the whole tree without remounting anything, so a half-written message stays. A `memo` component is skipped by
// that redraw, so one that shows words or numbers calls useLang() too.

/** localStorage key of the language the server said last. */
export const LANG_KEY = "cm-lang";
/** localStorage key that shows one language in this browser whatever the setting is ("id" or "en"): for looking at the translation before it is switched on. */
export const LANG_PREVIEW_KEY = "cm-lang-preview";

const listeners = new Set<() => void>();

function read(key: string): Lang | null {
  try {
    const v = localStorage.getItem(key);
    return v === "id" || v === "en" ? v : null;
  } catch {
    return null; // storage blocked: the language comes with the first /api/meta
  }
}

function show(lang: Lang): void {
  if (lang === currentLang() && document.documentElement.lang === lang) return;
  setCurrentLang(lang);
  document.documentElement.lang = lang;
  for (const f of listeners) f();
}

/** Before the first paint: the preview, else what the server said last time (`on` is a seam for tests). */
export const startLang = (on: boolean = INTERFACE_INDONESIAN): void => show(read(LANG_PREVIEW_KEY) ?? (on ? read(LANG_KEY) : null) ?? "en");

/** The server's language, at every /api/meta; undefined (an older server) changes nothing. */
export function serverLang(lang: Lang | undefined): void {
  if (!lang) return;
  if (read(LANG_KEY) !== lang) try { localStorage.setItem(LANG_KEY, lang); } catch { /* storage blocked: only the next first paint loses it */ }
  show(read(LANG_PREVIEW_KEY) ?? lang);
}

/** The language in use; the component is drawn again when it changes. */
export const useLang = (): Lang => useSyncExternalStore((f) => { listeners.add(f); return () => void listeners.delete(f); }, currentLang, currentLang);
