import { looksSecret } from "../claude/secret.mask.ts";
import { parseHost } from "../toolbox/toolbox.names.ts";
import { startProxy, systemNet, type ProxyNet } from "../toolbox/toolbox.proxy.ts";

// Reads one public web page for a hover card: title, site, description and icon as plain text and a data URL.
// Every hop goes through its own single-host proxy (toolbox.proxy.ts), which refuses this computer and its network.
// No cookies, no auth, no referrer. Rules: docs/plans/hover-cards.md, section 2.

const TIMEOUT_MS = 4000;
const REDIRECTS_MAX = 3;
const PAGE_MAX_BYTES = 256 * 1024;
const ICON_MAX_BYTES = 32 * 1024;
const QUERY_VALUE_MAX = 40;
/** A longer address is not read: the secret check is not made for text of any length. */
const ADDRESS_MAX = 2048;
/** Page text is cut to this before any regex sees it: the tag pattern is quadratic, and the server has one thread. */
const RAW_TEXT_MAX = 4096;
const TITLE_MAX = 200;
const SITE_MAX = 80;
const DESCRIPTION_MAX = 300;
const CACHE_MAX = 200;
const CACHE_OK_MS = 24 * 60 * 60 * 1000;
const CACHE_FAIL_MS = 10 * 60 * 1000;
const AGENT = "Mozilla/5.0 (compatible; link-preview)";
const REDIRECTS = new Set([301, 302, 303, 307, 308]);
const SECRET_KEY = /token|key|sig|code|auth|session|secret|passw|pwd|jwt|credential|otp/i;

export interface PageInfo { site: string; title?: string; description?: string; icon?: string }

/** `text` as an address a hover may contact; null when a rule refuses it. */
export function readableAddress(text: string): URL | null {
  if (text.length > ADDRESS_MAX) return null;
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return null; // not an address
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  // `port` is empty for the scheme's own port; parseHost refuses IP literals.
  if (url.username || url.password || !["", "80", "443"].includes(url.port) || !parseHost(url.hostname)) return null;
  url.hash = "";
  for (const [key, value] of url.searchParams) if (SECRET_KEY.test(key) || value.length > QUERY_VALUE_MAX) return null;
  let plain = url.href;
  try {
    plain = decodeURIComponent(plain);
  } catch {
    // a stray "%": the address is judged as written
  }
  return looksSecret(url.href) || looksSecret(plain) ? null : url;
}

const NAMED: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: "–", mdash: "—", hellip: "…", middot: "·", bull: "•",
  lsquo: "‘", rsquo: "’", ldquo: "“", rdquo: "”", laquo: "«", raquo: "»", copy: "©", reg: "®", trade: "™",
};

/** Page text made safe to show: entities decoded, tags, control and direction characters removed, whitespace collapsed, cut to `max`. */
export function plainText(raw: string, max: number): string | undefined {
  const text = raw
    .slice(0, RAW_TEXT_MAX)
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (all, ref: string) => {
      if (ref[0] !== "#") return NAMED[ref.toLowerCase()] ?? all;
      const code = /^#x/i.test(ref) ? Number.parseInt(ref.slice(2), 16) : Number(ref.slice(1));
      return code <= 0x10ffff ? String.fromCodePoint(code) : "";
    })
    .replace(/<\/?[a-z!][^>]*>/gi, " ")
    .replace(/[؜​‎‏‪-‮⁠⁦-⁩﻿]/g, "")
    .replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  const chars = [...text];
  return chars.length > max ? `${chars.slice(0, max - 1).join("")}…` : text || undefined;
}

function parsePage(html: string): { title?: string; site?: string; description?: string; icon?: string } {
  const meta = new Map<string, string>();
  let title = "";
  let titles = 0;
  let icon: string | undefined;
  new HTMLRewriter()
    .on("title", {
      element: () => void titles++,
      text: (t) => void (titles === 1 && title.length < RAW_TEXT_MAX && (title += t.text.slice(0, RAW_TEXT_MAX))),
    })
    .on("meta", {
      element: (el) => {
        const name = (el.getAttribute("property") ?? el.getAttribute("name"))?.toLowerCase();
        const content = el.getAttribute("content");
        if (name && content && !meta.has(name)) meta.set(name, content);
      },
    })
    .on("link", {
      element: (el) => {
        const rel = el.getAttribute("rel")?.toLowerCase().split(/\s+/);
        const href = el.getAttribute("href");
        if (!icon && href && rel?.includes("icon") && !/\.svg(\?|$)/i.test(href)) icon = href.replace(/&amp;/g, "&");
      },
    })
    .transform(html);
  const first = (max: number, ...values: (string | undefined)[]) => values.map((v) => (v ? plainText(v, max) : undefined)).find(Boolean);
  return {
    title: first(TITLE_MAX, meta.get("og:title"), meta.get("twitter:title"), title),
    site: first(SITE_MAX, meta.get("og:site_name")),
    description: first(DESCRIPTION_MAX, meta.get("og:description"), meta.get("twitter:description"), meta.get("description")),
    icon,
  };
}

/** The first `max` bytes of the body; `cut` says there was more. */
async function readBytes(res: Response, max: number): Promise<{ bytes: Buffer; cut: boolean }> {
  const chunks: Uint8Array[] = [];
  let length = 0;
  const reader = res.body?.getReader();
  while (reader && length <= max) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    length += value.length;
  }
  if (length > max) await reader!.cancel();
  return { bytes: Buffer.concat(chunks).subarray(0, max), cut: length > max };
}

function iconType(b: Buffer): string | null {
  if (b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (b.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return "image/jpeg";
  if (b.toString("latin1", 0, 4) === "RIFF" && b.toString("latin1", 8, 12) === "WEBP") return "image/webp";
  if (b.subarray(0, 4).equals(Buffer.from([0, 0, 1, 0]))) return "image/x-icon";
  return null;
}

/** Whether NO_PROXY may name `host`: Bun before 1.4.5 then fetches it directly, past the proxy's address check. Matches generously. */
function skipsProxy(host: string): boolean {
  return `${process.env.NO_PROXY ?? ""},${process.env.no_proxy ?? ""}`.toLowerCase().split(",").some((entry) => {
    const name = entry.trim().replace(/:\d+$/, "").replace(/^\*?\./, "");
    return name !== "" && (name === "*" || host.endsWith(name));
  });
}

/** GETs `address`, following up to REDIRECTS_MAX redirects with every rule rechecked, and hands the final answer to `use`. */
async function get<T>(address: string, accept: string, net: ProxyNet, signal: AbortSignal, use: (res: Response, url: URL) => Promise<T>): Promise<T | null> {
  let url = readableAddress(address);
  for (let hop = 0; url && hop <= REDIRECTS_MAX; hop++) {
    if (skipsProxy(url.hostname)) return null;
    const proxy = await startProxy([`${url.hostname}:${url.port || (url.protocol === "https:" ? 443 : 80)}`], net);
    try {
      const res = await fetch(url, {
        // Without respectNoProxy:false a NO_PROXY entry would skip the proxy, and with it the address check.
        proxy: { url: proxy.url, respectNoProxy: false },
        redirect: "manual",
        keepalive: false,
        signal,
        headers: { "user-agent": AGENT, accept, "accept-encoding": "identity" },
        // Bun unpacks a whole compressed answer before the size cap can act: a small one can fill the memory.
        decompress: false,
      });
      const location = REDIRECTS.has(res.status) ? res.headers.get("location") : null;
      if (location === null) {
        const packed = (res.headers.get("content-encoding") ?? "identity").trim().toLowerCase() !== "identity";
        if (res.ok && !packed) return await use(res, url);
        await res.body?.cancel();
        return null;
      }
      await res.body?.cancel();
      url = readableAddress(new URL(location, url).href);
    } finally {
      proxy.close();
    }
  }
  return null;
}

/** A failure says which host and what kind, never the address: its path and query are the chat's business. */
function warn(what: string, address: string, err: unknown): void {
  const e = err as { code?: string; name?: string };
  console.warn(`link.page: ${what} of ${new URL(address).hostname} failed: ${e.code ?? e.name ?? "unknown"}`);
}

async function readIcon(address: string, net: ProxyNet, signal: AbortSignal): Promise<string | undefined> {
  try {
    const icon = await get(address, "image/*", net, signal, async (res) => {
      const { bytes, cut } = await readBytes(res, ICON_MAX_BYTES);
      const type = cut ? null : iconType(bytes);
      return type ? `data:${type};base64,${bytes.toString("base64")}` : null;
    });
    return icon ?? undefined;
  } catch (err) {
    warn("icon read", address, err); // the card goes without an icon
    return undefined;
  }
}

function decoder(res: Response, bytes: Buffer): TextDecoder {
  const charset = /charset=["']?([\w-]+)/i.exec(res.headers.get("content-type") ?? "")?.[1]
    ?? /<meta[^>]+charset=["']?([\w-]+)/i.exec(bytes.toString("latin1", 0, 4096))?.[1];
  try {
    return new TextDecoder((charset ?? "utf-8") as ConstructorParameters<typeof TextDecoder>[0]);
  } catch {
    return new TextDecoder(); // an unknown charset name: read as UTF-8
  }
}

async function readPage(address: string, net: ProxyNet, signal: AbortSignal): Promise<PageInfo | null> {
  const page = await get(address, "text/html", net, signal, async (res, url) => {
    if (!/^\s*text\/html\b/i.test(res.headers.get("content-type") ?? "")) return null;
    const { bytes } = await readBytes(res, PAGE_MAX_BYTES);
    return { url, ...parsePage(decoder(res, bytes).decode(bytes)) };
  });
  if (!page) return null;
  const { url, icon: href, site, title, description } = page;
  let iconAt: string | null = null;
  try {
    iconAt = new URL(href ?? "/favicon.ico", url).href;
  } catch {
    // an unusable icon link in the page: no icon
  }
  const icon = iconAt ? await readIcon(iconAt, net, signal) : undefined;
  return { site: site ?? url.hostname.replace(/^www\./, ""), ...(title ? { title } : {}), ...(description ? { description } : {}), ...(icon ? { icon } : {}) };
}

/**
 * `read(address)`: the page's card fields, or null when a rule refuses the address or the read fails. Results are kept in
 * memory (a day; failures 10 minutes) and two reads of one address at once are one.
 */
export function makePageReader(opts: { net?: ProxyNet; timeoutMs?: number; now?: () => number } = {}) {
  const { net = systemNet, timeoutMs = TIMEOUT_MS, now = Date.now } = opts;
  const cache = new Map<string, { until: number; page: PageInfo | null }>();
  const pending = new Map<string, Promise<PageInfo | null>>();

  return function read(address: string): Promise<PageInfo | null> {
    const url = readableAddress(address)?.href;
    if (!url) return Promise.resolve(null);
    const hit = cache.get(url);
    if (hit && hit.until > now()) return Promise.resolve(hit.page);
    let reading = pending.get(url);
    if (!reading) {
      reading = readPage(url, net, AbortSignal.timeout(timeoutMs))
        .catch((err) => {
          warn("read", url, err); // the card stays plain
          return null;
        })
        .then((page) => {
          cache.delete(url);
          if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value!);
          cache.set(url, { until: now() + (page ? CACHE_OK_MS : CACHE_FAIL_MS), page });
          pending.delete(url);
          return page;
        });
      pending.set(url, reading);
    }
    return reading;
  };
}
