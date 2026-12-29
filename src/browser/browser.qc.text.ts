// Every text of the answer of `browser qc`, made safe in one place once the secrets in it are masked: page text can neither
// start a line of its own nor colour or turn the terminal, and is not longer than anyone reads.

/** So much of a text leaves the page: a secret is only known when it is whole, so it is masked before the text is cut. */
export const PAGE_TEXT_MAX = 2000;
const TEXT_MAX = 300;
/** Control characters, the two line separators and the marks that turn the direction of writing. */
const UNSAFE_RE = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]+/g;
/** What is compared or opened, never read as text: only made safe. */
const WHOLE = new Set(["href", "src", "id"]);

const safe = (text: string) => text.replace(UNSAFE_RE, " ");
const short = (text: string) => {
  const all = [...text];
  return all.length > TEXT_MAX ? all.slice(0, TEXT_MAX).join("") : text;
};

/** The same value with every string in it masked, made safe and cut, in that order. */
export function tidy<T>(value: T, mask: (text: string) => string, key = ""): T {
  const of = (v: unknown, k: string): unknown => {
    if (typeof v === "string") return WHOLE.has(k) ? safe(mask(v)) : short(safe(mask(v)));
    if (Array.isArray(v)) return v.map((one) => of(one, k));
    return v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([name, one]) => [name, of(one, name)])) : v;
  };
  return of(value, key) as T;
}
