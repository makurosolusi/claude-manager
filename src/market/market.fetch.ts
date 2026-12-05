import { MarketError, type MarketDeps } from "./market.types.ts";

/** Response size caps by kind (PLAN/plan.market-client.md §3); a body past its cap aborts the read. */
export const SIZE_CAPS = {
  wellKnown: 16 * 1024,
  index: 5 * 1024 * 1024,
  list: 1024 * 1024,
  manifest: 16 * 1024,
  file: 256 * 1024,
  icon: 100 * 1024,
} as const;
export type FetchKind = keyof typeof SIZE_CAPS;

export const FETCH_TIMEOUT_MS = 10_000;
const MAX_REDIRECTS = 3;
const LOCAL_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);

export interface MarketResponse {
  status: number;
  headers: Headers;
  bytes: Uint8Array;
}

export interface GetOptions {
  headers?: Record<string, string>;
  deps?: MarketDeps;
}

/** Normalises a market base URL: https only (http for loopback development), no credentials, no trailing slash. */
export function normalizeMarketUrl(raw: string): string {
  if (!URL.canParse(raw)) throw new MarketError("bad-url", `"${raw}" is not a URL`);
  const u = new URL(raw);
  const local = LOCAL_HOSTS.has(u.hostname);
  if (u.protocol !== "https:" && !(u.protocol === "http:" && local))
    throw new MarketError("bad-url", `${u.host}: only https:// is allowed (http:// only for localhost)`);
  if (u.username || u.password) throw new MarketError("bad-url", `${u.host}: credentials in the URL are not allowed`);
  return `${u.origin}${u.pathname}`.replace(/\/+$/, "");
}

/** Reads at most `cap` bytes; a longer body throws "too-large" and the stream is cancelled. */
export async function readCapped(res: Response, cap: number, where: string): Promise<Uint8Array> {
  const declared = Number(res.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > cap) {
    await res.body?.cancel();
    throw new MarketError("too-large", `${where}: ${declared} bytes exceeds the ${cap} byte limit`);
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  const reader = res.body?.getReader();
  while (reader) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > cap) {
      await reader.cancel();
      throw new MarketError("too-large", `${where}: response exceeds the ${cap} byte limit`);
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

/**
 * GET `path` under the market `base`: timeout, size cap, same-origin redirects only, errors carry host + path + status.
 * A 304 returns an empty body for the caller's cache; any other non-2xx throws "status".
 */
export async function marketGet(base: string, path: string, kind: FetchKind, opts: GetOptions = {}): Promise<MarketResponse> {
  const fetchFn = opts.deps?.fetchFn ?? fetch;
  const root = normalizeMarketUrl(base);
  const origin = new URL(root).origin;
  let url = new URL(`${root}${path}`);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const where = `${url.host}${url.pathname}`;
    let res: Response;
    try {
      res = await fetchFn(url, { headers: opts.headers, redirect: "manual", signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
    } catch (err) {
      throw new MarketError("network", `${where}: ${(err as Error).message}`, { cause: err });
    }
    if (res.status >= 300 && res.status < 400 && res.status !== 304) {
      const loc = res.headers.get("location");
      await res.body?.cancel();
      const next = loc && URL.canParse(loc, url) ? new URL(loc, url) : null;
      if (!next || next.origin !== origin) throw new MarketError("redirect", `${where}: redirect to ${next?.host ?? "an invalid location"} refused (same host only)`);
      url = next;
      continue;
    }
    if (res.status === 304) return { status: 304, headers: res.headers, bytes: new Uint8Array() };
    if (!res.ok) {
      await res.body?.cancel();
      throw new MarketError("status", `${where}: HTTP ${res.status}`, { status: res.status });
    }
    return { status: res.status, headers: res.headers, bytes: await readCapped(res, SIZE_CAPS[kind], where) };
  }
  throw new MarketError("redirect", `${url.host}${url.pathname}: more than ${MAX_REDIRECTS} redirects`);
}

/** `marketGet` for a JSON body; the caller feeds `json` to a contract parser (nothing passes through unchecked). `json` is undefined on a 304. */
export async function marketGetJson(base: string, path: string, kind: FetchKind, opts: GetOptions = {}): Promise<{ res: MarketResponse; json: unknown }> {
  const res = await marketGet(base, path, kind, opts);
  if (res.status === 304) return { res, json: undefined };
  try {
    return { res, json: JSON.parse(new TextDecoder().decode(res.bytes)) };
  } catch (err) {
    throw new MarketError("bad-response", `${new URL(base).host}${path}: not valid JSON`, { cause: err });
  }
}
