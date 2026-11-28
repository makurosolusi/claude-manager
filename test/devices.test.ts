import type { Database } from "bun:sqlite";
import { beforeEach, describe, expect, test } from "bun:test";
import type { Server } from "bun";
import { readFileSync, statSync, writeFileSync } from "node:fs";
import { run } from "../src/cli.ts";
import { allowlists } from "../src/server/access.guard.ts";
import { handleRequest } from "../src/server/dashboard.api.ts";
import { gatedFetch } from "../src/server/dashboard.serve.ts";
import {
  deviceOf, devicesPath, listDevices, MAX_LIVE_CODES, onRevoke, pair, pairCode, PAIR_CODE_TTL_MS, PAIR_LOCKOUT_MS, PAIR_MAX_FAILURES, resetPairLimits, revoke,
} from "../src/server/devices.store.ts";
import type { WriteSession } from "../src/server/write.guard.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
// test-only values
const PORT = 5757;
const LAN = "192.168.1.20";
const HOST = `${LAN}:${PORT}`;
const IP = "192.168.1.30";
const TOKEN = "t".repeat(64);
const NO_DB = null as unknown as Database; // test-only: device routes never touch the db
const access = allowlists({ allowedHosts: ["box.tail.ts.net"], allowedOrigins: [] }, LAN, PORT);
const RW: WriteSession = { readOnly: false, token: TOKEN, access };

beforeEach(() => resetPairLimits());

const withCookie = (token: string) => new Request(`http://${HOST}/api/devices`, { headers: { host: HOST, cookie: `x=1; cm_device=${token}` } });
const later = (ms: number) => new Date(Date.now() + ms);
const inner = (session: WriteSession) => (r: Request) => handleRequest(r, NO_DB, PORT, undefined, session) ?? new Response("Not Found", { status: 404 });
const server = (ip: string) => ({ requestIP: () => ({ address: ip }) }) as unknown as Server<unknown>;
/** A request as the real server sees it: through the access gate, then the API. */
const call = (r: Request, ip = IP, session = RW) => gatedFetch(inner(session), session.access!)(r, server(ip));

function pairReq(body: unknown, headers: Record<string, string> = {}, host = HOST) {
  return new Request(`http://${host}/api/devices/pair`, {
    method: "POST",
    headers: { host, origin: `http://${host}`, "content-type": "application/json", "sec-fetch-site": "same-origin", "user-agent": "TestPhone/1", ...headers },
    body: JSON.stringify(body),
  });
}

describe("store", () => {
  test("pair code: 8 Crockford chars, 10 minutes, at most 3 live", () => {
    const { code, expiresAt } = pairCode();
    expect(code).toMatch(/^[0-9A-HJKMNP-TV-Z]{8}$/);
    expect(Date.parse(expiresAt) - Date.now()).toBeGreaterThan(PAIR_CODE_TTL_MS - 5000);
    const codes = Array.from({ length: MAX_LIVE_CODES + 1 }, () => pairCode().code);
    expect(pair(codes[0]!, "old", IP).ok).toBe(false); // pushed out by the newer ones
    expect(pair(codes.at(-1)!, "new", IP).ok).toBe(true);
  });

  test("pairing works, the code is single use, lower case and look-alikes are accepted", () => {
    const { code } = pairCode();
    const r = pair(` ${code.toLowerCase().replace(/1/g, "l").replace(/0/g, "o")} `, "My phone", IP, "UA");
    if (!r.ok) throw new Error(r.error);
    expect(r.device.name).toBe("My phone");
    expect(deviceOf(withCookie(r.token))?.id).toBe(r.device.id);
    expect(pair(code, "again", IP)).toMatchObject({ ok: false, status: 403 });
  });

  test("a code expires", () => {
    const { code } = pairCode();
    expect(pair(code, "late", IP, "", later(PAIR_CODE_TTL_MS + 1000))).toMatchObject({ ok: false, status: 403 });
  });

  test("wrong codes are counted per IP, then a lockout applies even to a good code", () => {
    const { code } = pairCode();
    for (let i = 0; i < PAIR_MAX_FAILURES; i++) expect(pair("WRONG000", "x", IP)).toMatchObject({ status: 403 });
    const locked = pair(code, "x", IP);
    expect(locked).toMatchObject({ ok: false, status: 429 });
    expect(locked.ok || locked.retryAfterS).toBeGreaterThan(0);
    expect(pair(code, "x", "10.0.0.9").ok).toBe(true); // another IP is not locked
    const next = pairCode().code;
    expect(pair(next, "x", IP, "", later(PAIR_LOCKOUT_MS - 1000)).ok).toBe(false);
    expect(pair(next, "x", IP, "", later(PAIR_LOCKOUT_MS + 1000)).ok).toBe(true);
  });

  test("the token and code are never stored in plaintext; file mode 0600", () => {
    const { code } = pairCode();
    const r = pair(code, "p", IP);
    if (!r.ok) throw new Error(r.error);
    const text = readFileSync(devicesPath(), "utf8");
    expect(text).not.toContain(r.token);
    expect(text).not.toContain(code);
    expect(text).toContain(new Bun.CryptoHasher("sha256").update(r.token).digest("hex"));
    expect(statSync(devicesPath()).mode & 0o777).toBe(0o600);
    expect(JSON.stringify(listDevices())).not.toContain("tokenHash");
  });

  test("revoke fires onRevoke; a revoke written by another process is seen on the next read", () => {
    const seen: string[] = [];
    const off = onRevoke((id) => seen.push(id));
    const a = pair(pairCode().code, "a", IP);
    const b = pair(pairCode().code, "b", IP);
    if (!a.ok || !b.ok) throw new Error("pair failed");
    expect(revoke(a.device.id)).toEqual([a.device.id]);
    expect(deviceOf(withCookie(a.token))).toBeNull();
    const file = JSON.parse(readFileSync(devicesPath(), "utf8"));
    writeFileSync(devicesPath(), JSON.stringify({ ...file, devices: [] })); // the CLI's write
    expect(deviceOf(withCookie(b.token))).toBeNull();
    expect(seen).toEqual([a.device.id, b.device.id]);
    off();
  });
});

describe("routes", () => {
  test("POST /api/devices/pair sets an HttpOnly SameSite=Strict cookie, no Secure on plain http", async () => {
    const { code } = pairCode();
    const res = await call(pairReq({ code, name: "iPhone" }));
    expect(res.status).toBe(201);
    const sc = res.headers.get("set-cookie")!;
    expect(sc).toMatch(/^cm_device=[0-9a-f]{64}; HttpOnly; SameSite=Strict; Path=\/; Max-Age=31536000$/);
    const token = /cm_device=([0-9a-f]+)/.exec(sc)![1]!;
    const res2 = await call(withCookie(token));
    expect(res2.status).toBe(200);
    const list = (await res2.json()) as { devices: { name: string; ua: string }[] };
    expect(list.devices).toEqual([expect.objectContaining({ name: "iPhone", ua: "TestPhone/1" })]);
  });

  test("Secure only behind an https allowedHosts proxy; X-Forwarded-Proto alone is ignored", async () => {
    const proxied = await call(pairReq({ code: pairCode().code }, { origin: "https://box.tail.ts.net" }, "box.tail.ts.net"), "127.0.0.1");
    expect(proxied.headers.get("set-cookie")).toMatch(/; Secure$/);
    const spoofed = await call(pairReq({ code: pairCode().code }, { "x-forwarded-proto": "https" }));
    expect(spoofed.headers.get("set-cookie")).not.toContain("Secure");
  });

  test("pair: wrong code 403, used code 403, evil origin 403, read-only 403, bad body 400", async () => {
    const { code } = pairCode();
    expect((await call(pairReq({ code: "NOPE1234" }))).status).toBe(403);
    expect((await call(pairReq({ code }, { origin: "http://evil.example" }))).status).toBe(403);
    expect((await call(pairReq({ code }, { "sec-fetch-site": "cross-site" }))).status).toBe(403);
    expect((await call(pairReq({ code }), IP, { ...RW, readOnly: true, token: null })).status).toBe(403);
    expect((await call(pairReq({ name: "x" }))).status).toBe(400);
    expect((await call(pairReq({ code }))).status).toBe(201);
    expect((await call(pairReq({ code }))).status).toBe(403);
  });

  test("pair lockout through HTTP is 429 with Retry-After", async () => {
    for (let i = 0; i < PAIR_MAX_FAILURES; i++) await call(pairReq({ code: "NOPE1234" }));
    const res = await call(pairReq({ code: pairCode().code }));
    expect(res.status).toBe(429);
    expect(Number(res.headers.get("retry-after"))).toBeGreaterThan(0);
  });

  test("a revoked cookie gets 401; DELETE unknown id is 404", async () => {
    const r = pair(pairCode().code, "p", IP);
    if (!r.ok) throw new Error(r.error);
    const del = (id: string) => new Request(`http://127.0.0.1:${PORT}/api/devices/${id}`, { method: "DELETE", headers: { host: `127.0.0.1:${PORT}`, origin: `http://127.0.0.1:${PORT}`, "x-cm-token": TOKEN } });
    expect((await call(del(r.device.id), "127.0.0.1")).status).toBe(200);
    expect((await call(withCookie(r.token))).status).toBe(401);
    expect((await call(del(r.device.id), "127.0.0.1")).status).toBe(404);
  });

  test("pair-code is loopback only; GET /pair serves the page to anyone on an allowed Host", async () => {
    const mk = (host: string) => new Request(`http://${host}/api/devices/pair-code`, { method: "POST", headers: { host, origin: `http://${host}`, "x-cm-token": TOKEN, "content-type": "application/json" }, body: "{}" });
    const ok = await call(mk(`127.0.0.1:${PORT}`), "127.0.0.1");
    expect(ok.status).toBe(201);
    expect(((await ok.json()) as { url: string }).url).toMatch(new RegExp(`^http://${LAN}:5757/pair\\?c=[0-9A-Z]{8}$`));
    const r = pair(pairCode().code, "p", IP);
    if (!r.ok) throw new Error(r.error);
    expect((await call(new Request(mk(HOST), { headers: { ...Object.fromEntries(mk(HOST).headers), cookie: `cm_device=${r.token}` } }))).status).toBe(403);
    const page = await call(new Request(`http://${HOST}/pair`, { headers: { host: HOST, accept: "text/html" } }));
    expect(page.status).toBe(200);
    expect(await page.text()).toContain("Pair this device");
  });
});

describe("CLI", () => {
  const capture = async (argv: string[]) => {
    const lines: string[] = [];
    const log = console.log;
    console.log = (...a: unknown[]) => lines.push(a.join(" "));
    try {
      return { code: await run(argv), out: lines.join("\n") };
    } finally {
      console.log = log;
    }
  };

  test("devices pair prints code, URL and expiry; list and revoke work", async () => {
    const p = await capture(["devices", "pair"]);
    expect(p.code).toBe(0);
    const code = /code: ([0-9A-Z]{8})/.exec(p.out)![1]!;
    expect(p.out).toContain(`/pair?c=${code}`);
    expect(p.out).toMatch(/expires at .+ \(single use\)/);
    const r = pair(code, "Pixel", IP);
    if (!r.ok) throw new Error(r.error);
    expect((await capture(["devices", "list"])).out).toContain(`${r.device.id}  Pixel`);
    expect((await capture(["devices", "revoke", r.device.id])).out).toBe("revoked 1 device");
    expect((await capture(["devices", "list"])).out).toBe("no paired devices");
    await expect(capture(["devices", "revoke", r.device.id])).rejects.toThrow(`device ${r.device.id} not found`);
  });
});
