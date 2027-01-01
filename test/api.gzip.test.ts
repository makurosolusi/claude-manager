import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Server } from "bun";
import { request } from "node:http";
import { GZIP_MIN_BYTES, gzipJson, SECRET_PATHS } from "../src/server/api.gzip.ts";
import { serveDashboard } from "../src/server/dashboard.serve.ts";

const BIG = { rows: Array.from({ length: 400 }, (_, i) => ({ id: i, name: `row ${i}`, state: "running" })) };
const TEXT = JSON.stringify(BIG);
const req = (path = "/api/overview", headers: Record<string, string> = { "accept-encoding": "gzip, br" }, method = "GET") =>
  new Request(`http://127.0.0.1${path}`, { method, headers });
const encodingOf = async (r: Request, res: Response) => (await gzipJson(r, res)).headers.get("content-encoding");
const unzipped = async (res: Response) => new TextDecoder().decode(Bun.gunzipSync(new Uint8Array(await res.arrayBuffer())));

describe("gzipJson", () => {
  test("a big answer is compressed, decodes to the same body and keeps status, ETag and Vary", async () => {
    const res = await gzipJson(req(), Response.json(BIG, { status: 201, headers: { etag: '"abc"', vary: "Cookie" } }));
    expect([res.status, res.headers.get("content-encoding"), res.headers.get("etag"), res.headers.get("vary")]).toEqual([201, "gzip", '"abc"', "Cookie, Accept-Encoding"]);
    expect(await unzipped(res)).toBe(TEXT);
  });

  test("a client that does not offer gzip gets the plain body, marked as varying", async () => {
    for (const headers of [{}, { "accept-encoding": "br" }, { "accept-encoding": "gzip;q=0, br" }] as Record<string, string>[]) {
      const res = await gzipJson(req("/api/overview", headers), Response.json(BIG));
      expect([res.headers.get("content-encoding"), res.headers.get("vary"), await res.text()]).toEqual([null, "Accept-Encoding", TEXT]);
    }
  });

  test("small answers stay plain and whole", async () => {
    const small = { x: "a".repeat(GZIP_MIN_BYTES - 8) };
    const res = await gzipJson(req(), Response.json(small));
    expect([res.headers.get("content-encoding"), await res.json()]).toEqual([null, small]);
  });

  test("no answer with a token, pairing code, key or secret is compressed", async () => {
    expect(SECRET_PATHS).toEqual([
      "/api/session", "/api/devices/pair", "/api/devices/pair-code", "/api/telegram", "/api/peers/invite", "/api/claude/auth",
      "/api/workspace/files/dl", "/api/workspace/files/text", "/api/workspace/files/raw", "/api/workspace/changes/diff", "/api/browser/video/stream",
      "/api/files/media",
    ]);
    for (const path of [...SECRET_PATHS, "/api/session/", "/api/telegram/pair", "/api/claude/auth/login", "/api/browser/video/stream/answer"]) {
      expect({ path, enc: await encodingOf(req(path), Response.json(BIG)) }).toEqual({ path, enc: null });
    }
    expect(await encodingOf(req("/api/sessions"), Response.json(BIG))).toBe("gzip");
  });

  test("HEAD, Range, 204, 304, 206, streams, encoded, cookie, download and non-API answers are handed on untouched", async () => {
    const json = { "content-type": "application/json" };
    const cases: [string, Request, Response][] = [
      ["HEAD", req("/api/overview", { "accept-encoding": "gzip" }, "HEAD"), Response.json(BIG)],
      ["Range", req("/api/overview", { "accept-encoding": "gzip", range: "bytes=0-9" }), Response.json(BIG)],
      ["204", req(), new Response(null, { status: 204, headers: json })],
      ["304", req(), new Response(null, { status: 304, headers: json })],
      ["206", req(), new Response(TEXT, { status: 206, headers: { ...json, "content-range": "bytes 0-9/99" } })],
      ["event stream", req(), new Response(TEXT, { headers: { "content-type": "text/event-stream" } })],
      ["line stream", req(), new Response(TEXT, { headers: { "content-type": "application/x-ndjson" } })],
      ["encoded", req(), new Response(TEXT, { headers: { ...json, "content-encoding": "br" } })],
      ["cookie", req(), Response.json(BIG, { headers: { "set-cookie": "a=b" } })],
      ["download", req(), Response.json(BIG, { headers: { "content-disposition": "attachment" } })],
      ["not the API", req("/preview/data.json"), Response.json(BIG)],
    ];
    for (const [name, r, res] of cases) expect({ name, same: (await gzipJson(r, res)) === res }).toEqual({ name, same: true });
  });
});

describe("the served dashboard", () => {
  let server: Server<unknown>;
  // node:http, so nothing decodes the answer on the way.
  const load = (headers: Record<string, string>, method = "GET") =>
    new Promise<{ encoding?: string; length?: string; body: Buffer }>((resolve, reject) => {
      request({ host: "127.0.0.1", port: server.port, path: "/api/overview", method, headers }, (res) => {
        const parts: Buffer[] = [];
        res.on("data", (c: Buffer) => parts.push(c)).on("end", () => resolve({ encoding: res.headers["content-encoding"], length: res.headers["content-length"], body: Buffer.concat(parts) }));
      }).on("error", reject).end();
    });
  beforeAll(() => {
    server = serveDashboard({ hostname: "127.0.0.1", port: 0, fetch: () => Response.json(BIG), websocket: { message: () => undefined } }) as Server<unknown>;
  });
  afterAll(() => server.stop(true));

  test("Content-Length counts the bytes sent, compressed or not", async () => {
    const zipped = await load({ "accept-encoding": "gzip" });
    expect([zipped.encoding, zipped.length]).toEqual(["gzip", String(zipped.body.length)]);
    expect(zipped.body.length).toBeLessThan(TEXT.length / 4);
    expect(new TextDecoder().decode(Bun.gunzipSync(new Uint8Array(zipped.body)))).toBe(TEXT);
    const plain = await load({});
    expect([plain.encoding, plain.length, plain.body.toString()]).toEqual([undefined, String(TEXT.length), TEXT]);
  });
});
