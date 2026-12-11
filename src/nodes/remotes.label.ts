// A remote's readable laptop name: http://<label>.localhost:<port>/. No imports, so the web bundle can use it too.

/** Longest DNS label (RFC 1035). */
const DNS_LABEL_MAX = 63;
const DNS_LABEL_FALLBACK = "remote";

/** `name` as one DNS label: lowercase, anything outside a-z0-9 becomes '-', repeats collapsed, no '-' at either end, at most 63 chars; "remote" when nothing is left. */
export function dnsLabel(name: string): string {
  const label = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, DNS_LABEL_MAX).replace(/^-+|-+$/g, "");
  return label || DNS_LABEL_FALLBACK;
}

/** The tunnel address by name; browsers resolve *.localhost to loopback (Safari on a Mac whose resolver lacks *.localhost does not, see docs/nodes.md). */
export const nameUrl = (name: string, port: number): string => `http://${dnsLabel(name)}.localhost:${port}/`;
/** The same tunnel by IP, for browsers that cannot resolve *.localhost. */
export const ipUrl = (port: number): string => `http://127.0.0.1:${port}/`;
