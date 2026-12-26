import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import type { Server } from "bun";
import { request } from "node:http";
import { hostname, networkInterfaces } from "node:os";
import pkg from "../package.json" with { type: "json" };
import { setPrivacy } from "../src/server/privacy.state.ts";
import { VIEW_SCHEMA } from "../src/server/view.boot.ts";
import { allowlists, checkPage, deviceAddresses, type Access } from "../src/server/access.guard.ts";
import { appShell } from "../src/server/app.shell.ts";
import { gatedFetch, serveDashboard } from "../src/server/dashboard.serve.ts";
import { handleRequest } from "../src/server/dashboard.api.ts";
import { pair, pairCode, resetPairLimits, revoke } from "../src/server/devices.store.ts";
import { deviceNameOf, hostPage, pairPage } from "../src/server/gate.pages.ts";
import { addHostLabel } from "../src/nodes/remotes.names.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
// test-only values
const PORT = 5757;
const LAN = "192.168.1.20";
const PHONE = "192.168.1.30";
const NAME = "box.tail.ts.net";
const HTML = { accept: "text/html,*/*" };
const APP = "THE-APP";
const appPage = () => Promise.resolve(`<!doctype html><html><head></head><body>${APP}</body></html>`); // test-only stand-in for the bundled page
const cfg = { allowedHosts: [NAME], allowedOrigins: [] };
const lan = allowlists(cfg, LAN, PORT);
const local = allowlists(cfg, "127.0.0.1", PORT);
const req = (host: string, headers: Record<string, string> = HTML, path = "/") => new Request(`http://${host}${path}`, { headers: { host, ...headers } });
const page = (r: Request, ip: string, access: Access, state: "none" | "paired" | "removed" = "none") => checkPage(r, ip, access, () => state === "paired", () => state !== "none");

beforeEach(() => resetPairLimits());

describe("the app's page is behind the gate", () => {
  test("a device without pairing goes to the pair page, a removed one is told so, a script gets 401", () => {
    const none = page(req(`${LAN}:${PORT}`), PHONE, lan)!;
    expect([none.status, none.headers.get("location"), none.headers.get("cache-control")]).toEqual([302, "/pair", "no-store"]);
    expect(page(req(`${LAN}:${PORT}`), PHONE, lan, "removed")!.headers.get("location")).toBe("/pair?removed=1");
    const script = page(req(`${LAN}:${PORT}`, {}), PHONE, lan)!;
    expect([script.status, script.headers.get("x-cm-gate")]).toEqual([401, "pair"]);
  });

  test("paired devices, loopback and the owner's tunnel get the app; a proxied visitor must pair", () => {
    addHostLabel("office");
    const wild = allowlists(cfg, "0.0.0.0", PORT);
    expect(page(req(`${LAN}:${PORT}`), PHONE, lan, "paired")).toBeUndefined();
    for (const access of [local, lan, wild]) expect(page(req(`127.0.0.1:${PORT}`), "127.0.0.1", access)).toBeUndefined();
    for (const access of [local, wild]) for (const host of ["office.localhost:5858", "localhost:5858"]) expect(page(req(host), "127.0.0.1", access)).toBeUndefined();
    for (const access of [local, lan]) {
      expect(page(req(NAME, { ...HTML, "x-forwarded-for": PHONE }), "127.0.0.1", access)!.status).toBe(302);
      expect(page(req(NAME), "127.0.0.1", access)!.status).toBe(302); // a proxy that sends no header
    }
  });

  test("an unknown name is one full page on any bind, never the app", async () => {
    for (const access of [local, lan]) {
      const res = page(req("evil.localhost:5858"), "127.0.0.1", access)!;
      expect([res.status, res.headers.get("content-type")]).toEqual([403, "text/html; charset=utf-8"]);
      expect(await res.text()).toContain("Allowed host names");
      const script = page(req("evil.example:5757", {}), PHONE, access)!;
      expect([script.status, script.headers.get("x-cm-gate"), await script.json()]).toEqual([403, "host", { error: "forbidden host" }]);
    }
  });
});

describe("the served app", () => {
  let server: Server<unknown>;
  let access: Access;
  const outside = Object.values(networkInterfaces()).flat().find((n) => n && n.family === "IPv4" && !n.internal)?.address;
  // node:http, so the test sends its own Host and Cookie and follows no redirect.
  const load = (path: string, headers: Record<string, string> = {}, host = "127.0.0.1") =>
    new Promise<{ status: number; location?: string; html: string }>((resolve, reject) => {
      request({ host, port: server.port, path, headers: { ...HTML, ...headers } }, (res) => {
        let html = "";
        res.setEncoding("utf8").on("data", (c: string) => (html += c)).on("end", () => resolve({ status: res.statusCode!, location: res.headers.location, html }));
      }).on("error", reject).end();
    });
  beforeAll(() => {
    const probe = Bun.serve({ port: 0, fetch: () => new Response() });
    const port = probe.port!;
    probe.stop(true);
    access = allowlists(cfg, "0.0.0.0", port);
    const session = { readOnly: false, token: "t".repeat(64), access };
    server = serveDashboard({
      hostname: "0.0.0.0", port, routes: appShell(appPage, access), websocket: { message: () => undefined },
      fetch: gatedFetch((r) => handleRequest(r, null as never, port, undefined, session) ?? new Response("Not Found", { status: 404 }), access),
    }) as Server<unknown>;
  });
  afterAll(() => server.stop(true));

  test("loopback gets the bundled page, twice", async () => {
    for (let i = 0; i < 2; i++) expect(await load("/")).toMatchObject({ status: 200, html: expect.stringContaining(APP) });
  });

  const bootOf = (html: string) => JSON.parse(/<script type="application\/json" id="cm-view-boot">(.*?)<\/script>/.exec(html)![1]!);

  test("the page is told who it is for, with no token, name or folder in it, and the privacy switch is followed", async () => {
    const { html } = await load("/");
    expect(bootOf(html)).toEqual({ v: pkg.version, schema: VIEW_SCHEMA, viewer: expect.stringMatching(/^[0-9a-f]{32}$/), paired: false, privacy: false });
    expect(html.indexOf("cm-view-boot")).toBeLessThan(html.indexOf("</head>"));
    for (const secret of ["t".repeat(64), process.env.HOME!, hostname()]) expect(html).not.toContain(secret);
    setPrivacy(true);
    try {
      expect(bootOf((await load("/")).html).privacy).toBe(true);
    } finally {
      setPrivacy(false);
    }
    expect(bootOf((await load("/")).html).privacy).toBe(false);
  });

  test("a browser through an ssh tunnel on another port keeps as another device does", async () => {
    for (const host of [`localhost:${server.port! + 1}`, "127.0.0.1:1"]) expect(bootOf((await load("/", { host })).html).paired).toBe(true);
    expect(bootOf((await load("/", { host: `localhost:${server.port}` })).html).paired).toBe(false);
  });

  test("each paired device gets its own key, the same on every load; a refused visitor gets no tag", async () => {
    const paired = async (name: string) => {
      const r = await pair((await pairCode()).code, name, PHONE);
      if (!r.ok) throw new Error(r.error);
      return r.token;
    };
    const tokens = [await paired("one"), await paired("two")];
    const views: { viewer: string; paired: boolean }[] = [];
    for (const token of tokens) {
      const first = await load("/", { cookie: `cm_device=${token}` });
      expect(first.html).not.toContain(token);
      views.push(bootOf(first.html));
      expect(bootOf((await load("/", { cookie: `cm_device=${token}` })).html)).toEqual(views.at(-1));
    }
    expect(views.map((v) => v.paired)).toEqual([true, true]);
    expect(new Set([...views.map((v) => v.viewer), bootOf((await load("/")).html).viewer]).size).toBe(3);
    const refused = await load("/", { "x-forwarded-for": PHONE });
    expect(refused.status).toBe(302);
    expect(refused.html).not.toContain("cm-view-boot");
  });

  test("the page is asked for again on every load, never kept", async () => {
    const res = await fetch(`http://127.0.0.1:${server.port}/`, { headers: HTML });
    expect(res.headers.get("cache-control")).toBe("no-cache");
  });

  test("no other website can show the page in a frame, and nothing else is restricted", async () => {
    const res = await fetch(`http://127.0.0.1:${server.port}/`, { headers: HTML });
    expect(res.headers.get("content-security-policy")).toBe("frame-ancestors 'self'");
  });

  // Skipped only on a machine without any network, where there is no other address to come from.
  test.skipIf(!outside)("over the network: pair page first, the app once paired, the removed page after Remove", async () => {
    for (const path of ["/", "/managers", "/index.html"]) {
      const first = await load(path, {}, outside);
      expect({ path, status: first.status, location: first.location }).toEqual({ path, status: 302, location: "/pair" });
      expect(first.html).not.toContain(APP);
    }
    const r = await pair((await pairCode()).code, "phone", PHONE);
    if (!r.ok) throw new Error(r.error);
    const cookie = { cookie: `cm_device=${r.token}` };
    expect((await load("/", cookie, outside)).html).toContain(APP);
    await revoke(r.device.id);
    expect(await load("/", cookie, outside)).toMatchObject({ status: 302, location: "/pair?removed=1" });
    const removed = await load("/pair?removed=1", cookie, outside);
    expect(removed.html).toContain("This device was removed");
    expect((await load("/api/session", cookie, outside)).status).toBe(401);
  });
});

describe("the pages", () => {
  /** Runs the pair page's own script against a stand-in browser whose session check answers `ok`; returns what it dropped and where it went. */
  async function runPairPage(removed: boolean, ok: boolean) {
    const script = /<script>(\(\(\)=>[\s\S]*?)<\/script>/.exec(await pairPage(removed).text())![1]!;
    const dropped: string[] = [];
    const went: string[] = [];
    const element = () => ({ value: "", textContent: "", focus: () => undefined });
    const box = (name: string) => ({ removeItem: (key: string) => dropped.push(`${name} ${key}`), setItem: (key: string) => dropped.push(`${name} ${key}`) });
    class Channel { constructor(public name: string) {} postMessage(m: string) { dropped.push(`tell ${this.name} ${m}`); } close() {} }
    new Function("document", "location", "history", "navigator", "indexedDB", "fetch", "setTimeout", "sessionStorage", "localStorage", "BroadcastChannel", script)(
      { getElementById: element, documentElement: { classList: { remove: () => undefined } } },
      { hash: "", pathname: "/pair", replace: (to: string) => went.push(to) }, {}, { userAgent: "" },
      { deleteDatabase: (name: string) => dropped.push(name) }, () => Promise.resolve({ ok }), () => undefined,
      box("tab"), box("local"), Channel,
    );
    await Bun.sleep(0);
    return { dropped, went };
  }

  test("an unpaired or removed device drops the stored view and the copy in every tab; a paired one passing through keeps it", async () => {
    for (const removed of [false, true]) expect(await runPairPage(removed, false)).toEqual({ dropped: ["cm-view", "tab cm-view", "local cm-view.cleared", "tell cm-view clear"], went: [] });
    expect(await runPairPage(false, true)).toEqual({ dropped: [], went: ["/"] });
  });

  test("the pair page explains the way without a terminal, keeps to this origin and names nothing of the computer", async () => {
    const html = await pairPage(false).text();
    for (const s of ["Settings › System › Other devices", "Add a device", "Type the code here", 'hash.startsWith("#/")', 'location.replace("/"+want)']) expect(html).toContain(s);
    for (const s of ["claude-manager devices pair", "location.search", "version", "127.0.0.1"]) expect(html).not.toContain(s);
  });

  test("a start name by browser", () => {
    const mac = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko)";
    const cases: [string, number, string][] = [
      ["Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) CriOS/130 Mobile Safari/604.1", 5, "iPhone"],
      [`${mac} Version/18.0 Safari/605.1.15`, 5, "iPad"], [`${mac} Version/18.0 Safari/605.1.15`, 0, "Mac (Safari)"], [`${mac} Chrome/130.0 Safari/537.36`, 0, "Mac (Chrome)"],
      ["Mozilla/5.0 (Windows NT 10.0; Win64) Chrome/130.0 Safari/537.36 Edg/130.0", 0, "Windows PC (Edge)"],
      ["Mozilla/5.0 (X11; Linux x86_64; rv:130.0) Gecko/20100101 Firefox/130.0", 0, "Linux PC (Firefox)"],
      ["Mozilla/5.0 (Linux; Android 15; Pixel 9) Chrome/130.0 Mobile Safari/537.36", 5, "Android phone"],
      ["Mozilla/5.0 (Linux; Android 15; SM-X910) Chrome/130.0 Safari/537.36", 5, "Android tablet"], ["", 0, "My device"],
    ];
    for (const [ua, touch, name] of cases) expect(deviceNameOf(ua, touch)).toBe(name);
  });

  test("the address page tells a name from a number, prints no markup from the Host and lists no address", async () => {
    expect(await hostPage("mac.tail1.ts.net:5757").text()).toContain("<b>mac.tail1.ts.net</b>");
    expect(await hostPage("100.99.1.2:5757").text()).toContain("Restart claude-manager");
    const odd = await hostPage("<img src=x>").text();
    expect(odd).not.toContain("<img");
    expect(odd).toContain("This name is not an address");
  });

  test("the addresses offered for a new device: Tailscale first, plain labels, names last, no loopback or link-local", () => {
    const access: Access = { ...lan, hosts: [`${LAN}:${PORT}`, `100.99.1.2:${PORT}`, `203.0.113.5:${PORT}`] };
    expect(deviceAddresses(access, ["127.0.0.1", "203.0.113.5", LAN, "169.254.3.4", "100.99.1.2", "10.0.0.7", "100.128.0.1"])).toEqual([
      { label: "Tailscale", url: "http://100.99.1.2:5757", ready: true },
      { label: "Home or office network", url: `http://${LAN}:5757`, ready: true },
      { label: "Home or office network", url: "http://10.0.0.7:5757", ready: false },
      { label: "203.0.113.5", url: "http://203.0.113.5:5757", ready: true },
      { label: "100.128.0.1", url: "http://100.128.0.1:5757", ready: false },
      { label: "Your own name (https)", url: `https://${NAME}`, ready: true },
    ]);
    expect(deviceAddresses(allowlists({ allowedHosts: [], allowedOrigins: [] }, "127.0.0.1", PORT))).toEqual([]);
  });
});
