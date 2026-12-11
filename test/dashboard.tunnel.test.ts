import type { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { allowlists, checkAccess, markActor } from "../src/server/access.guard.ts";
import { isLocal } from "../src/server/claude.auth.api.ts";
import { handleRequest } from "../src/server/dashboard.api.ts";
import { checkWrite, isTunnelRequest, type WriteSession } from "../src/server/write.guard.ts";

// test-only values: the remote dashboard listens on 5757, the laptop's end of the tunnel is 5858
const PORT = 5757;
const TUNNEL_PORT = 5858;
const TOKEN = "b".repeat(64);
const NO_DB = null as unknown as Database; // test-only: /api/session never touches the db
const access = allowlists({ allowedHosts: [], allowedOrigins: [] }, "127.0.0.1", PORT);
const session: WriteSession = { readOnly: false, token: TOKEN, access };

/** A request after the access gate saw it from `ip` (the gate records the TCP peer). */
function gated(host: string, ip = "127.0.0.1", headers: Record<string, string> = {}, init: RequestInit = {}, path = "/api/session"): Request {
  const r = new Request(`http://${host}${path}`, { ...init, headers: { host, ...headers } });
  checkAccess(r, ip, access, () => false);
  return r;
}
const session$ = (r: Request) => handleRequest(r, NO_DB, PORT, undefined, session) as Response;

describe("Host check through a tunnel", () => {
  test("localhost on the laptop's port with a loopback peer gets the token", async () => {
    const res = session$(gated(`localhost:${TUNNEL_PORT}`));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ write: true, token: TOKEN });
    expect(session$(gated(`127.0.0.1:${TUNNEL_PORT}`)).status).toBe(200);
  });

  test("the dashboard's own port still works", () => {
    expect(session$(gated(`localhost:${PORT}`)).status).toBe(200);
  });

  test("a foreign host name is refused even from a loopback peer (DNS rebinding)", () => {
    expect(session$(gated(`evil.example:${TUNNEL_PORT}`)).status).toBe(403);
    expect(session$(gated("localhost.evil.example:5858")).status).toBe(403);
  });

  test("a proxy header makes it a relayed request, not a tunnel", () => {
    for (const h of ["x-forwarded-for", "forwarded", "x-real-ip", "x-forwarded-host", "via"]) {
      expect(session$(gated(`localhost:${TUNNEL_PORT}`, "127.0.0.1", { [h]: "203.0.113.9" })).status).toBe(403);
    }
  });

  test("a non-loopback peer or a request that never passed the gate is refused", () => {
    expect(session$(gated(`localhost:${TUNNEL_PORT}`, "192.168.1.30")).status).toBe(403);
    expect(session$(new Request(`http://localhost:${TUNNEL_PORT}/api/session`, { headers: { host: `localhost:${TUNNEL_PORT}` } })).status).toBe(403);
  });

  test("a request built in this process (agent or app) is never a tunnel", () => {
    const r = new Request(`http://localhost:${TUNNEL_PORT}/api/session`, { headers: { host: `localhost:${TUNNEL_PORT}` } });
    markActor(r, "manager:abc");
    expect(isTunnelRequest(r)).toBe(false);
  });
});

describe("Origin check on writes through a tunnel", () => {
  const write = (host: string, origin: string, ip = "127.0.0.1", headers: Record<string, string> = {}) =>
    checkWrite(gated(host, ip, { origin, "x-cm-token": TOKEN, "content-type": "application/json", ...headers }, { method: "POST", body: "{}" }, "/api/x"), { ...session, port: PORT, isWriteRoute: true });

  test("Origin equal to the tunnelled Host passes", async () => {
    expect((await write(`localhost:${TUNNEL_PORT}`, `http://localhost:${TUNNEL_PORT}`)).ok).toBe(true);
  });

  test("Origin that differs from Host is refused", async () => {
    expect((await write(`localhost:${TUNNEL_PORT}`, "http://localhost:9999")).ok).toBe(false);
    expect((await write(`localhost:${TUNNEL_PORT}`, `http://127.0.0.1:${TUNNEL_PORT}`)).ok).toBe(false);
    expect((await write(`localhost:${TUNNEL_PORT}`, "https://evil.example")).ok).toBe(false);
  });

  test("the same Origin is refused when the peer is not loopback or a proxy header is present", async () => {
    expect((await write(`localhost:${TUNNEL_PORT}`, `http://localhost:${TUNNEL_PORT}`, "10.0.0.5")).ok).toBe(false);
    expect((await write(`localhost:${TUNNEL_PORT}`, `http://localhost:${TUNNEL_PORT}`, "127.0.0.1", { "x-forwarded-for": "1.2.3.4" })).ok).toBe(false);
  });

  test("a foreign Host never makes its own Origin same-origin", async () => {
    expect((await write("evil.example:5858", "http://evil.example:5858")).ok).toBe(false);
  });

  test("the token is still required", async () => {
    const r = gated(`localhost:${TUNNEL_PORT}`, "127.0.0.1", { origin: `http://localhost:${TUNNEL_PORT}`, "content-type": "application/json" }, { method: "POST", body: "{}" }, "/api/x");
    expect((await checkWrite(r, { ...session, port: PORT, isWriteRoute: true })).ok).toBe(false);
  });
});

describe("<name>.localhost through a tunnel", () => {
  const ACCEPTED = ["noc-1.localhost:5859", "NOC-1.LocalHost:5859", "a.b-c.localhost:5859", "x.localhost", "localhost:5859", `${"a".repeat(63)}.localhost:1`];
  const REFUSED = [
    "localhost.evil.com:5859", "evil.com.localhost.:5859", "evil.localhost.:5859", "a..localhost:5859", ".localhost:5859", "-a.localhost:5859", "a-.localhost:5859",
    "user@noc.localhost:5859", "[::1]:5859", "[noc.localhost]:5859", "nöc.localhost:5859", "noc_1.localhost:5859", `${"a".repeat(64)}.localhost:5859`,
    "noc.localhost:123456", "noc.localhost:", "noc.localhostx:5859", "127.0.0.2:5859", `${"a.".repeat(130)}localhost:5859`,
  ];

  test("accepts one or more DNS labels before .localhost, any case, any port", () => {
    for (const h of ACCEPTED) expect([h, isTunnelRequest(gated(h))]).toEqual([h, true]);
  });

  test("refuses look-alikes, trailing dots, empty or bad labels, userinfo, brackets and non-ASCII", () => {
    for (const h of REFUSED) expect([h, isTunnelRequest(new Request("http://x/", { headers: { host: h } }), "127.0.0.1")]).toEqual([h, false]);
  });

  test("same conditions as localhost: loopback peer, no proxy header, Origin equal to Host", async () => {
    const N = "noc-1.localhost:5859";
    expect(session$(gated(N)).status).toBe(200);
    expect(session$(gated(N, "192.168.1.30")).status).toBe(403);
    expect(session$(gated(N, "127.0.0.1", { "x-forwarded-for": "1.2.3.4" })).status).toBe(403);
    const write = (origin: string) => checkWrite(gated(N, "127.0.0.1", { origin, "x-cm-token": TOKEN, "content-type": "application/json" }, { method: "POST", body: "{}" }, "/api/x"), { ...session, port: PORT, isWriteRoute: true });
    expect((await write(`http://${N}`)).ok).toBe(true);
    expect((await write("http://other.localhost:5859")).ok).toBe(false);
    expect((await write(`http://localhost:5859`)).ok).toBe(false);
  });

  test("a *.localhost Host is never local, even on the dashboard's own port", () => {
    const r = gated(`noc-1.localhost:${PORT}`, "127.0.0.1", { origin: `http://noc-1.localhost:${PORT}` });
    expect(isTunnelRequest(r)).toBe(true);
    expect(isLocal(r, new URL(r.url), PORT)).toBe(false);
  });
});

describe("isLocal stays strict", () => {
  test("a tunnelled browser is not the owner's computer", () => {
    const r = gated(`localhost:${TUNNEL_PORT}`, "127.0.0.1", { origin: `http://localhost:${TUNNEL_PORT}` });
    expect(isTunnelRequest(r)).toBe(true);
    expect(isLocal(r, new URL(r.url), PORT)).toBe(false);
  });
});
