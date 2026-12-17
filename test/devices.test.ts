import type { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import type { Server } from "bun";
import { readFileSync, writeFileSync } from "node:fs";
import { run } from "../src/cli.ts";
import { allowlists } from "../src/server/access.guard.ts";
import { handleRequest } from "../src/server/dashboard.api.ts";
import { gatedFetch } from "../src/server/dashboard.serve.ts";
import { pairUrl } from "../src/server/devices.api.ts";
import {
  deviceOf, devicesPath, LAST_SEEN_WRITE_MS, listDevices, MAX_LIVE_CODES, onRevoke, pair, pairCode, PAIR_CODE_TTL_MS, PAIR_FAILURE_WINDOW_MS,
  PAIR_GLOBAL_MAX_FAILURES, PAIR_LOCKOUT_MS, PAIR_MAX_FAILURES, resetPairLimits, revoke,
} from "../src/server/devices.store.ts";
import type { WriteSession } from "../src/server/write.guard.ts";
import { useTempHome } from "./test.home.ts";
import { expectMode } from "./test.platform.ts";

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
afterEach(() => resetPairLimits()); // a lockout must not reach the next test file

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
  test("pair code: 8 Crockford chars, 10 minutes, at most 3 live", async () => {
    const { code, expiresAt } = await pairCode();
    expect(code).toMatch(/^[0-9A-HJKMNP-TV-Z]{8}$/);
    expect(Date.parse(expiresAt) - Date.now()).toBeGreaterThan(PAIR_CODE_TTL_MS - 5000);
    const codes: string[] = [];
    for (let i = 0; i <= MAX_LIVE_CODES; i++) codes.push((await pairCode()).code);
    expect((await pair(codes[0]!, "old", IP)).ok).toBe(false); // pushed out by the newer ones
    expect((await pair(codes.at(-1)!, "new", IP)).ok).toBe(true);
  });

  test("pairing works, the code is single use, lower case and look-alikes are accepted", async () => {
    const { code } = await pairCode();
    const r = await pair(` ${code.toLowerCase().replace(/1/g, "l").replace(/0/g, "o")} `, "My phone", IP, "UA");
    if (!r.ok) throw new Error(r.error);
    expect(r.device.name).toBe("My phone");
    expect(deviceOf(withCookie(r.token))?.id).toBe(r.device.id);
    expect(await pair(code, "again", IP)).toMatchObject({ ok: false, status: 403 });
  });

  test("a code expires", async () => {
    const { code } = await pairCode();
    expect(await pair(code, "late", IP, "", later(PAIR_CODE_TTL_MS + 1000))).toMatchObject({ ok: false, status: 403 });
  });

  test("wrong codes are counted per IP, then a lockout applies even to a good code", async () => {
    const { code } = await pairCode();
    for (let i = 0; i < PAIR_MAX_FAILURES; i++) expect(await pair("WRONG000", "x", IP)).toMatchObject({ status: 403 });
    const locked = await pair(code, "x", IP);
    expect(locked).toMatchObject({ ok: false, status: 429 });
    expect(locked.ok || locked.retryAfterS).toBeGreaterThan(0);
    expect((await pair(code, "x", "10.0.0.9")).ok).toBe(true); // another IP is not locked
    const next = (await pairCode()).code;
    expect((await pair(next, "x", IP, "", later(PAIR_LOCKOUT_MS - 1000))).ok).toBe(false);
    expect((await pair(next, "x", IP, "", later(PAIR_LOCKOUT_MS + 1000))).ok).toBe(true);
  });

  test("failures older than the window are pruned, so they don't add up to a lockout", async () => {
    for (let i = 0; i < PAIR_MAX_FAILURES - 1; i++) await pair("WRONG000", "x", IP);
    const { code } = await pairCode();
    expect(await pair("WRONG000", "x", IP, "", later(PAIR_FAILURE_WINDOW_MS + 1000))).toMatchObject({ status: 403 });
    expect((await pair(code, "x", IP, "", later(PAIR_FAILURE_WINDOW_MS + 2000))).ok).toBe(true);
  });

  test("PAIR_GLOBAL_MAX_FAILURES across many IPs cancels every live code", async () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    const { code } = await pairCode();
    for (let i = 0; i < PAIR_GLOBAL_MAX_FAILURES; i++) expect(await pair("WRONG000", "x", `10.1.0.${i}`)).toMatchObject({ status: 403 });
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
    expect(await pair(code, "x", "10.2.0.1")).toMatchObject({ ok: false, status: 403 });
    expect(JSON.parse(readFileSync(devicesPath(), "utf8")).codes).toEqual([]);
    expect((await pair((await pairCode()).code, "x", "10.2.0.1")).ok).toBe(true); // a fresh code works
  });

  test("concurrent pairs never drop each other's device", async () => {
    const codes: string[] = [];
    for (let i = 0; i < 3; i++) codes.push((await pairCode()).code);
    const rs = await Promise.all(codes.map((c, i) => pair(c, `p${i}`, IP)));
    expect(rs.every((r) => r.ok)).toBe(true);
    expect(listDevices().map((d) => d.name).sort()).toEqual(["p0", "p1", "p2"]);
  });

  test("a stale lastSeenAt is bumped under the lock, once", async () => {
    const r = await pair((await pairCode()).code, "p", IP);
    if (!r.ok) throw new Error(r.error);
    const soon = later(LAST_SEEN_WRITE_MS + 1000);
    deviceOf(withCookie(r.token), soon);
    deviceOf(withCookie(r.token), soon);
    for (let i = 0; i < 50 && listDevices()[0]!.lastSeenAt !== soon.toISOString(); i++) await Bun.sleep(10);
    expect(listDevices()[0]!.lastSeenAt).toBe(soon.toISOString());
  });

  test("the token and code are never stored in plaintext; file mode 0600", async () => {
    const { code } = await pairCode();
    const r = await pair(code, "p", IP);
    if (!r.ok) throw new Error(r.error);
    const text = readFileSync(devicesPath(), "utf8");
    expect(text).not.toContain(r.token);
    expect(text).not.toContain(code);
    expect(text).toContain(new Bun.CryptoHasher("sha256").update(r.token).digest("hex"));
    expectMode(devicesPath(), 0o600);
    expect(JSON.stringify(listDevices())).not.toContain("tokenHash");
  });

  test("revoke fires onRevoke; a revoke written by another process is seen on the next read", async () => {
    const seen: string[] = [];
    const off = onRevoke((id) => seen.push(id));
    const a = await pair((await pairCode()).code, "a", IP);
    const b = await pair((await pairCode()).code, "b", IP);
    if (!a.ok || !b.ok) throw new Error("pair failed");
    expect(await revoke(a.device.id)).toEqual([a.device.id]);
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
    const { code } = await pairCode();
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
    const proxied = await call(pairReq({ code: (await pairCode()).code }, { origin: "https://box.tail.ts.net" }, "box.tail.ts.net"), "127.0.0.1");
    expect(proxied.headers.get("set-cookie")).toMatch(/; Secure$/);
    const spoofed = await call(pairReq({ code: (await pairCode()).code }, { "x-forwarded-proto": "https" }));
    expect(spoofed.headers.get("set-cookie")).not.toContain("Secure");
  });

  test("pair: wrong code 403, used code 403, evil origin 403, read-only 403, bad body 400", async () => {
    const { code } = await pairCode();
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
    const res = await call(pairReq({ code: (await pairCode()).code }));
    expect(res.status).toBe(429);
    expect(Number(res.headers.get("retry-after"))).toBeGreaterThan(0);
  });

  test("behind a loopback proxy the lockout is per forwarded client, not per socket peer", async () => {
    const proxy: WriteSession = { readOnly: false, token: TOKEN, access: allowlists({ allowedHosts: ["box.tail.ts.net"], allowedOrigins: [] }, "127.0.0.1", PORT) };
    // the proxy appends the real client last; the first entry is whatever the client claimed
    const as = (real: string, code: string) => call(pairReq({ code }, { "x-forwarded-for": `10.9.9.9, ${real}` }, "box.tail.ts.net"), "127.0.0.1", proxy);
    for (let i = 0; i < PAIR_MAX_FAILURES; i++) await as("198.51.100.1", "NOPE1234");
    expect((await as("198.51.100.1", "NOPE1234")).status).toBe(429); // the guesser is locked out
    expect((await as("198.51.100.2", "NOPE1234")).status).toBe(403); // another visitor is not
    expect((await as("198.51.100.2", (await pairCode()).code)).status).toBe(201);
  });

  test("a direct non-loopback client is keyed on its socket ip, so rotating X-Forwarded-For does not dodge the lockout", async () => {
    const direct = (i: number) => call(pairReq({ code: "NOPE1234" }, { "x-forwarded-for": `198.51.100.${i}` }), IP);
    for (let i = 0; i < PAIR_MAX_FAILURES; i++) await direct(i);
    expect((await direct(99)).status).toBe(429);
  });

  test("a revoked cookie gets 401; DELETE unknown id is 404", async () => {
    const r = await pair((await pairCode()).code, "p", IP);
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
    // allowedHosts is set, so the link is the proxy's https name, not the LAN address
    expect(((await ok.json()) as { url: string }).url).toMatch(/^https:\/\/box\.tail\.ts\.net\/pair#c=[0-9A-Z]{8}$/);
    expect(pairUrl(LAN, PORT, "ABCD2345")).toBe(`http://${LAN}:5757/pair#c=ABCD2345`);
    expect(pairUrl("127.0.0.1", PORT, "ABCD2345", "dash.example.com")).toBe("https://dash.example.com/pair#c=ABCD2345");
    const r = await pair((await pairCode()).code, "p", IP);
    if (!r.ok) throw new Error(r.error);
    expect((await call(new Request(mk(HOST), { headers: { ...Object.fromEntries(mk(HOST).headers), cookie: `cm_device=${r.token}` } }))).status).toBe(403);
    const page = await call(new Request(`http://${HOST}/pair`, { headers: { host: HOST, accept: "text/html" } }));
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain("Pair this device");
    expect(html).toContain("location.hash");
    expect(html).not.toContain("location.search");
  });
});

describe("CLI", () => {
  const capture = async (argv: string[]) => {
    const lines: string[] = [];
    const log = console.log;
    console.log = (...a: unknown[]) => lines.push(a.join(" "));
    // The owner's terminal, also when the suite is run from an agent session.
    const env = { ...process.env };
    for (const k of ["CLAUDECODE", "CLAUDE_CODE_SESSION_ID", "CLAUDE_MANAGER_HOST_SESSION"]) delete process.env[k];
    try {
      return { code: await run(argv), out: lines.join("\n") };
    } finally {
      for (const k of ["CLAUDECODE", "CLAUDE_CODE_SESSION_ID", "CLAUDE_MANAGER_HOST_SESSION"]) if (env[k] !== undefined) process.env[k] = env[k];
      console.log = log;
    }
  };

  test("devices pair prints code, URL and expiry; list and revoke work", async () => {
    const p = await capture(["devices", "pair"]);
    expect(p.code).toBe(0);
    const code = /code: ([0-9A-Z]{8})/.exec(p.out)![1]!;
    expect(p.out).toContain(`/pair#c=${code}`);
    expect(p.out).toMatch(/expires at .+ \(single use\)/);
    const r = await pair(code, "Pixel", IP);
    if (!r.ok) throw new Error(r.error);
    expect((await capture(["devices", "list"])).out).toContain(`${r.device.id}  Pixel`);
    expect((await capture(["devices", "revoke", r.device.id])).out).toBe("revoked 1 device");
    expect((await capture(["devices", "list"])).out).toBe("no paired devices");
    await expect(capture(["devices", "revoke", r.device.id])).rejects.toThrow(`device ${r.device.id} not found`);
  });
});
