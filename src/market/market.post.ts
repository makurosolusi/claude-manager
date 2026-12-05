import { FETCH_TIMEOUT_MS, normalizeMarketUrl, readCapped, SIZE_CAPS } from "./market.fetch.ts";
import { MarketError, type MarketDeps } from "./market.types.ts";

// Authenticated calls to a market's author API (publish, lint, read-back). Unlike marketGet, no redirect is ever
// followed (a Bearer token must not travel to a second URL) and an error body is parsed, so the caller can act on
// `slug_taken` or `version_exists`. The token goes only into the Authorization header: never a message or a URL.

export type AuthedMethod = "GET" | "POST" | "PATCH";

export interface AuthedOptions {
  token: string;
  method?: AuthedMethod;
  /** JSON body (POST/PATCH). */
  body?: unknown;
  deps?: MarketDeps;
}

/** A market refusal with its parsed error body: `apiCode` (e.g. "slug_taken"), the field, and Retry-After seconds on a 429. */
export class MarketApiError extends MarketError {
  constructor(
    message: string,
    status: number,
    readonly apiCode: string | undefined,
    readonly field: string | undefined,
    readonly retryAfterSec: number | undefined,
    /** Lint issues the market listed, if any. */
    readonly issues: { code: string; message: string; field?: string; line?: number }[] = [],
  ) {
    super("status", message, { status });
    this.name = "MarketApiError";
  }
}

const MESSAGE_MAX = 300;

/** Retry-After as seconds (a number or an HTTP date); undefined when absent or unreadable. */
export function retryAfterSec(value: string | null, now = Date.now()): number | undefined {
  if (!value) return undefined;
  if (/^\d+$/.test(value.trim())) return Number(value.trim());
  const at = Date.parse(value);
  return Number.isNaN(at) ? undefined : Math.max(0, Math.ceil((at - now) / 1000));
}

function parseError(text: string): { code?: string; message?: string; field?: string; issues?: MarketApiError["issues"] } {
  try {
    const e = (JSON.parse(text) as { error?: unknown }).error;
    if (!e || typeof e !== "object") return {};
    const o = e as Record<string, unknown>;
    const s = (v: unknown) => (typeof v === "string" ? v.slice(0, MESSAGE_MAX) : undefined);
    return { code: s(o.code), message: s(o.message), field: s(o.field), issues: Array.isArray(o.issues) ? (o.issues as MarketApiError["issues"]) : undefined };
  } catch {
    return {}; // not JSON (a proxy's HTML page): the status alone is reported
  }
}

/**
 * Sends `method path` to the market at `base` with the Bearer token and returns the parsed JSON (undefined for an empty body).
 * Any 3xx is refused; a non-2xx throws MarketApiError naming host, path, status and the market's own code and message.
 */
export async function marketAuthed(base: string, path: string, opts: AuthedOptions): Promise<{ status: number; json: unknown }> {
  const fetchFn = opts.deps?.fetchFn ?? fetch;
  const url = new URL(`${normalizeMarketUrl(base)}${path}`);
  const where = `${url.host}${url.pathname}`;
  const method = opts.method ?? (opts.body === undefined ? "GET" : "POST");
  const headers: Record<string, string> = { authorization: `Bearer ${opts.token}`, accept: "application/json" };
  if (opts.body !== undefined) headers["content-type"] = "application/json";
  let res: Response;
  try {
    res = await fetchFn(url, {
      method, headers, redirect: "manual", signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      ...(opts.body === undefined ? {} : { body: JSON.stringify(opts.body) }),
    });
  } catch (err) {
    throw new MarketError("network", `${method} ${where}: ${(err as Error).message}`, { cause: err });
  }
  if (res.status >= 300 && res.status < 400) {
    await res.body?.cancel();
    throw new MarketError("redirect", `${method} ${where}: redirect refused (a token is never sent to another address)`);
  }
  const bytes = await readCapped(res, SIZE_CAPS.list, where);
  const text = new TextDecoder().decode(bytes);
  if (!res.ok) {
    const e = parseError(text);
    const detail = [e.code, e.message].filter(Boolean).join(": ");
    throw new MarketApiError(`${method} ${where}: HTTP ${res.status}${detail ? ` ${detail}` : ""}`, res.status, e.code, e.field, retryAfterSec(res.headers.get("retry-after")), e.issues);
  }
  if (!text.trim()) return { status: res.status, json: undefined };
  try {
    return { status: res.status, json: JSON.parse(text) };
  } catch (err) {
    throw new MarketError("bad-response", `${method} ${where}: not valid JSON`, { cause: err });
  }
}

/** True when `err` is a market refusal with this API code. */
export const isApiCode = (err: unknown, code: string): err is MarketApiError => err instanceof MarketApiError && err.apiCode === code;
