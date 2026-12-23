import type { Database } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Server } from "bun";
import { rmSync } from "node:fs";
import { networkInterfaces } from "node:os";
import { addHostLabel, hostLabelsFile } from "../src/nodes/remotes.names.ts";
import { allowlists, bindAddresses, checkAccess, cookieSecure, isLoopbackRequest, requestInfo } from "../src/server/access.guard.ts";
import { handleRequest } from "../src/server/dashboard.api.ts";
import { gatedFetch, startupLines } from "../src/server/dashboard.serve.ts";
import { createManagersHub } from "../src/server/managers.ws.ts";
import { checkWrite, type WriteSession } from "../src/server/write.guard.ts";

// test-only values
const PORT = 5757;
const LAN = "192.168.1.20";
const PHONE_IP = "192.168.1.30";
const TOKEN = "a".repeat(64);
const CFG = { allowedHosts: ["box.tail.ts.net"], allowedOrigins: ["https://proxy.example"] };
const NO_DB = null as unknown as Database; // test-only: the routes used here never touch the db
const lan = allowlists(CFG, LAN, PORT);
const local = allowlists(CFG, "127.0.0.1", PORT);
const yes = () => true;
const no = () => false;

function req(path: string, host: string, headers: Record<string, string> = {}, method = "GET"): Request {
  return new Request(`http://${host}${path}`, { method, headers: { host, ...headers } });
}
const fakeServer = (ip: string) => ({ requestIP: () => ({ address: ip }) }) as unknown as Server<unknown>;

describe("allowlists", () => {
  test("loopback bind: no allowedHosts means loopback names only", () => {
    const bare = allowlists({ allowedHosts: [], allowedOrigins: [] }, "127.0.0.1", PORT);
    expect(bare.hosts).toEqual(["127.0.0.1:5757", "localhost:5757"]);
    expect(bare.proxyHosts).toEqual([]);
  });

  test("loopback bind with allowedHosts accepts the proxy name but not a LAN address", () => {
    expect(local.hosts).toEqual(["127.0.0.1:5757", "localhost:5757", "box.tail.ts.net", "box.tail.ts.net:5757"]);
    expect(local.origins).toContain("https://box.tail.ts.net");
    expect(local.proxyHosts).toEqual(["box.tail.ts.net", "box.tail.ts.net:5757"]);
  });

  test("LAN bind adds the bind address, allowedHosts (bare and :port) and allowedOrigins", () => {
    expect(lan.hosts).toEqual(expect.arrayContaining(["127.0.0.1:5757", "localhost:5757", `${LAN}:5757`, "box.tail.ts.net", "box.tail.ts.net:5757"]));
    expect(lan.origins).toEqual(expect.arrayContaining([`http://${LAN}:5757`, `https://${LAN}:5757`, "https://box.tail.ts.net", "https://proxy.example"]));
    expect(lan.proxyHosts).toEqual(["box.tail.ts.net", "box.tail.ts.net:5757"]);
  });

  test("allowedHosts with a port is kept as given; IPv6 bind is bracketed", () => {
    const a = allowlists({ allowedHosts: ["box:8443"], allowedOrigins: [] }, "fd00::5", PORT);
    expect(a.hosts).toContain("box:8443");
    expect(a.hosts).not.toContain("box:8443:5757");
    expect(a.hosts).toContain("[fd00::5]:5757");
  });

  test("0.0.0.0 covers every IPv4 interface address", () => {
    const v4 = Object.values(networkInterfaces()).flat().filter((n) => n?.family === "IPv4").map((n) => n!.address);
    expect(bindAddresses("0.0.0.0")).toEqual(v4);
    for (const a of v4) expect(allowlists(CFG, "0.0.0.0", PORT).hosts).toContain(`${a}:5757`);
  });
});

describe("checkWrite with allowlisted origins", () => {
  const body = (origin: string, access = lan) =>
    checkWrite(new Request(`http://${LAN}:${PORT}/api/x`, { method: "POST", headers: { origin, "x-cm-token": TOKEN, "content-type": "application/json" }, body: "{}" }), { readOnly: false, token: TOKEN, access, port: PORT, isWriteRoute: true });

  test("an allowlisted LAN or proxy origin passes", async () => {
    expect((await body(`http://${LAN}:${PORT}`)).ok).toBe(true);
    expect((await body("https://proxy.example")).ok).toBe(true);
  });

  test("evil origin is 403; a LAN origin is 403 without the LAN allowlist", async () => {
    const evil = await body("http://evil.example");
    expect(evil.ok || evil.res.status).toBe(403);
    const noAccess = await body(`http://${LAN}:${PORT}`, local);
    expect(noAccess.ok || noAccess.res.status).toBe(403);
    const proxied = await body("https://box.tail.ts.net", local);
    expect(proxied.ok).toBe(true);
  });
});

describe("checkAccess", () => {
  test("loopback bind changes nothing, even for foreign hosts (the inner guard keeps its 403)", () => {
    expect(checkAccess(req("/api/overview", "evil.example:5757"), PHONE_IP, local, no)).toBeUndefined();
  });

  test("unknown Host is 403 before the device check", async () => {
    const res = checkAccess(req("/api/overview", "evil.example:5757"), PHONE_IP, lan, no)!;
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "forbidden host" });
  });

  test("no device: API 401, HTML redirects to /pair", async () => {
    const api = checkAccess(req("/api/overview", `${LAN}:5757`), PHONE_IP, lan, no)!;
    expect(api.status).toBe(401);
    expect(await api.json()).toEqual({ error: "pair this device first" });
    const html = checkAccess(req("/managers", `${LAN}:5757`, { accept: "text/html,*/*" }), PHONE_IP, lan, no)!;
    expect(html.status).toBe(302);
    expect(html.headers.get("location")).toBe("/pair");
  });

  test("the pair page and pair POST pass without a device; a paired device passes everywhere", () => {
    expect(checkAccess(req("/pair", `${LAN}:5757`), PHONE_IP, lan, no)).toBeUndefined();
    expect(checkAccess(req("/api/devices/pair", `${LAN}:5757`, {}, "POST"), PHONE_IP, lan, no)).toBeUndefined();
    expect(checkAccess(req("/api/devices/pair-code", `${LAN}:5757`, {}, "POST"), PHONE_IP, lan, no)!.status).toBe(401);
    expect(checkAccess(req("/api/overview", `${LAN}:5757`), PHONE_IP, lan, yes)).toBeUndefined();
  });

  test("loopback requests pass on a LAN bind; a forwarded or LAN-Host one does not", () => {
    const r = req("/api/overview", "127.0.0.1:5757");
    expect(checkAccess(r, "127.0.0.1", lan, no)).toBeUndefined();
    expect(requestInfo(r)).toEqual({ ip: "127.0.0.1", loopback: true });
    for (const [h, v] of [["x-forwarded-for", PHONE_IP], ["forwarded", `for=${PHONE_IP}`], ["x-real-ip", PHONE_IP], ["x-forwarded-host", "box.example"], ["via", "1.1 caddy"]]) {
      expect([h, isLoopbackRequest(req("/", "127.0.0.1:5757", { [h!]: v! }), "127.0.0.1", PORT)]).toEqual([h, false]);
    }
    expect(isLoopbackRequest(req("/", "box.tail.ts.net"), "127.0.0.1", PORT)).toBe(false);
    expect(checkAccess(req("/api/overview", `${LAN}:5757`), "127.0.0.1", lan, no)!.status).toBe(401);
  });
});

describe("checkAccess behind a local proxy on a loopback bind", () => {
  const XFF = { "x-forwarded-for": PHONE_IP };
  const PROXY = "box.tail.ts.net";

  test("a proxied request with an allowed Host must pair: 401 on /api, redirect for HTML, pair page open", () => {
    const r = req("/api/overview", PROXY, XFF);
    expect(checkAccess(r, "127.0.0.1", local, no)!.status).toBe(401);
    expect(requestInfo(r).loopback).toBe(false);
    expect(checkAccess(req("/managers", PROXY, { ...XFF, accept: "text/html" }), "127.0.0.1", local, no)!.status).toBe(302);
    expect(checkAccess(req("/pair", PROXY, XFF), "127.0.0.1", local, no)).toBeUndefined();
    expect(checkAccess(req("/api/overview", PROXY, XFF), "127.0.0.1", local, yes)).toBeUndefined();
  });

  test("each proxy header counts, and an unknown Host is 403", () => {
    for (const [h, v] of [["forwarded", `for=${PHONE_IP}`], ["x-real-ip", PHONE_IP]]) {
      expect(checkAccess(req("/api/overview", PROXY, { [h!]: v! }), "127.0.0.1", local, no)!.status).toBe(401);
    }
    expect(checkAccess(req("/api/overview", "evil.example", XFF), "127.0.0.1", local, no)!.status).toBe(403);
  });

  test("an allowedHosts Host without any proxy header must still pair (nginx with only proxy_set_header Host)", () => {
    for (const [path, method] of [["/api/session", "GET"], ["/ws", "GET"], ["/api/devices/pair-code", "POST"]] as const) {
      const r = req(path, PROXY, {}, method);
      expect([path, checkAccess(r, "127.0.0.1", local, no)!.status]).toEqual([path, 401]);
      expect(requestInfo(r).loopback).toBe(false);
      expect([path, checkAccess(req(path, PROXY, XFF, method), "127.0.0.1", local, no)!.status]).toEqual([path, 401]);
    }
  });

  test("a plain 127.0.0.1 or localhost Host without proxy headers is still loopback: no pairing", () => {
    for (const host of ["127.0.0.1:5757", "localhost:5757"]) {
      const r = req("/api/session", host);
      expect(checkAccess(r, "127.0.0.1", local, no)).toBeUndefined();
      expect(requestInfo(r).loopback).toBe(true);
    }
  });
});

describe("checkAccess through an ssh tunnel on a wildcard bind", () => {
  const wild = allowlists(CFG, "0.0.0.0", PORT);
  const TUNNEL = "office.localhost:5858"; // test-only: the laptop's end of the tunnel
  beforeAll(() => { addHostLabel("office"); });
  afterAll(() => rmSync(hostLabelsFile(), { force: true }));

  test("a loopback peer with a registered <label>.localhost Host passes as local", () => {
    const r = req("/api/workspace/roots", TUNNEL);
    expect(checkAccess(r, "127.0.0.1", wild, no)).toBeUndefined();
    expect(requestInfo(r).loopback).toBe(true);
  });

  test("an unregistered label is 403 (DNS rebinding)", () => {
    expect(checkAccess(req("/api/overview", "evil.localhost:5858"), "127.0.0.1", wild, no)!.status).toBe(403);
  });

  test("a LAN peer with a tunnel-looking Host is 403", () => {
    expect(checkAccess(req("/api/overview", TUNNEL), PHONE_IP, wild, no)!.status).toBe(403);
  });

  test("a proxy header keeps the request off the tunnel path", () => {
    expect(checkAccess(req("/api/overview", TUNNEL, { "x-forwarded-for": PHONE_IP }), "127.0.0.1", wild, no)!.status).toBe(403);
  });

  test("a LAN peer on the bound address still has to pair", () => {
    expect(checkAccess(req("/api/overview", `${LAN}:5757`), PHONE_IP, allowlists(CFG, LAN, PORT), no)!.status).toBe(401);
    expect(checkAccess(req("/api/overview", "203.0.113.5:5757"), PHONE_IP, wild, no)!.status).toBe(403); // test-only: an address this machine lacks stays a foreign Host
  });

  test("a loopback bind is unchanged", () => {
    expect(checkAccess(req("/api/overview", TUNNEL), "127.0.0.1", local, no)).toBeUndefined();
    expect(checkAccess(req("/api/overview", "evil.example:5757"), PHONE_IP, local, no)).toBeUndefined();
  });
});

describe("a wildcard bind after the computer's address changed", () => {
  const OLD = "192.168.1.20";
  const NEW = "10.1.2.3";
  let own = [OLD];
  const access = allowlists(CFG, "0.0.0.0", PORT, () => own);
  const hub = createManagersHub({ readOnly: false, token: TOKEN, access }, PORT);
  afterAll(() => hub.stop());
  /** "upgraded", or why the socket was refused. */
  const upgrade = async (host: string) => {
    const res = hub.upgrade(req("/api/managers/ws", host, { origin: `http://${host}` }), { upgrade: () => true } as unknown as Server<unknown>);
    return res ? ((await res.json()) as { error: string }).error : "upgraded";
  };

  test("the new address is accepted and the old one refused, on the page, the API and the socket", async () => {
    expect(checkAccess(req("/api/overview", `${NEW}:5757`), PHONE_IP, access, yes)!.status).toBe(403);
    own = [NEW];
    expect(checkAccess(req("/api/overview", `${NEW}:5757`), PHONE_IP, access, yes)).toBeUndefined();
    expect(checkAccess(req("/api/overview", `${OLD}:5757`), PHONE_IP, access, yes)!.status).toBe(403);
    expect(access.origins).toContain(`http://${NEW}:5757`);
    expect(access.origins).not.toContain(`http://${OLD}:5757`);
    expect(await upgrade(`${OLD}:5757`)).toBe("forbidden host");
    expect(await upgrade(`${NEW}:5757`)).toBe("upgraded");
  });

  test("a foreign Host name is still refused, and nobody is let in unpaired", () => {
    expect(checkAccess(req("/api/overview", "evil.example:5757"), PHONE_IP, access, yes)!.status).toBe(403);
    expect(checkAccess(req("/api/overview", `${NEW}:5757`), PHONE_IP, access, no)!.status).toBe(401);
  });
});

describe("cookieSecure", () => {
  test("only an https Origin on a configured allowedHosts Host", () => {
    expect(cookieSecure(req("/", "box.tail.ts.net", { origin: "https://box.tail.ts.net" }), lan)).toBe(true);
    expect(cookieSecure(req("/", "box.tail.ts.net", { origin: "http://box.tail.ts.net" }), lan)).toBe(false);
    expect(cookieSecure(req("/", `${LAN}:5757`, { origin: `https://${LAN}:5757` }), lan)).toBe(false);
    expect(cookieSecure(req("/", `${LAN}:5757`, { origin: `http://${LAN}:5757`, "x-forwarded-proto": "https" }), lan)).toBe(false);
  });
});

describe("Host guard in handleRequest", () => {
  const session = (access = lan): WriteSession => ({ readOnly: false, token: TOKEN, access });
  test("a LAN Host passes with the LAN allowlist and stays 403 without one", async () => {
    expect((await handleRequest(req("/api/session", `${LAN}:5757`), NO_DB, PORT, undefined, session()))!.status).toBe(200);
    expect((await handleRequest(req("/api/session", `${LAN}:5757`), NO_DB, PORT, undefined, { readOnly: false, token: TOKEN }))!.status).toBe(403);
    expect((await handleRequest(req("/api/session", "evil.example:5757"), NO_DB, PORT, undefined, session()))!.status).toBe(403);
  });

  test("gatedFetch: a phone without a cookie never reaches the token endpoint", async () => {
    const inner = (r: Request) => handleRequest(r, NO_DB, PORT, undefined, session()) ?? new Response("Not Found", { status: 404 });
    const res = await gatedFetch(inner, lan)(req("/api/session", `${LAN}:5757`), fakeServer(PHONE_IP));
    expect(res.status).toBe(401);
    expect((await gatedFetch(inner, lan)(req("/api/session", "127.0.0.1:5757"), fakeServer("127.0.0.1"))).status).toBe(200);
  });
});

describe("startupLines", () => {
  test("loopback prints the one URL as before", () => {
    expect(startupLines("127.0.0.1", PORT, {})).toEqual(["dashboard: http://127.0.0.1:5757"]);
  });
  test("in an ssh session the tunnel hint follows, with the server ip from SSH_CONNECTION", () => {
    const lines = startupLines("127.0.0.1", PORT, { SSH_CONNECTION: "198.51.100.7 50000 203.0.113.9 22", USER: "deploy" }, "linux");
    expect(lines[0]).toBe("dashboard: http://127.0.0.1:5757");
    expect(lines.join("\n")).toContain("ssh -N -L 5757:127.0.0.1:5757 deploy@203.0.113.9");
    // a desktop (DISPLAY set) in an ssh session gets no "no desktop" hint
    expect(startupLines("127.0.0.1", PORT, { SSH_CONNECTION: "198.51.100.7 50000 203.0.113.9 22", DISPLAY: ":0" }, "linux")).toEqual(["dashboard: http://127.0.0.1:5757"]);
  });
  test("a LAN bind prints its URL and the pair hint", () => {
    expect(startupLines(LAN, PORT, {})).toEqual([`dashboard: http://${LAN}:5757 (LAN; phones must pair)`, "pair a device: claude-manager devices pair"]);
  });
});
