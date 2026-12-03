import { describe, expect, test } from "bun:test";
import { checkWrite, MAX_BODY_BYTES, type WriteOpts } from "../src/server/write.guard.ts";

const PORT = 5757; // test-only
const TOKEN = "a".repeat(64); // test-only
const ORIGIN = `http://127.0.0.1:${PORT}`;
const OPTS: WriteOpts = { port: PORT, token: TOKEN, readOnly: false, isWriteRoute: true, raw: true, maxBytes: 1024 };

const req = (body: BodyInit, headers: Record<string, string> = {}) =>
  new Request(`${ORIGIN}/api/workspace/upload`, { method: "POST", headers: { origin: ORIGIN, "x-cm-token": TOKEN, "content-type": "application/octet-stream", ...headers }, body });

describe("checkWrite raw mode", () => {
  test("returns the bytes untouched and skips the JSON content-type check", async () => {
    const out = await checkWrite(req(new Uint8Array([1, 2, 3, 255])), OPTS);
    expect(out.ok && Array.from(out.body as Uint8Array)).toEqual([1, 2, 3, 255]);
  });

  test("allows bodies above the 64 KiB JSON cap up to maxBytes, refuses above it with 413", async () => {
    const opts = { ...OPTS, maxBytes: MAX_BODY_BYTES * 2 };
    expect((await checkWrite(req(new Uint8Array(MAX_BODY_BYTES + 1)), opts)).ok).toBe(true);
    const over = await checkWrite(req(new Uint8Array(MAX_BODY_BYTES * 2 + 1)), opts);
    expect(!over.ok && over.res.status).toBe(413);
  });

  test("a declared content-length over the cap is refused before reading", async () => {
    const out = await checkWrite(req(new Uint8Array(1), { "content-length": "999999" }), OPTS);
    expect(!out.ok && out.res.status).toBe(413);
  });

  test("header checks still run first: bad origin 403, bad token 403, read-only 403", async () => {
    for (const [headers, o] of [[{ origin: "http://evil.test" }, OPTS], [{ "x-cm-token": "nope" }, OPTS], [{}, { ...OPTS, readOnly: true }]] as const) {
      const out = await checkWrite(req(new Uint8Array(1), headers), o);
      expect(!out.ok && out.res.status).toBe(403);
    }
  });

  test("default (non-raw) behaviour is unchanged: non-JSON is 415", async () => {
    const out = await checkWrite(req("x"), { ...OPTS, raw: undefined, maxBytes: undefined });
    expect(!out.ok && out.res.status).toBe(415);
  });
});
