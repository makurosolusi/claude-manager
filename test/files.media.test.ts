import { describe, expect, test } from "bun:test";
import { mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { markActor } from "../src/server/access.guard.ts";
import { MAX_LINKS, MEDIA_MAX_MS, mintMedia, PIECE_MAX, redeemMedia } from "../src/server/files.media.ts";
import { makeFilesServeModule } from "../src/server/files.serve.api.ts";
import type { Root } from "../src/server/files.serve.roots.ts";
import { BASE, PORT, RO, RW, TOKEN } from "./claude.fixture.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
const HEADERS = { "x-cm-token": TOKEN, "sec-fetch-site": "same-origin", origin: `http://127.0.0.1:${PORT}`, "content-type": "application/json" };
const URL_MEDIA = `${BASE}/api/files/media`;
const SIZE = 3 * PIECE_MAX;
const MINUTE = 60_000;

function rig() {
  const proj = join(realpathSync(ctx.home), "proj");
  const outside = join(realpathSync(ctx.home), "outside");
  for (const d of [proj, outside, join(proj, "dir")]) mkdirSync(d, { recursive: true });
  const bytes = new Uint8Array(SIZE).map((_, i) => (i * 7 + (i >> 11)) & 0xff);
  const clip = join(proj, "clip.mp4");
  writeFileSync(clip, bytes);
  writeFileSync(join(proj, "pic.png"), "png");
  writeFileSync(join(proj, ".env"), "X=1");
  writeFileSync(join(outside, "other.mp4"), "other");
  const roots: Root[] = [{ raw: proj, real: proj, project: true }];
  const clock = { now: 1_000_000 };
  const mod = makeFilesServeModule(async () => roots, () => clock.now);
  const post = async (body: unknown, init: { headers?: Record<string, string>; session?: typeof RW; agent?: boolean } = {}) => {
    const req = new Request(URL_MEDIA, { method: "POST", headers: init.headers ?? HEADERS, body: typeof body === "string" ? body : JSON.stringify(body) });
    if (init.agent) markActor(req, "manager:abcdef123456");
    return mod.write(req, undefined as never, "/api/files/media", init.session ?? RW, PORT);
  };
  const mint = async (path = clip) => ((await (await post({ path })).json()) as { url: string }).url;
  const get = async (url: string, headers: Record<string, string> = {}) => {
    const full = new URL(url, BASE);
    return (await mod.read(undefined as never, full, new Request(full, { headers }), RW, PORT))!;
  };
  return { proj, outside, clip, bytes, roots, clock, mod, post, mint, get };
}

const bytesOf = async (res: Response) => new Uint8Array(await res.arrayBuffer());

describe("getting a link", () => {
  test("a video in an allowed folder: url, type, size, not cached", async () => {
    const { clip, post } = rig();
    const res = await post({ path: clip });
    expect([res.status, res.headers.get("cache-control")]).toEqual([200, "no-store"]);
    const body = (await res.json()) as { url: string; type: string; size: number };
    expect(body.url).toMatch(/^\/api\/files\/media\/[A-Za-z0-9_-]{43}$/);
    expect([body.type, body.size]).toEqual(["video/mp4", SIZE]);
  });

  test("no token, cross-origin, cross-site, read-only and an agent are refused", async () => {
    const { clip, post } = rig();
    const { "x-cm-token": _token, ...noToken } = HEADERS;
    for (const init of [{ headers: noToken }, { headers: { ...HEADERS, origin: "http://evil.example" } }, { headers: { ...HEADERS, "sec-fetch-site": "cross-site" } }, { session: RO }, { agent: true }]) {
      expect((await post({ path: clip }, init)).status).toBe(403);
    }
  });

  test("what is not a media file inside the folders gets a refusal, never a link", async () => {
    const { proj, outside, post } = rig();
    const cases: [unknown, number][] = [
      [{ path: join(proj, "pic.png") }, 400], [{ path: join(proj, "dir") }, 404], [{ path: join(outside, "other.mp4") }, 403],
      [{ path: join(proj, ".env") }, 403], [{ path: join(proj, "gone.mp4") }, 404], [{}, 400], [{ path: 5 }, 400], [null, 400], ["not json", 400],
    ];
    for (const [body, status] of cases) {
      const res = await post(body);
      expect([body, res.status]).toEqual([body, status]);
      expect(await res.text()).not.toContain("/api/files/media/");
    }
  });
});

describe("playing from a link", () => {
  test("a range is answered with at most one piece, and the pieces make up the file", async () => {
    const { bytes, mint, get } = rig();
    const url = await mint();
    const first = await get(url, { range: "bytes=0-" });
    expect([first.status, first.headers.get("content-range"), first.headers.get("content-length")]).toEqual([206, `bytes 0-1048575/${SIZE}`, String(PIECE_MAX)]);
    expect((await bytesOf(first)).length).toBe(PIECE_MAX);
    const ten = await get(url, { range: "bytes=1048576-1048585" });
    expect(await bytesOf(ten)).toEqual(bytes.slice(1048576, 1048586));
    const tail = await get(url, { range: "bytes=-500" });
    expect(await bytesOf(tail)).toEqual(bytes.slice(-500));
    expect((await get(url, { range: "bytes=9999999-" })).status).toBe(416);
    const pieces: Uint8Array[] = [];
    for (let at = 0; at < SIZE; at += pieces.at(-1)!.length) pieces.push(await bytesOf(await get(url, { range: `bytes=${at}-` })));
    expect(Buffer.concat(pieces).equals(bytes)).toBe(true);
  });

  test("without a Range the whole file, with the headers of a served file and no page token", async () => {
    const { bytes, mint, get } = rig();
    const res = await get(await mint());
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("video/mp4");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("content-security-policy")).toContain("sandbox");
    expect(Buffer.from(await bytesOf(res)).equals(bytes)).toBe(true);
  });

  test("If-Range with an old version answers the whole file", async () => {
    const { mint, get } = rig();
    const res = await get(await mint(), { range: "bytes=0-9", "if-range": '"old"' });
    expect([res.status, res.headers.get("content-length")]).toEqual([200, String(SIZE)]);
  });

  test("through a real server the piece stays a piece", async () => {
    const { bytes, mint, get } = rig();
    const url = await mint();
    const server = Bun.serve({ port: 0, fetch: (req) => get(new URL(req.url).pathname, { range: req.headers.get("range")! }) });
    try {
      const res = await fetch(new URL(url, server.url), { headers: { range: "bytes=10-" } });
      expect([res.status, res.headers.get("content-length"), res.headers.get("content-range")]).toEqual([206, String(PIECE_MAX), `bytes 10-${PIECE_MAX + 9}/${SIZE}`]);
      expect(Buffer.from(await bytesOf(res)).equals(bytes.slice(10, PIECE_MAX + 10))).toBe(true);
    } finally {
      await server.stop(true);
    }
  });
});

describe("how long a link lives", () => {
  test("unopened it ends after 60 s", async () => {
    const { clock, mint, get } = rig();
    const url = await mint();
    clock.now += 61_000;
    expect((await get(url)).status).toBe(404);
  });

  test("each use keeps it 30 minutes more, never past 6 hours", async () => {
    const { clock, mint, get } = rig();
    const start = clock.now;
    const url = await mint();
    const at = async (ms: number) => {
      clock.now = start + ms;
      return (await get(url, { range: "bytes=0-0" })).status;
    };
    expect(await at(50_000)).toBe(206);
    expect(await at(50_000 + 29 * MINUTE)).toBe(206);
    for (let ms = 50_000 + 29 * MINUTE; ms < MEDIA_MAX_MS; ms += 29 * MINUTE) expect(await at(ms)).toBe(206);
    expect(await at(MEDIA_MAX_MS + 1000)).toBe(404);
  });

  test("an unknown or malformed token is one plain 404 that does not repeat it", async () => {
    const { get } = rig();
    for (const url of ["/api/files/media/nope", "/api/files/media/", "/api/files/media", "/api/files/media/a/b"]) {
      const res = await get(url);
      expect([res.status, await res.json()]).toEqual([404, { error: "This media link expired. Open the file again" }]);
    }
  });

  test("a file deleted or swapped for a link elsewhere after the mint is never served", async () => {
    const { proj, outside, clip, mint, get } = rig();
    const url = await mint();
    rmSync(clip);
    expect((await get(url)).status).toBe(404);
    symlinkSync(join(outside, "other.mp4"), clip);
    const out = await get(url);
    expect(out.status).toBe(403);
    expect(await out.text()).not.toContain(url.split("/").at(-1)!);
    rmSync(clip);
    writeFileSync(join(proj, "next.mp4"), "next"); // inside the folders, but not the file the link is for
    symlinkSync(join(proj, "next.mp4"), clip);
    expect((await get(url)).status).toBe(404);
  });

  test("when full the oldest link is dropped", async () => {
    const { clip, roots } = rig();
    const now = 5_000_000;
    const tokens = Array.from({ length: MAX_LINKS + 1 }, () => mintMedia(clip, now));
    const status = async (token: string) => (await redeemMedia(token, now, async () => roots, new Headers({ range: "bytes=0-0" }))).status;
    expect([await status(tokens[0]!), await status(tokens[1]!), await status(tokens.at(-1)!)]).toEqual([404, 206, 206]);
  });
});
