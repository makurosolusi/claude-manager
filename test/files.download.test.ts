import { describe, expect, test } from "bun:test";
import { mkdirSync, realpathSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { allowlists, checkAccess } from "../src/server/access.guard.ts";
import { addHostLabel } from "../src/nodes/remotes.names.ts";
import { DOWNLOAD_TTL_MS, MAX_ZIP_ENTRIES, mintDownload, redeemDownload } from "../src/server/files.download.ts";
import { makeFilesModule } from "../src/server/workspace.files.api.ts";
import { BASE, makeProject, PORT, RW, TOKEN } from "./claude.fixture.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
const mod = makeFilesModule(async () => ({ tracked: true }));

/** The entries of a zip by its central directory: name, size and CRC-32 as stored. Throws on a malformed archive. */
function listZip(buf: Uint8Array): { name: string; size: number; crc: number; data: Uint8Array }[] {
  const v = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const eocd = buf.byteLength - 22;
  expect(v.getUint32(eocd, true)).toBe(0x06054b50);
  const count = v.getUint16(eocd + 10, true);
  let at = v.getUint32(eocd + 16, true);
  const out = [];
  for (let i = 0; i < count; i++) {
    expect(v.getUint32(at, true)).toBe(0x02014b50);
    const crc = v.getUint32(at + 16, true);
    const size = v.getUint32(at + 24, true);
    const nameLen = v.getUint16(at + 28, true);
    const local = v.getUint32(at + 42, true);
    const name = new TextDecoder().decode(buf.subarray(at + 46, at + 46 + nameLen));
    const start = local + 30 + v.getUint16(local + 26, true);
    out.push({ name, size, crc, data: buf.subarray(start, start + size) });
    at += 46 + nameLen;
  }
  return out;
}

/** A project folder as its real path (what resolveRoot hands the file service; a temp dir may sit behind a symlink). */
const realRoot = () => realpathSync(makeProject(ctx.home).cwd);
const body = async (r: Response) => new Uint8Array(await r.arrayBuffer());
const dl = (token: string) => redeemDownload(token);

describe("mint and redeem", () => {
  test("a file streams with its length as an attachment, and the same link answers again", async () => {
    const cwd = realRoot();
    writeFileSync(join(cwd, "a b.bin"), new Uint8Array([1, 2, 3, 4]));
    const { token, filename, kind } = mintDownload(cwd, "a b.bin");
    expect([kind, filename]).toEqual(["file", "a b.bin"]);
    const res = dl(token);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-disposition")).toBe("attachment; filename*=UTF-8''a%20b.bin");
    expect(res.headers.get("content-length")).toBe("4");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect([...(await body(res))]).toEqual([1, 2, 3, 4]);
    expect(dl(token).status).toBe(200); // a browser's retry of the same link (see files.download.range.test.ts for the window)
  });

  test("a token expires after the window, and an unknown one is 404", () => {
    const cwd = realRoot();
    writeFileSync(join(cwd, "f.txt"), "x");
    const t0 = 1_000_000;
    expect(redeemDownload(mintDownload(cwd, "f.txt", t0).token, t0 + DOWNLOAD_TTL_MS - 1).status).toBe(200);
    expect(redeemDownload(mintDownload(cwd, "f.txt", t0).token, t0 + DOWNLOAD_TTL_MS).status).toBe(404);
    expect(dl("A".repeat(43)).status).toBe(404);
  });

  test("a path outside the project, a missing file, .git and a link out are refused at mint", () => {
    const cwd = realRoot();
    writeFileSync(join(cwd, ".git", "config"), "[remote]");
    writeFileSync(join(ctx.home, "secret.txt"), "s");
    symlinkSync(join(ctx.home, "secret.txt"), join(cwd, "leak.txt"));
    symlinkSync(ctx.home, join(cwd, "leakdir"));
    for (const p of ["../secret.txt", "/etc/passwd", "nope.txt", ".git", ".git/config", "leak.txt", "leakdir"]) expect(() => mintDownload(cwd, p)).toThrow();
  });

  test("the path is checked again at redeem: a file swapped for a link out is refused", () => {
    const cwd = realRoot();
    writeFileSync(join(ctx.home, "secret.txt"), "s");
    writeFileSync(join(cwd, "f.txt"), "x");
    const { token } = mintDownload(cwd, "f.txt");
    unlinkSync(join(cwd, "f.txt"));
    symlinkSync(join(ctx.home, "secret.txt"), join(cwd, "f.txt"));
    expect(() => dl(token)).toThrow();
  });
});

describe("folder as zip", () => {
  test("holds exactly the folder: files, empty folders, names under the folder; no .git, no links out, bytes and CRC right", async () => {
    const cwd = realRoot();
    mkdirSync(join(cwd, "pkg", "sub"), { recursive: true });
    mkdirSync(join(cwd, "pkg", "empty"));
    mkdirSync(join(cwd, "pkg", ".git"));
    writeFileSync(join(cwd, "pkg", ".git", "config"), "token");
    const big = new Uint8Array(300_000).map((_, i) => i % 251);
    writeFileSync(join(cwd, "pkg", "big.bin"), big);
    writeFileSync(join(cwd, "pkg", "sub", "ünï.txt"), "héllo");
    writeFileSync(join(ctx.home, "secret.txt"), "s");
    symlinkSync(join(ctx.home, "secret.txt"), join(cwd, "pkg", "leak.txt"));
    symlinkSync(join(cwd, "pkg", "big.bin"), join(cwd, "pkg", "alias.bin"));
    const { token, filename } = mintDownload(cwd, "pkg");
    expect(filename).toBe("pkg.zip");
    const res = dl(token);
    expect(res.headers.get("content-type")).toBe("application/zip");
    const entries = listZip(await body(res));
    expect(entries.map((e) => e.name).sort()).toEqual(["pkg/", "pkg/alias.bin", "pkg/big.bin", "pkg/empty/", "pkg/sub/", "pkg/sub/ünï.txt"]);
    const byName = Object.fromEntries(entries.map((e) => [e.name, e]));
    expect(byName["pkg/big.bin"]!.data).toEqual(big);
    expect(byName["pkg/big.bin"]!.crc).toBe(Bun.hash.crc32(big));
    expect(new TextDecoder().decode(byName["pkg/sub/ünï.txt"]!.data)).toBe("héllo");
    expect(byName["pkg/empty/"]!.size).toBe(0);
  });

  test("unzip reads it", async () => {
    const cwd = realRoot();
    mkdirSync(join(cwd, "d"));
    writeFileSync(join(cwd, "d", "x.txt"), "abc");
    const out = join(ctx.home, "out.zip");
    writeFileSync(out, await body(dl(mintDownload(cwd, "d").token)));
    const test = Bun.spawnSync(["unzip", "-t", out]);
    expect(test.stdout.toString()).toContain("No errors detected");
  });

  test("too many entries is a 413 with a plain message at mint", () => {
    const cwd = realRoot();
    mkdirSync(join(cwd, "many"));
    for (let i = 0; i <= MAX_ZIP_ENTRIES; i++) writeFileSync(join(cwd, "many", `f${i}`), "");
    expect(() => mintDownload(cwd, "many")).toThrow(/too many for one zip/);
  });
});

describe("folder zip hardening", () => {
  test("a link inside the project to a .git file is left out of the zip, and minting it alone is refused", async () => {
    const cwd = realRoot();
    writeFileSync(join(cwd, ".git", "config"), "SECRET_TOKEN=abc");
    mkdirSync(join(cwd, "docs"));
    writeFileSync(join(cwd, "docs", "ok.txt"), "fine");
    symlinkSync(join(cwd, ".git", "config"), join(cwd, "docs", "cfg"));
    expect(() => mintDownload(cwd, "docs/cfg")).toThrow();
    const buf = await body(dl(mintDownload(cwd, "docs").token));
    expect(listZip(buf).map((e) => e.name).sort()).toEqual(["docs/", "docs/ok.txt"]);
    expect(new TextDecoder().decode(buf)).not.toContain("SECRET_TOKEN");
  });

  test("a file swapped for a link out of the project after the link was redeemed is skipped", async () => {
    const cwd = realRoot();
    mkdirSync(join(cwd, "d"));
    writeFileSync(join(cwd, "d", "a.txt"), "a");
    writeFileSync(join(cwd, "d", "b.txt"), "b");
    writeFileSync(join(ctx.home, "outside.txt"), "OUTSIDE_SECRET");
    const res = dl(mintDownload(cwd, "d").token); // the names are listed here, the bytes are read below
    unlinkSync(join(cwd, "d", "b.txt"));
    symlinkSync(join(ctx.home, "outside.txt"), join(cwd, "d", "b.txt"));
    const buf = await body(res);
    expect(listZip(buf).map((e) => e.name).sort()).toEqual(["d/", "d/a.txt"]);
    expect(new TextDecoder().decode(buf)).not.toContain("OUTSIDE_SECRET");
  });

  test("a backslash in a file name is written as an underscore", async () => {
    const cwd = realRoot();
    mkdirSync(join(cwd, "d"));
    writeFileSync(join(cwd, "d", "..\\..\\evil.bat"), "x");
    expect(listZip(await body(dl(mintDownload(cwd, "d").token))).map((e) => e.name).sort()).toEqual(["d/", "d/.._.._evil.bat"]);
  });

  test("a file that grows while it is zipped is cut at its listed size, and the zip carries a size estimate", async () => {
    const cwd = realRoot();
    mkdirSync(join(cwd, "d"));
    writeFileSync(join(cwd, "d", "log.txt"), "1234");
    const res = dl(mintDownload(cwd, "d").token);
    expect(Number(res.headers.get("x-total-estimate"))).toBeGreaterThan(4);
    writeFileSync(join(cwd, "d", "log.txt"), "1234567890");
    expect(listZip(await body(res)).find((e) => e.name === "d/log.txt")!.data).toEqual(new TextEncoder().encode("1234"));
  });

  test("redeem looks the project up again: a removed project is refused", () => {
    const cwd = realRoot();
    writeFileSync(join(cwd, "f.txt"), "x");
    const { token } = mintDownload(cwd, "f.txt", Date.now(), "proj-id");
    const asked: string[] = [];
    expect(() => redeemDownload(token, Date.now(), (id) => { asked.push(id); throw new Error("root: not a known project folder"); })).toThrow(/not a known project/);
    expect(asked).toEqual(["proj-id"]);
    expect(() => redeemDownload(token, Date.now(), (id) => { asked.push(id); throw new Error("root: not a known project folder"); })).toThrow(/not a known project/);
    expect(asked).toEqual(["proj-id", "proj-id"]); // asked again on the retry, not remembered from the first request
  });
});

describe("who can reach a link", () => {
  const PORT_ = 5757;
  const LAN = "192.168.1.20";
  const cfg = { allowedHosts: [], allowedOrigins: [] };
  const url = "/api/workspace/files/dl/" + "A".repeat(43);
  const request = (host: string, headers: Record<string, string> = {}) => new Request(`http://${host}${url}`, { headers: { host, ...headers } });

  test("an unpaired LAN device and a proxied request are 401 at the gate; loopback and a paired device pass", () => {
    expect(checkAccess(request(`${LAN}:${PORT_}`), "192.168.1.30", allowlists(cfg, LAN, PORT_), () => false)?.status).toBe(401);
    expect(checkAccess(request(`127.0.0.1:${PORT_}`, { "x-forwarded-for": "203.0.113.9" }), "127.0.0.1", allowlists(cfg, "127.0.0.1", PORT_), () => false)?.status).toBe(401);
    expect(checkAccess(request(`127.0.0.1:${PORT_}`), "127.0.0.1", allowlists(cfg, "127.0.0.1", PORT_), () => false)).toBeUndefined();
    expect(checkAccess(request(`${LAN}:${PORT_}`), "192.168.1.30", allowlists(cfg, LAN, PORT_), () => true)).toBeUndefined();
  });

  test("minting from another site is refused", async () => {
    const { db, cwd } = makeProject(ctx.home);
    writeFileSync(join(cwd, "f.txt"), "x");
    const u = new URL(`${BASE}/api/workspace/files/dl?${new URLSearchParams({ root: cwd })}`);
    const mint = (headers: Record<string, string>) => mod.write(new Request(u, { method: "POST", headers: { "x-cm-token": TOKEN, "content-type": "application/json", ...headers }, body: JSON.stringify({ path: "f.txt" }) }), db, u.pathname, RW, PORT);
    expect((await mint({ origin: "https://evil.example" })).status).toBe(403);
    expect((await mint({ origin: BASE, "sec-fetch-site": "cross-site" })).status).toBe(403);
    expect((await mint({})).status).toBe(403); // no Origin at all
    expect((await mint({ origin: BASE })).status).toBe(200);
  });
});

describe("HTTP", () => {
  test("POST mints a url that GET serves without a header, again for a retry; POST needs the token", async () => {
    const { db, cwd } = makeProject(ctx.home);
    writeFileSync(join(cwd, "f.txt"), "hello");
    const url = new URL(`${BASE}/api/workspace/files/dl?${new URLSearchParams({ root: cwd })}`);
    const send = (headers: Record<string, string>, payload: unknown = { path: "f.txt" }) => mod.write(new Request(url, { method: "POST", headers: { origin: BASE, "content-type": "application/json", ...headers }, body: JSON.stringify(payload) }), db, url.pathname, RW, PORT);
    expect((await send({})).status).toBe(403);
    expect((await send({ "x-cm-token": TOKEN }, { path: 5 })).status).toBe(400);
    expect((await send({ "x-cm-token": TOKEN }, { path: "../x" })).status).toBe(400);
    const minted = (await (await send({ "x-cm-token": TOKEN })).json()) as { url: string; filename: string };
    expect(minted.url).toMatch(/^\/api\/workspace\/files\/dl\/[A-Za-z0-9_-]{43}$/);
    expect(mod.matches(minted.url)).toBe(true);
    const get = () => mod.read(db, new URL(`${BASE}${minted.url}`)) as Response;
    const ok = get();
    expect(ok.status).toBe(200);
    expect(await ok.text()).toBe("hello");
    expect(get().status).toBe(200);
    expect(await (get()).text()).toBe("hello");
  });

  test("through an ssh tunnel (Host office.localhost:<laptop port>, wildcard bind): mint answers a relative url, the GET has Content-Length and announces its start", async () => {
    addHostLabel("office");
    const { db, cwd } = makeProject(ctx.home);
    writeFileSync(join(cwd, "app"), "x".repeat(70_000));
    const host = "office.localhost:5858";
    const cfg = { allowedHosts: [], allowedOrigins: [] };
    const gate = (req: Request) => checkAccess(req, "127.0.0.1", allowlists(cfg, "0.0.0.0", PORT), () => false); // peer is loopback (sshd), no device
    const mintUrl = new URL(`http://${host}/api/workspace/files/dl?${new URLSearchParams({ root: cwd })}`);
    const mint = new Request(mintUrl, { method: "POST", headers: { host, origin: `http://${host}`, "x-cm-token": TOKEN, "content-type": "application/json" }, body: JSON.stringify({ path: "app" }) });
    expect(gate(mint)).toBeUndefined();
    const res = await mod.write(mint, db, mintUrl.pathname, RW, PORT);
    expect(res.status).toBe(200);
    const { url } = (await res.json()) as { url: string };
    expect(url.startsWith("/")).toBe(true); // relative: the page keeps the host and port it was opened on
    const get = new Request(`http://${host}${url}?t=abcdef0123456789`, { headers: { host } });
    expect(gate(get)).toBeUndefined();
    const file = mod.read(db, new URL(get.url), get, RW) as Response;
    expect(file.status).toBe(200);
    expect(file.headers.get("content-length")).toBe("70000");
    expect(file.headers.get("set-cookie")).toBe("cm-dl-abcdef0123456789=200; Path=/; Max-Age=120; SameSite=Strict");
    expect((await file.arrayBuffer()).byteLength).toBe(70_000);
  });

  test("a spent link announces its refusal under the same ticket; a missing or odd ticket sets no cookie", () => {
    const { db } = makeProject(ctx.home);
    const asLink = (token: string, query: string) => mod.read(db, new URL(`${BASE}/api/workspace/files/dl/${token}${query}`), new Request(BASE), RW) as Response;
    const gone = "B".repeat(43);
    expect(asLink(gone, "?t=abcdef0123456789").headers.get("set-cookie")).toBe("cm-dl-abcdef0123456789=404; Path=/; Max-Age=120; SameSite=Strict");
    expect(asLink(gone, "").headers.get("set-cookie")).toBeNull();
    expect(asLink(gone, "?t=a%3Bb%20c").headers.get("set-cookie")).toBeNull(); // would inject a cookie attribute
  });
});
