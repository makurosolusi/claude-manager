import { safeStat } from "../host/fs.safe.ts";
import { fileResponse, rangeAsk, type RangeAsk } from "./files.download.range.ts";
import { kindOf } from "./files.serve.mime.ts";
import { resolveAllowed, type Root } from "./files.serve.roots.ts";
import { parseRange } from "./files.serve.ts";

// Media links: a short-lived URL an <audio> or <video> element plays from, so it starts while it loads (a player cannot send the
// page token). The URL itself is the right to read: 32 random bytes, bound to one real file that is checked again against the
// allowed folders on every request. It must be opened within MEDIA_TTL_MS; each request then keeps it alive MEDIA_REUSE_MS more
// (never past MEDIA_MAX_MS from the mint). The token is never logged or put in an error message.

export const MEDIA_TTL_MS = 60_000;
export const MEDIA_REUSE_MS = 30 * 60_000;
export const MEDIA_MAX_MS = 6 * 60 * 60_000;
export const MAX_LINKS = 512;
/** The most one Range request answers. A paused player leaves its answer open and a browser allows 6 connections per host: in our
 * trial 7 paused players stopped every other call of the page. A short answer ends, and a player asks for the next piece by itself. */
export const PIECE_MAX = 1024 * 1024;
const TOKEN_BYTES = 32;
const NOT_FOUND = 404;
const grants = new Map<string, { real: string; expires: number; minted: number }>();

const GONE = () => Response.json({ error: "This media link expired. Open the file again" }, { status: NOT_FOUND, headers: { "Cache-Control": "no-store" } });
const HEADERS = { "X-Content-Type-Options": "nosniff", "Cache-Control": "no-store", "Content-Security-Policy": "sandbox; default-src 'none'" };

/** A link token for the file at `real` (the caller has resolved it inside the allowed folders). When full, the oldest link is dropped. */
export function mintMedia(real: string, now: number): string {
  for (const [k, g] of grants) if (g.expires <= now) grants.delete(k);
  while (grants.size >= MAX_LINKS) grants.delete(grants.keys().next().value!);
  const token = Buffer.from(crypto.getRandomValues(new Uint8Array(TOKEN_BYTES))).toString("base64url");
  grants.set(token, { real, expires: now + MEDIA_TTL_MS, minted: now });
  return token;
}

/** `ask` with its range cut to PIECE_MAX bytes from the asked start; one that asks for nothing of the file stays, for the 416. */
function piece(ask: RangeAsk, size: number): RangeAsk {
  const range = parseRange(ask.range, size);
  if (!range || range === "bad") return ask;
  return { ...ask, range: `bytes=${range.start}-${Math.min(range.end, range.start + PIECE_MAX - 1)}` };
}

/** The response for a token: the file, or the asked piece of it. A file that is gone, or a path that now leads elsewhere, is refused. */
export async function redeemMedia(token: string, now: number, rootsOf: () => Promise<Root[]>, headers?: Headers): Promise<Response> {
  const grant = grants.get(token);
  if (!grant || grant.expires <= now) {
    grants.delete(token);
    return GONE();
  }
  const r = await resolveAllowed(grant.real, await rootsOf());
  if (!r.ok) return Response.json({ error: r.error }, { status: r.status, headers: { "Cache-Control": "no-store" } });
  if (r.real !== grant.real) return GONE();
  const st = await safeStat(r.real);
  if (!st.ok) return GONE();
  grant.expires = Math.min(grant.minted + MEDIA_MAX_MS, Math.max(grant.expires, now + MEDIA_REUSE_MS));
  const file = { abs: r.real, size: st.value.size, mtimeMs: st.value.mtimeMs };
  return fileResponse(file, piece(rangeAsk(headers), file.size), { ...HEADERS, "Content-Type": kindOf(r.real).type });
}
