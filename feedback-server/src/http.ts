/** A JSON response. */
export const json = (status: number, body: unknown, headers?: Record<string, string>) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

/** An error response `{error, code?}` plus any extra fields. */
export const fail = (status: number, error: string, code?: string, extra?: Record<string, unknown>, headers?: Record<string, string>) =>
  json(status, { error, ...(code ? { code } : {}), ...extra }, headers);

/** Parses a request body as JSON; null when it is not valid JSON. */
export async function readJson(req: Request): Promise<{ ok: true; value: unknown } | { ok: false }> {
  try {
    return { ok: true, value: await req.json() };
  } catch {
    return { ok: false };
  }
}

/** A non-negative integer query value: undefined when absent, null when malformed. */
export const intParam = (v: string | undefined): number | undefined | null => {
  if (v === undefined || v === "") return undefined;
  return /^\d+$/.test(v) ? Number(v) : null;
};
