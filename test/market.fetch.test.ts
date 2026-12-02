import { describe, expect, test } from "bun:test";
import { marketGet, marketGetJson, normalizeMarketUrl, SIZE_CAPS } from "../src/market/market.fetch.ts";
import { MarketError } from "../src/market/market.types.ts";

const BASE = "https://market.example.com";
const code = async (p: Promise<unknown>) => ((await p.then(() => null, (e) => e)) as { code: string } | null)?.code;
const deps = (fetchFn: (url: URL) => Response | Promise<Response>) => ({ deps: { fetchFn: ((u: URL) => fetchFn(new URL(String(u)))) as unknown as typeof fetch } });

describe("market url rules", () => {
  test("https is allowed, http only for loopback, credentials never", () => {
    expect(normalizeMarketUrl("https://market.example.com/")).toBe(BASE);
    expect(normalizeMarketUrl("http://127.0.0.1:8080")).toBe("http://127.0.0.1:8080");
    expect(normalizeMarketUrl("http://localhost:3000/m/")).toBe("http://localhost:3000/m");
    for (const bad of ["http://market.example.com", "ftp://x.test", "https://user:pw@market.example.com", "not a url"])
      expect(() => normalizeMarketUrl(bad)).toThrow(MarketError);
  });

  test("a non-local http market is refused before any request", async () => {
    let called = false;
    const err = await code(marketGet("http://market.example.com", "/v1/index", "index", deps(() => ((called = true), new Response("{}")))));
    expect(err).toBe("bad-url");
    expect(called).toBe(false);
  });
});

describe("size caps", () => {
  test("a body past the cap aborts the read, with no content-length to warn first", async () => {
    let pulled = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(c) {
        pulled++;
        c.enqueue(new Uint8Array(4096));
      },
    });
    const err = (await marketGet(BASE, "/m", "manifest", deps(() => new Response(body))).catch((e) => e)) as MarketError;
    expect(err.code).toBe("too-large");
    expect(err.message).toContain("market.example.com/m");
    expect(pulled).toBeLessThan(SIZE_CAPS.manifest / 4096 + 4); // stopped right after the cap, did not drain
  });

  test("a declared content-length over the cap is refused up front", async () => {
    const res = () => new Response("x", { headers: { "content-length": String(SIZE_CAPS.file + 1) } });
    expect(await code(marketGet(BASE, "/f", "file", deps(res)))).toBe("too-large");
  });

  test("a body at the cap is accepted", async () => {
    const res = await marketGet(BASE, "/f", "file", deps(() => new Response(new Uint8Array(SIZE_CAPS.file))));
    expect(res.bytes.byteLength).toBe(SIZE_CAPS.file);
  });
});

describe("redirects, status, json", () => {
  test("a same-host redirect is followed", async () => {
    const res = await marketGet(BASE, "/a", "list", deps((u) => (u.pathname === "/a" ? new Response(null, { status: 302, headers: { location: "/b" } }) : new Response("ok"))));
    expect(new TextDecoder().decode(res.bytes)).toBe("ok");
  });

  test("a cross-host redirect is refused, naming the host", async () => {
    const err = (await marketGet(BASE, "/a", "list", deps(() => new Response(null, { status: 302, headers: { location: "https://evil.example.org/x" } }))).catch((e) => e)) as MarketError;
    expect(err.code).toBe("redirect");
    expect(err.message).toContain("evil.example.org");
  });

  test("a redirect loop stops", async () => {
    expect(await code(marketGet(BASE, "/a", "list", deps(() => new Response(null, { status: 302, headers: { location: "/a" } }))))).toBe("redirect");
  });

  test("errors carry host, path and status; a 304 is a result, not an error", async () => {
    const err = (await marketGet(BASE, "/v1/x", "list", deps(() => new Response("no", { status: 503 }))).catch((e) => e)) as MarketError;
    expect(err).toMatchObject({ code: "status" });
    expect(err.message).toContain("market.example.com/v1/x: HTTP 503");
    expect((await marketGet(BASE, "/v1/x", "list", deps(() => new Response(null, { status: 304 })))).status).toBe(304);
  });

  test("a network failure keeps its cause; invalid JSON is a bad-response", async () => {
    const boom = new Error("connection refused");
    const err = (await marketGet(BASE, "/m", "list", deps(() => { throw boom; })).catch((e) => e)) as MarketError;
    expect(err.code).toBe("network");
    expect(err.cause).toBe(boom);
    expect(await code(marketGetJson(BASE, "/m", "list", deps(() => new Response("<html>"))))).toBe("bad-response");
  });
});

describe("real fetch on loopback", () => {
  test("manual redirect handling works with the real fetch (same host followed, other host refused)", async () => {
    const server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch(req) {
        const p = new URL(req.url).pathname;
        if (p === "/hop") return new Response(null, { status: 302, headers: { location: "/target" } });
        if (p === "/away") return new Response(null, { status: 302, headers: { location: "http://localhost:1/x" } });
        return new Response("hello");
      },
    });
    try {
      const base = `http://127.0.0.1:${server.port}`;
      expect(new TextDecoder().decode((await marketGet(base, "/hop", "list")).bytes)).toBe("hello");
      expect(await code(marketGet(base, "/away", "list"))).toBe("redirect");
    } finally {
      await server.stop(true);
    }
  });
});
