/** A token count as the owner reads it: "720k" / "1.2M", in Indonesian "720 rb" / "1,2 jt". Shared by host and page. */
export function shortTokens(n: number, lang: "id" | "en"): string {
  if (n < 1_000) return String(Math.round(n));
  const [value, unit] = n < 999_500 ? [Math.round(n / 1_000), lang === "id" ? " rb" : "k"] : [Math.round(n / 100_000) / 10, lang === "id" ? " jt" : "M"];
  return `${lang === "id" ? String(value).replace(".", ",") : value}${unit}`;
}

/** Like `shortTokens`, with two decimals from a million on ("1.28M", "10M"), so that a running count is seen to move. */
export function meterTokens(n: number, lang: "id" | "en"): string {
  if (n < 999_500) return shortTokens(n, lang);
  const value = String(Math.round(n / 10_000) / 100);
  return lang === "id" ? `${value.replace(".", ",")} jt` : `${value}M`;
}
