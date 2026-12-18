import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, realpathSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DOWNLOAD_MAX_MS, DOWNLOAD_REUSE_MS, DOWNLOAD_TTL_MS, mintDownload, redeemDownload } from "../src/server/files.download.ts";
import { makeFilesModule } from "../src/server/workspace.files.api.ts";
import { makeProject, RW } from "./claude.fixture.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
const BYTES = new Uint8Array(1000).map((_, i) => i % 251);
const realRoot = () => realpathSync(makeProject(ctx.home).cwd);
const body = async (r: Response) => new Uint8Array(await r.arrayBuffer());
const withRange = (range: string, extra: Record<string, string> = {}) => new Headers({ range, ...extra });
/** A project with a 1000-byte file `f.bin` and its link minted at `t0`. */
function fileLink(t0 = 1_000_000) {
  const cwd = realRoot();
  writeFileSync(join(cwd, "f.bin"), BYTES);
  return { cwd, t0, token: mintDownload(cwd, "f.bin", t0).token };
}

describe("a link outlives its first request (a browser retries and resumes)", () => {
  test("repeat requests inside the window all get the file", async () => {
    const { token, t0 } = fileLink();
    for (const at of [t0 + 1, t0 + 2_000, t0 + DOWNLOAD_TTL_MS - 1]) expect([...(await body(redeemDownload(token, at)))]).toEqual([...BYTES]);
  });

  test("a request past the 60 s first-use window still works once the link has been used, then each request renews it", () => {
    const { token, t0 } = fileLink();
    expect(redeemDownload(token, t0 + 30_000).status).toBe(200);
    const later = t0 + 30_000 + DOWNLOAD_REUSE_MS - 1;
    expect(later).toBeGreaterThan(t0 + DOWNLOAD_TTL_MS);
    expect(redeemDownload(token, later).status).toBe(200); // a resume 30 min after the last request
    expect(redeemDownload(token, later + DOWNLOAD_REUSE_MS - 1).status).toBe(200); // renewed from that request
  });

  test("expiry still refuses: an unused link after 60 s, a used one after its window, and any link past the hard cap", () => {
    const unused = fileLink();
    expect(redeemDownload(unused.token, unused.t0 + DOWNLOAD_TTL_MS).status).toBe(404);
    expect(redeemDownload(unused.token, unused.t0 + 1).status).toBe(404); // an expired link is dropped, not revived

    const used = fileLink();
    expect(redeemDownload(used.token, used.t0).status).toBe(200);
    expect(redeemDownload(used.token, used.t0 + DOWNLOAD_REUSE_MS).status).toBe(404);

    const busy = fileLink();
    let at = busy.t0;
    while (at + DOWNLOAD_REUSE_MS - 1 < busy.t0 + DOWNLOAD_MAX_MS) { // used every 29 min: kept alive, but only up to the cap
      expect(redeemDownload(busy.token, at).status).toBe(200);
      at += DOWNLOAD_REUSE_MS - 60_000;
    }
    expect(redeemDownload(busy.token, busy.t0 + DOWNLOAD_MAX_MS).status).toBe(404);
  });

  test("an unknown or altered token is 404, and one link never opens another's file", async () => {
    const { token, t0 } = fileLink();
    expect(redeemDownload("A".repeat(43), t0).status).toBe(404);
    expect(redeemDownload(`${token.slice(0, -1)}${token.endsWith("A") ? "B" : "A"}`, t0).status).toBe(404);
    const cwd = realRoot();
    writeFileSync(join(cwd, "other.txt"), "other");
    const other = mintDownload(cwd, "other.txt", t0).token;
    expect(await redeemDownload(other, t0 + 1).text()).toBe("other");
    expect([...(await body(redeemDownload(token, t0 + 1)))]).toEqual([...BYTES]);
  });

  test("the path is checked again on every request, not only the first", () => {
    const { cwd, token, t0 } = fileLink();
    expect(redeemDownload(token, t0).status).toBe(200);
    writeFileSync(join(ctx.home, "secret.txt"), "s");
    unlinkSync(join(cwd, "f.bin"));
    symlinkSync(join(ctx.home, "secret.txt"), join(cwd, "f.bin"));
    expect(() => redeemDownload(token, t0 + 1)).toThrow(); // a link out of the project
    unlinkSync(join(cwd, "f.bin"));
    expect(() => redeemDownload(token, t0 + 2)).toThrow(/not found/);
  });

  test("a project removed after the first request is refused on the next", () => {
    const { token, t0 } = fileLink();
    expect(redeemDownload(token, t0).status).toBe(200);
    const gone = () => { throw new Error("project is not known"); };
    expect(() => redeemDownload(token, t0 + 1, gone)).toThrow(/not known/);
  });

  test("a folder zip can be fetched again, whole each time", async () => {
    const cwd = realRoot();
    mkdirSync(join(cwd, "d"));
    writeFileSync(join(cwd, "d", "x.txt"), "abc");
    const { token } = mintDownload(cwd, "d", 5);
    const a = await body(redeemDownload(token, 6));
    const b = await body(redeemDownload(token, 7));
    expect(a.byteLength).toBeGreaterThan(0);
    expect(b.byteLength).toBe(a.byteLength);
  });
});

describe("Range on a file", () => {
  const ask = (range: string | null, extra: Record<string, string> = {}) => {
    const { token, t0 } = fileLink();
    return redeemDownload(token, t0 + 1, undefined, range === null ? undefined : withRange(range, extra));
  };

  test("a whole file says it can be resumed and names its version", () => {
    const res = ask(null);
    expect(res.status).toBe(200);
    expect(res.headers.get("accept-ranges")).toBe("bytes");
    expect(res.headers.get("content-length")).toBe("1000");
    expect(res.headers.get("etag")).toMatch(/^"[0-9a-f]+-[0-9a-f]+"$/);
    expect(res.headers.get("last-modified")).toMatch(/GMT$/);
    expect(res.headers.get("content-disposition")).toStartWith("attachment;");
  });

  test("bytes=a-b, an open end and a suffix are 206 with the right bytes and Content-Range", async () => {
    for (const [range, from, to] of [["bytes=100-199", 100, 199], ["bytes=990-", 990, 999], ["bytes=-10", 990, 999], ["bytes=0-0", 0, 0], ["bytes=900-5000", 900, 999]] as const) {
      const res = ask(range);
      expect(res.status).toBe(206);
      expect(res.headers.get("content-range")).toBe(`bytes ${from}-${to}/1000`);
      expect(res.headers.get("content-length")).toBe(String(to - from + 1));
      expect(res.headers.get("accept-ranges")).toBe("bytes");
      expect([...(await body(res))]).toEqual([...BYTES.subarray(from, to + 1)]);
    }
  });

  test("a range outside the file is 416 with the size, an empty body and no file bytes", async () => {
    for (const range of ["bytes=1000-", "bytes=5000-6000", "bytes=-0", "bytes=500-100"]) {
      const res = ask(range);
      expect(res.status).toBe(416);
      expect(res.headers.get("content-range")).toBe("bytes */1000");
      expect((await body(res)).byteLength).toBe(0);
    }
  });

  test("a range we do not do (several ranges, another unit, junk) gets the whole file", () => {
    for (const range of ["bytes=0-1,5-6", "items=0-1", "bytes=abc"]) expect(ask(range).status).toBe(200);
  });

  test("If-Range: the same version resumes, a different one restarts from byte 0", () => {
    const { token, t0 } = fileLink();
    const first = redeemDownload(token, t0);
    const etag = first.headers.get("etag")!;
    const modified = first.headers.get("last-modified")!;
    expect(redeemDownload(token, t0 + 1, undefined, withRange("bytes=10-19", { "if-range": etag })).status).toBe(206);
    expect(redeemDownload(token, t0 + 2, undefined, withRange("bytes=10-19", { "if-range": modified })).status).toBe(206);
    const changed = redeemDownload(token, t0 + 3, undefined, withRange("bytes=10-19", { "if-range": '"0-0"' }));
    expect(changed.status).toBe(200);
    expect(changed.headers.get("content-length")).toBe("1000");
    expect(changed.headers.get("content-range")).toBeNull();
  });

  test("an empty file is 200 with no body, and any range on it is 416", async () => {
    const cwd = realRoot();
    writeFileSync(join(cwd, "empty"), "");
    const { token } = mintDownload(cwd, "empty", 1);
    const whole = redeemDownload(token, 2);
    expect([whole.status, whole.headers.get("content-length"), (await body(whole)).byteLength]).toEqual([200, "0", 0]);
    expect(redeemDownload(token, 3, undefined, withRange("bytes=0-")).status).toBe(416);
  });

  test("a folder zip is not resumable: Range is ignored and no Accept-Ranges is sent", () => {
    const cwd = realRoot();
    mkdirSync(join(cwd, "d"));
    writeFileSync(join(cwd, "d", "x.txt"), "abc");
    const res = redeemDownload(mintDownload(cwd, "d", 1).token, 2, undefined, withRange("bytes=5-9"));
    expect(res.status).toBe(200);
    expect(res.headers.get("accept-ranges")).toBeNull();
    expect(res.headers.get("content-range")).toBeNull();
  });
});

describe("over a real socket (Bun.serve)", () => {
  const big = new Uint8Array(3 * 1024 * 1024 + 7).map((_, i) => (i * 31) % 256);
  let server: ReturnType<typeof Bun.serve> | undefined;
  afterEach(() => server?.stop(true));

  test("a full download, a second GET of the same link, and a Range resume all agree with the file", async () => {
    const { db, cwd } = makeProject(ctx.home);
    writeFileSync(join(cwd, "big.bin"), big);
    const mod = makeFilesModule(async () => ({ tracked: true }));
    server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (req) => mod.read(db as never, new URL(req.url), req, RW) as Response });
    const url = `http://127.0.0.1:${server.port}/api/workspace/files/dl/${mintDownload(realpathSync(cwd), "big.bin", Date.now(), cwd).token}`;
    const first = await fetch(url);
    expect(first.status).toBe(200);
    expect(new Uint8Array(await first.arrayBuffer())).toEqual(big);
    const again = await fetch(url);
    expect(again.status).toBe(200);
    expect(new Uint8Array(await again.arrayBuffer())).toEqual(big);
    const cut = 1_234_567;
    const rest = await fetch(url, { headers: { range: `bytes=${cut}-` } });
    expect(rest.status).toBe(206);
    expect(rest.headers.get("content-range")).toBe(`bytes ${cut}-${big.length - 1}/${big.length}`);
    expect(new Uint8Array(await rest.arrayBuffer())).toEqual(big.subarray(cut));
    expect((await fetch(url, { headers: { range: `bytes=${big.length}-` } })).status).toBe(416);
  });
});
