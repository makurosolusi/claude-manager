import { afterEach, describe, expect, test } from "bun:test";
import { ADMIN, DEV_A, makeServer } from "./helpers.ts";

let s: ReturnType<typeof makeServer>;
afterEach(() => s.close());

const KIB = 1024;
/** A chunked upload (no Content-Length) of `chunks` x `size` bytes; `pulled()` says how many bytes the server actually took from it. */
function chunked(size: number, chunks: number) {
  let sent = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(ctrl) {
      if (sent >= chunks) return ctrl.close();
      sent++;
      ctrl.enqueue(new Uint8Array(size).fill(120));
    },
  });
  return { body, pulled: () => sent * size };
}

const upload = (path: string, up: ReturnType<typeof chunked>, headers: Record<string, string> = {}, method = "POST") =>
  s.app.handle(new Request(`http://localhost${path}`, { method, headers: { "content-type": "application/json", ...headers }, body: up.body, duplex: "half" } as RequestInit));
const bearer = (t: string) => ({ authorization: `Bearer ${t}` });

describe("request bodies are read only up to the route's cap", () => {
  test("a chunked submit over 64 KiB gets 413 and the server does not read the rest", async () => {
    s = makeServer();
    const up = chunked(16 * KIB, 1000);
    const r = await upload("/v1/feedback", up);
    expect(r.status).toBe(413);
    expect(up.pulled()).toBeLessThanOrEqual(64 * KIB + 3 * 16 * KIB);
  });

  test("the same for a submit with a device token", async () => {
    s = makeServer();
    const up = chunked(16 * KIB, 1000);
    expect((await upload("/v1/feedback", up, bearer(DEV_A))).status).toBe(413);
    expect(up.pulled()).toBeLessThanOrEqual(64 * KIB + 3 * 16 * KIB);
  });

  test("an address over its limit is refused before any of the body is read", async () => {
    s = makeServer();
    for (let i = 0; i < 30; i++) await s.call("POST", "/v1/feedback", { body: { kind: "bug", title: `t${i}` }, ip: "9.9.9.9" });
    const up = chunked(16 * KIB, 1000);
    const r = await upload("/v1/feedback", up, { "cf-connecting-ip": "9.9.9.9" });
    expect(r.status).toBe(429);
    expect(up.pulled()).toBeLessThanOrEqual(3 * 16 * KIB);
  });

  test("an admin route that is not the import stops at the small cap, and without the admin token reads nothing", async () => {
    s = makeServer();
    const up = chunked(16 * KIB, 1000);
    expect((await upload("/v1/admin/tokens", up, bearer(ADMIN))).status).toBe(413);
    expect(up.pulled()).toBeLessThanOrEqual(64 * KIB + 3 * 16 * KIB);
    const anon = chunked(16 * KIB, 1000);
    expect((await upload("/v1/admin/tokens", anon)).status).toBe(401);
    expect(anon.pulled()).toBeLessThanOrEqual(3 * 16 * KIB);
    const legacy = chunked(16 * KIB, 1000);
    expect((await upload("/v1/feedback/1", legacy, bearer(ADMIN), "PATCH")).status).toBe(413);
    expect(legacy.pulled()).toBeLessThanOrEqual(64 * KIB + 3 * 16 * KIB);
  });

  test("the import has its own 8 MiB cap: 413 once passed, and not read to the end", async () => {
    s = makeServer();
    const up = chunked(256 * KIB, 100);
    expect((await upload("/v1/admin/import", up, bearer(ADMIN))).status).toBe(413);
    expect(up.pulled()).toBeLessThanOrEqual(8 * 1024 * KIB + 3 * 256 * KIB);
    // Between 64 KiB and 8 MiB an import is read (here: valid, empty array padded with spaces).
    const ok = await s.app.handle(new Request("http://localhost/v1/admin/import", { method: "POST", headers: bearer(ADMIN), body: `[${" ".repeat(200 * KIB)}]` }));
    expect(await ok.json()).toEqual({ added: 0, skipped: 0, invalid: 0 });
  });
});
