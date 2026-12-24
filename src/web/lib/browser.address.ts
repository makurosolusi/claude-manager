import { words } from "../../lang/lang.ts";

/** Where a new dashboard browser starts, and what a plain-text search goes to. */
export const GOOGLE_HOME = "https://www.google.com";
export const GOOGLE_SEARCH = "https://www.google.com/search?q=";

const SAY = words(
  { refused: "Only http and https addresses work here.", empty: "Type an address first." },
  { refused: "Hanya alamat http dan https yang bisa dibuka di sini.", empty: "Ketik alamat dulu." },
);

/** The English text shown when the address has a scheme other than http or https; the server checks again. */
export const NAV_REFUSED = SAY("en").refused;

const SCHEME = /^([a-z][a-z0-9+.-]*):/i;
/** "example.com:8080" is a host and port, not a scheme. */
const HOST_PORT = /^[^/\s:]+:\d+(?:[/?#]|$)/;
/** The host part of a bare address: before the first / ? # (and the :port). */
const HOST_OF = /^(\[[0-9a-f:]+\]|[^/?#\s:]+)/i;
const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

/** Loopback, .local and private IPv4 hosts run plain http; everything else gets https. */
function isLocalHost(host: string): boolean {
  const h = host.toLowerCase();
  if (h === "localhost" || h.endsWith(".localhost") || h === "[::1]") return true;
  const m = IPV4.exec(h);
  if (!m) return false;
  const [a, b] = [Number(m[1]), Number(m[2])];
  return a === 127 || a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31);
}

/** Looks like a host (has a dot, or is localhost / an IPv6 literal) rather than words to search for. */
function looksLikeHost(host: string): boolean {
  return host.includes(".") || host.toLowerCase() === "localhost" || host.startsWith("[");
}

/** The page a new browser opens: what was typed (a refused address goes as typed, the server says why), or Google when the field is empty. */
export function startPageOf(text: string): string {
  if (!text.trim()) return GOOGLE_HOME;
  const a = addressOf(text);
  return "url" in a ? a.url : text;
}

/**
 * What the owner typed in an address box: a URL to open, or why it cannot be sent.
 * http(s) URLs pass unchanged; a bare host gets a scheme (http for local and private hosts, https otherwise);
 * anything else with spaces or no dot is a Google search; other schemes (javascript:, file:, data:) are refused.
 */
export function addressOf(text: string): { url: string } | { error: string } {
  const t = text.trim();
  if (!t) return { error: SAY().empty };
  const scheme = HOST_PORT.test(t) ? undefined : SCHEME.exec(t)?.[1]?.toLowerCase();
  if (scheme === "http" || scheme === "https") return { url: t };
  if (scheme !== undefined) return /^[a-z][a-z0-9+.-]*:\/\//i.test(t) || !/\s/.test(t) ? { error: SAY().refused } : { url: GOOGLE_SEARCH + encodeURIComponent(t) };
  const host = HOST_OF.exec(t)?.[1] ?? "";
  if (/\s/.test(t) || !looksLikeHost(host)) return { url: GOOGLE_SEARCH + encodeURIComponent(t) };
  return { url: `${isLocalHost(host) ? "http" : "https"}://${t}` };
}
