import { afterAll, beforeAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { connect } from "node:net";
import { gzipSync } from "node:zlib";
import { makePageReader, plainText, readableAddress } from "../src/server/link.page.ts";
import type { ProxyNet } from "../src/toolbox/toolbox.proxy.ts";

const PUBLIC = "93.184.216.34";
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const BIG = 400 * 1024;

const html = (head: string, type = "text/html; charset=utf-8", headers: Record<string, string> = {}) =>
  new Response(`<!doctype html><html><head>${head}</head><body><svg><title>no</title></svg></body></html>`, { headers: { "content-type": type, ...headers } });

const hits: { path: string; headers: Headers }[] = [];
const dialled: string[] = [];
let server: ReturnType<typeof Bun.serve>;

const routes: Record<string, () => Response | Promise<Response>> = {
  "/page": () => html(`<title>Plain &amp; simple</title><meta name="description" content="Meta words"><meta property="og:description" content="  Og\n\t&#x201C;words&#8221; &lt;b&gt;bold&lt;/b&gt; &#x202E;x "><meta property="og:site_name" content="Pages"><link rel="shortcut icon" href="/icon.png">`, undefined, { "set-cookie": "a=1" }),
  "/icon.png": () => new Response(PNG),
  "/svg": () => html(`<title>Svg icon</title><link rel="icon" href="/drawn">`),
  "/drawn": () => new Response("<svg xmlns='http://www.w3.org/2000/svg'/>", { headers: { "content-type": "image/svg+xml" } }),
  "/favicon.ico": () => new Response(Buffer.alloc(33 * 1024, 0)),
  "/inward": () => new Response(null, { status: 302, headers: { location: "http://inward.example.test/page" } }),
  "/token": () => new Response(null, { status: 302, headers: { location: "/page?token=1" } }),
  "/loop": () => new Response(null, { status: 301, headers: { location: "/loop" } }),
  "/json": () => new Response('{"title":"x"}', { headers: { "content-type": "application/json" } }),
  "/big": () => html(`<title>Early</title>${" ".repeat(BIG)}<meta name="description" content="too late">`),
  "/packed": () => new Response(gzipSync(`<html><head><title>Packed</title>${" ".repeat(BIG)}</head></html>`), { headers: { "content-type": "text/html", "content-encoding": "gzip" } }),
  "/unpacked": () => html("<title>As is</title>", undefined, { "content-encoding": "identity" }),
  "/hostile": () => html(`<title>${"&lt;a".repeat(64 * 1024)}</title>`),
  "/long-icon": () => html(`<title>Long icon</title><link rel="icon" href="/${"a-".repeat(100 * 1024)}">`),
  "/slow": async () => {
    await Bun.sleep(600);
    return html("<title>late</title>");
  },
};

beforeAll(() => {
  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: (req) => {
      const { pathname } = new URL(req.url);
      hits.push({ path: pathname, headers: req.headers });
      return routes[pathname]?.() ?? new Response("none", { status: 404 });
    },
  });
});
afterAll(() => void server.stop(true));
beforeEach(() => {
  hits.length = 0;
  dialled.length = 0;
});

/** Made-up names; each accepted connection really goes to the local server. */
const net = (answers: Record<string, string[]> = {}): ProxyNet => ({
  resolve: async (host) => answers[host] ?? [PUBLIC],
  ownAddresses: () => [],
  connect: (address) => {
    dialled.push(address);
    return connect({ host: "127.0.0.1", port: server.port! });
  },
});
const at = (path: string) => `http://pages.example.test${path}`;
const quiet = async <T>(run: () => Promise<T>) => {
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  try {
    return { value: await run(), log: warn.mock.calls.flat().join("\n") };
  } finally {
    warn.mockRestore();
  }
};

describe("readableAddress", () => {
  test.each([
    "ftp://a.example/", "http://user:pw@a.example/", "http://a.example:8080/", "http://127.0.0.1/", "http://2130706433/", "http://[::1]/",
    "https://a.example/?token=abc", "https://a.example/?access_token=abc", "https://a.example/?sig=1", "https://a.example/?code=1", `https://a.example/?q=${"a".repeat(41)}`,
    `https://a.example/k/sk-ant-api03-${"Ab1".repeat(20)}`,
    "https://a.example/?otp=123456", `https://a.example/${"a/".repeat(2000)}`,
  ])("refuses %s", (address) => expect(readableAddress(address)).toBeNull());

  test("allows a plain public address and drops the fragment", () => {
    expect(readableAddress("https://a.example:443/x?q=hello#part")?.href).toBe("https://a.example/x?q=hello");
  });
});

test("plainText decodes, strips and cuts", () => {
  expect(plainText("<i>A</i> &amp;\u0000 B⁦ &unknown; &#99999999;", 50)).toBe("A & B &unknown;");
  expect(plainText("abcdef", 4)).toBe("abc…");
  expect(plainText(" \n ", 4)).toBeUndefined();
});

test("plainText stays quick on 256 KB made to stall it", () => {
  for (const raw of ["&lt;a".repeat(64 * 1024), "<a".repeat(128 * 1024)]) {
    const from = performance.now();
    plainText(raw, 300);
    expect(performance.now() - from).toBeLessThan(200);
  }
});

describe("page reader", () => {
  test("a packed page is refused, an identity one is read", async () => {
    const read = makePageReader({ net: net() });
    expect(await read(at("/packed"))).toBeNull();
    expect((await read(at("/unpacked")))?.title).toBe("As is");
  });

  test("a huge hostile title or icon link does not stall the server", async () => {
    const read = makePageReader({ net: net() });
    const from = performance.now();
    expect((await read(at("/hostile")))?.title?.length).toBe(200);
    expect((await read(at("/long-icon")))?.title).toBe("Long icon");
    expect(performance.now() - from).toBeLessThan(1000);
  });

  test("gives plain text and a data URL icon, sending no cookie, auth or referrer", async () => {
    expect(await makePageReader({ net: net() })(at("/page"))).toEqual({
      site: "Pages", title: "Plain & simple", description: "Og “words” bold x", icon: `data:image/png;base64,${PNG.toString("base64")}`,
    });
    expect(hits.map((h) => h.path)).toEqual(["/page", "/icon.png"]);
    for (const h of hits) expect([h.headers.get("cookie"), h.headers.get("authorization"), h.headers.get("referer")]).toEqual([null, null, null]);
  });

  const withNoProxy = async (value: string, run: () => Promise<void>) => {
    const before = process.env.NO_PROXY;
    process.env.NO_PROXY = value;
    try {
      await run();
    } finally {
      // Assigned, never deleted: Bun 1.4.2 keeps using a deleted value in later requests.
      process.env.NO_PROXY = before ?? "";
    }
  };

  test.each(["*", "other.test, .example.test", "pages.example.test:80"])("NO_PROXY=%s that covers the host means no request at all", (value) =>
    withNoProxy(value, async () => {
      expect(await makePageReader({ net: net() })(at("/page"))).toBeNull();
      expect([hits.length, dialled.length]).toEqual([0, 0]);
    }));

  test("a NO_PROXY for other hosts still reads, through the proxy", () =>
    withNoProxy("localhost,127.0.0.1", async () => {
      expect((await makePageReader({ net: net() })(at("/page")))?.title).toBe("Plain & simple");
      expect(dialled.length).toBeGreaterThan(0);
    }));

  test.each([["private", ["10.0.0.5"]], ["mixed", [PUBLIC, "127.0.0.1"]]])("a %s DNS answer is never dialled", async (_, addresses) => {
    const { value } = await quiet(() => makePageReader({ net: net({ "pages.example.test": addresses }) })(at("/page")));
    expect(value).toBeNull();
    expect(dialled).toEqual([]);
  });

  test("a redirect to a private address or a token query is not followed", async () => {
    const read = makePageReader({ net: net({ "inward.example.test": ["192.168.1.1"] }) });
    expect((await quiet(() => read(at("/inward")))).value).toBeNull();
    expect(await read(at("/token"))).toBeNull();
    expect(hits.map((h) => h.path)).toEqual(["/inward", "/token"]);
  });

  test("stops after three redirects", async () => {
    expect(await makePageReader({ net: net() })(at("/loop"))).toBeNull();
    expect(hits.length).toBe(4);
  });

  test("an SVG or oversize icon is left out, a wrong page type is nothing", async () => {
    const read = makePageReader({ net: net() });
    // "/drawn" is an SVG without the extension; "/json" has no page, so no icon is asked for.
    expect(await read(at("/svg"))).toEqual({ site: "pages.example.test", title: "Svg icon" });
    expect(await read(at("/json"))).toBeNull();
    expect(hits.map((h) => h.path)).toEqual(["/svg", "/drawn", "/json"]);
  });

  test("reads at most 256 KB of the page",async () => {
    expect(await makePageReader({ net: net() })(at("/big"))).toEqual({ site: "pages.example.test", title: "Early" });
  });

  test("a slow page times out, the log names the host only, and the failure is kept ten minutes", async () => {
    let time = 0;
    const read = makePageReader({ net: net(), timeoutMs: 100, now: () => time });
    const first = await quiet(() => read(at("/slow?q=private-words")));
    expect(first.value).toBeNull();
    expect(first.log).toContain("pages.example.test");
    expect(first.log).not.toContain("private-words");
    await read(at("/slow?q=private-words"));
    expect(hits.length).toBe(1);
    time = 11 * 60 * 1000;
    await quiet(() => read(at("/slow?q=private-words")));
    expect(hits.length).toBe(2);
  });

  test("two reads of one address at once are one, and the answer is kept", async () => {
    const read = makePageReader({ net: net() });
    const [a, b] = await Promise.all([read(at("/page")), read(at("/page#other"))]);
    expect(a).toBe(b);
    await read(at("/page"));
    expect(hits.filter((h) => h.path === "/page").length).toBe(1);
  });
});
