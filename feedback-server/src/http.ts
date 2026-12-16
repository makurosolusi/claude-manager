import { MAX_BODY_BYTES } from "./config.ts";

/** A JSON response. */
export const json = (status: number, body: unknown, headers?: Record<string, string>) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

/** An error response `{error, code?}` plus any extra fields. */
export const fail = (status: number, error: string, code?: string, extra?: Record<string, unknown>, headers?: Record<string, string>) =>
  json(status, { error, ...(code ? { code } : {}), ...extra }, headers);

/** Reads a request body as text, stopping as soon as more than `cap` bytes have arrived (chunked or not): null then, and the rest is never buffered. */
export async function readCapped(req: Request, cap: number): Promise<string | null> {
  if (Number(req.headers.get("content-length") ?? 0) > cap) return null;
  if (!req.body) return "";
  const reader = req.body.getReader();
  const parts: Uint8Array[] = [];
  let total = 0;
  for (let c = await reader.read(); !c.done; c = await reader.read()) {
    total += c.value.byteLength;
    if (total > cap) {
      await reader.cancel();
      return null;
    }
    parts.push(c.value);
  }
  return new TextDecoder().decode(Buffer.concat(parts));
}

/** Parses a request body as JSON, reading at most `cap` bytes (default MAX_BODY_BYTES); not ok when it is too large or not valid JSON. */
export async function readJson(req: Request, cap = MAX_BODY_BYTES): Promise<{ ok: true; value: unknown } | { ok: false; tooLarge?: boolean }> {
  const text = await readCapped(req, cap);
  if (text === null) return { ok: false, tooLarge: true };
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    return { ok: false };
  }
}

/** A non-negative integer query value: undefined when absent, null when malformed. */
export const intParam = (v: string | undefined): number | undefined | null => {
  if (v === undefined || v === "") return undefined;
  return /^\d+$/.test(v) ? Number(v) : null;
};
