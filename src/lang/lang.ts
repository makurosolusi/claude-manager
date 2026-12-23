// The languages of the interface and the shape of every word table (docs/plans/indonesian-interface.md). Used by the page and the
// host, so nothing here may import React, node or the config.

export type Lang = "en" | "id";

/** Whether an Indonesian owner sees the interface in Indonesian. Off until every task of wave 1 is merged and looked at; off again is the way back. */
export const INTERFACE_INDONESIAN = false;

/** The names an Indonesian "Managers write to me in" (`ownerLanguage`) goes by. */
const INDONESIAN_RE = /^(?:id|ind|indonesia|indonesian|bahasa)\b/i;
export const namesIndonesian = (ownerLanguage: string | null | undefined): boolean => INDONESIAN_RE.test(ownerLanguage?.trim() ?? "");

/** The interface's language for the owner's setting; any other language gets English. `on` is a seam for tests. */
export const langOf = (ownerLanguage: string | null | undefined, on: boolean = INTERFACE_INDONESIAN): Lang => (on && namesIndonesian(ownerLanguage) ? "id" : "en");

/** The language in use. Only the page changes it (src/web/lib/lang.use.ts); in the host it stays English. */
let current: Lang = "en";
export const currentLang = (): Lang => current;
export const setCurrentLang = (lang: Lang): void => { current = lang; };

/** The shape of `T` with any text in it: same keys, and functions with the same arguments. */
export type Same<T> = T extends string ? string : T extends (...a: infer A) => infer R ? (...a: A) => Same<R> : { readonly [K in keyof T]: Same<T[K]> };

/** Every table made so far, so test/web.lang.test.ts can check them all. */
export const TABLES: { en: unknown; id: unknown }[] = [];

/**
 * One table of words in both languages. The Indonesian side must have exactly the keys of the English one, and functions that take the
 * same arguments (`tsc` fails otherwise); it may leave out trailing arguments it has no use for. Call the result while drawing, never
 * at load: `const t = SAY();`.
 */
export function words<T>(en: T, id: NoInfer<Same<T>>): (lang?: Lang) => Same<T> {
  TABLES.push({ en, id });
  return (lang = current) => (lang === "id" ? id : (en as Same<T>));
}
