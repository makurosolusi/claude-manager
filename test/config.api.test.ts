import type { Database } from "bun:sqlite";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import pkg from "../package.json" with { type: "json" };
import { configPath } from "../src/config/config.store.ts";
import { openDb } from "../src/db/db.schema.ts";
import { checkAccess, markActor } from "../src/server/access.guard.ts";
import { holdsPath, type ConfigPutResult, type ConfigView } from "../src/server/config.api.ts";
import { handleRequest } from "../src/server/dashboard.api.ts";
import { setPrivacy } from "../src/server/privacy.state.ts";
import { clearUpdateCache, updateView } from "../src/server/update.api.ts";
import type { WriteSession } from "../src/server/write.guard.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const PORT = 5757;
const BASE = `http://127.0.0.1:${PORT}`;
const PHONE = "http://192.168.1.20:5757";
const TOKEN = "t".repeat(64); // test-only token
const RW: WriteSession = { readOnly: false, token: TOKEN, access: { bind: "0.0.0.0", port: PORT, hosts: [`127.0.0.1:${PORT}`], origins: [PHONE], proxyHosts: [] } };
const RO: WriteSession = { readOnly: true, token: null };
let db: Database;
beforeEach(() => { db = openDb(); });
afterEach(() => { db.close(); setPrivacy(false); });

const call = async (init?: RequestInit, session: WriteSession = RW) => (await handleRequest(new Request(`${BASE}/api/config`, init), db, PORT, undefined, session))!;
const get = async (session?: WriteSession, origin?: string) => (await (await call(origin ? { headers: { origin } } : undefined, session)).json()) as ConfigView;
const row = (v: ConfigView, key: string) => v.settings.find((s) => s.key === key)!;
const put = async (body: unknown, o: { match?: string; origin?: string; session?: WriteSession; actor?: string } = {}) => {
  const req = new Request(`${BASE}/api/config`, { method: "PUT", headers: { origin: o.origin ?? BASE, "x-cm-token": TOKEN, "content-type": "application/json", "if-match": o.match ?? (await get()).etag }, body: JSON.stringify(body) });
  if (o.actor) markActor(req, o.actor);
  return (await handleRequest(req, db, PORT, undefined, o.session ?? RW))!;
};
const saved = () => JSON.parse(readFileSync(configPath(), "utf8")) as Record<string, unknown>;
const seed = (config: unknown) => { mkdirSync(dirname(configPath()), { recursive: true }); writeFileSync(configPath(), JSON.stringify(config)); };

test("GET lists every setting with its limits and an etag, also read-only", async () => {
  const v = await get(RO);
  expect(v.local).toBe(true);
  expect(v.etag).toBe("none");
  expect(row(v, "hostMaxManagers")).toMatchObject({ type: "int", range: expect.any(Array), op: false, ownerOnly: false, hidden: false });
  expect(row(v, "smart.budget.dailyUsd").op).toBe(true);
  expect(row(v, "claudePath")).toMatchObject({ ownerOnly: true, nullable: true });
  expect(row(v, "terminalInput").values).toEqual(["loopback", "paired"]);
});

test("PUT sets a key, reports the change and the new etag, and a reset removes it", async () => {
  const before = await get();
  const res = await put({ key: "hostMaxManagers", value: 3 });
  expect(res.status).toBe(200);
  const out = (await res.json()) as ConfigPutResult;
  expect(out.change).toMatchObject({ key: "hostMaxManagers", to: 3, changed: true, applies: "host restart" });
  expect(out.etag).not.toBe(before.etag);
  expect(row(out, "hostMaxManagers").value).toBe(3);
  expect(saved().hostMaxManagers).toBe(3);
  const reset = (await (await put({ key: "hostMaxManagers", reset: true })).json()) as ConfigPutResult;
  expect(reset.change.changed).toBe(true);
  expect(saved()).not.toHaveProperty("hostMaxManagers");
});

test("PUT refuses with the right status: stale 412, no If-Match 428, bad body 400, bad value 400, unknown key 404, read-only 403", async () => {
  expect((await put({ key: "storePromptText", value: false }, { match: "stale" })).status).toBe(412);
  const none = await call({ method: "PUT", headers: { origin: BASE, "x-cm-token": TOKEN, "content-type": "application/json" }, body: JSON.stringify({ key: "storePromptText", value: false }) });
  expect(none.status).toBe(428);
  expect((await put({ value: 1 })).status).toBe(400);
  expect((await put({ key: "storePromptText" })).status).toBe(400);
  expect((await put({ key: "hostMaxManagers", value: 0 })).status).toBe(400);
  expect((await put({ key: "nope", value: 1 })).status).toBe(404);
  expect((await put({ key: "storePromptText", value: false }, { match: "none", session: RO })).status).toBe(403);
  expect(() => saved()).toThrow(); // nothing above wrote config.json
});

test("a key with its own section or an owner-only key is 409 and writes nothing", async () => {
  for (const key of ["smart.budget.dailyUsd", "tiers.work", "claudePath"]) {
    const res = await put({ key, value: "x" });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toContain("own section");
  }
  expect(() => saved()).toThrow();
});

test("a paired phone may read but not write, and an agent session may not write", async () => {
  const phone = await put({ key: "storePromptText", value: false }, { origin: PHONE });
  expect(phone.status).toBe(403);
  expect(((await phone.json()) as { code: string }).code).toBe("local-only");
  const agent = await put({ key: "storePromptText", value: false }, { actor: "manager:abc" });
  expect(agent.status).toBe(403);
  expect(() => saved()).toThrow();
});

test("a path-valued setting is hidden from a phone and masked in privacy mode", async () => {
  seed({ notifyCommand: ["/Users/someone/bin/notify", "--loud"] });
  expect(row(await get(), "notifyCommand").value).toEqual(["/Users/someone/bin/notify", "--loud"]);
  const remote = await get(RW, PHONE);
  expect(remote.local).toBe(false);
  expect(row(remote, "notifyCommand")).toMatchObject({ value: null, hidden: true });
  setPrivacy(true);
  expect(JSON.stringify(row(await get(), "notifyCommand").value)).not.toContain("someone");
});

test("the update check compares versions, caches a good answer for an hour and a failure for a minute, shares one request and limits fresh to once a minute", async () => {
  clearUpdateCache();
  const [major, minor, patch] = pkg.version.split(".").map(Number) as [number, number, number];
  let calls = 0;
  const newer = async () => (calls++, { tag: `v${major}.${minor}.${patch + 1}`, body: "", sizes: {} });
  const first = await updateView(false, newer, 0);
  expect(first).toMatchObject({ current: pkg.version, latest: `${major}.${minor}.${patch + 1}`, newer: true });
  expect(first.url).toContain(`/releases/tag/v${major}.${minor}.${patch + 1}`);
  await updateView(false, newer, 1000);
  expect(calls).toBe(1);
  await updateView(true, newer, 2000); // fresh within a minute of the last check: from the cache
  expect(calls).toBe(1);
  await updateView(true, newer, 61_000);
  expect(calls).toBe(2);
  clearUpdateCache();
  let fails = 0;
  const down = async (): Promise<never> => { fails++; throw new Error("HTTP 503"); };
  const failed = await updateView(false, down, 0);
  expect(failed).toMatchObject({ latest: null, newer: false, url: null, error: expect.stringContaining("HTTP 503") });
  await updateView(false, down, 30_000);
  await updateView(true, down, 30_000);
  expect(fails).toBe(1); // a failure is cached for a minute, fresh included
  await updateView(false, down, 61_000);
  expect(fails).toBe(2);
  clearUpdateCache();
  let slow = 0;
  const gate = async () => (slow++, await Bun.sleep(20), { tag: "v0.0.1", body: "", sizes: {} });
  const both = await Promise.all([updateView(false, gate, 0), updateView(true, gate, 0)]);
  expect(slow).toBe(1);
  expect(both[0]).toBe(both[1]);
});

test("logDetail is owner-only for agents but the owner may set it from this computer", async () => {
  const ok = await put({ key: "logDetail", value: "basic" });
  expect(ok.status).toBe(200);
  expect(saved().logDetail).toBe("basic");
  const agent = await put({ key: "logDetail", value: "off" }, { actor: "manager:abc" });
  expect(agent.status).toBe(403);
  expect(saved().logDetail).toBe("basic");
});

// A paired device on the LAN: the connection comes from a non-loopback address, whatever its Origin and Host headers say.
const PEER = "192.168.1.20";
const fromPeer = (req: Request): Request => { checkAccess(req, PEER, RW.access!, () => true); return req; };

test("a paired LAN device that forges a loopback Origin is refused: PUT /api/config and PUT /api/claude/binary", async () => {
  const etag = (await get()).etag;
  const forged = (path: string, body: unknown) => fromPeer(new Request(`${BASE}${path}`, { method: "PUT", headers: { origin: BASE, "x-cm-token": TOKEN, "content-type": "application/json", "if-match": etag }, body: JSON.stringify(body) }));
  const cfg = (await handleRequest(forged("/api/config", { key: "logDetail", value: "off" }), db, PORT, undefined, RW))!;
  expect([cfg.status, ((await cfg.json()) as { code?: string }).code]).toEqual([403, "local-only"]);
  expect(existsSync(configPath())).toBe(false); // nothing was written
  const bin = (await handleRequest(forged("/api/claude/binary", { path: "/bin/echo" }), db, PORT, undefined, RW))!;
  expect(bin.status).toBe(403);
});

test("a GET from a remote peer with a forged Host is not local: values that name a program or a path are hidden", async () => {
  seed({ notifyCommand: ["/usr/bin/notify", "x"], terminalInput: "paired", dashboardPort: 6000 });
  const req = fromPeer(new Request(`${BASE}/api/config`, { headers: { origin: BASE, host: `127.0.0.1:${PORT}` } }));
  const v = (await (await handleRequest(req, db, PORT, undefined, RW))!.json()) as ConfigView;
  expect(v.local).toBe(false);
  for (const key of ["notifyCommand", "claudePath"]) expect(row(v, key)).toMatchObject({ hidden: true, value: null, default: null, lock: "path" });
  for (const key of ["terminalInput", "logDetail", "managerApprovals"]) expect(row(v, key)).toMatchObject({ hidden: false, lock: "this-computer" });
  expect(row(v, "dashboardPort").value).toBe(6000);
});

test("holdsPath: a network URL is not a path; /abs, ~/, a/b, C:\\ and file:// are", () => {
  for (const url of ["https://cm-feedback.example.com", "https://proxy.example/a/b", "https://files.example.com/x", "https://example.com/file/x", "http://127.0.0.1:8080/x", "ssh://box/path", ["https://a.example"]]) expect([url, holdsPath(url)]).toEqual([url, false]);
  for (const path of ["/usr/bin/notify", "~/bin/x", "bin/notify", "C:\\Tools\\notify.exe", "C:/Tools", "C://Tools", "file:///Users/me/x", "FILE:///x", "git+file:///srv/repo.git", "vscode://file/Users/me/x", ["notify", "/tmp/x"]]) expect([path, holdsPath(path)]).toEqual([path, true]);
  for (const plain of ["paired", "", 3, null, ["a", "b"]]) expect(holdsPath(plain)).toBe(false);
});

test("a remote dashboard sees the URL rows read-only, while a real path row stays hidden", async () => {
  const url = "http://127.0.0.1:9"; // test-only
  seed({ feedbackUrl: url, allowedOrigins: ["https://proxy.example"], claudePath: "/opt/claude/bin/claude", notifyCommand: ["/usr/bin/notify"] });
  const remote = fromPeer(new Request(`${BASE}/api/config`, { headers: { origin: BASE, host: `127.0.0.1:${PORT}` } }));
  const v = (await (await handleRequest(remote, db, PORT, undefined, RW))!.json()) as ConfigView;
  expect(v.local).toBe(false); // the page draws every row read-only
  expect(row(v, "feedbackUrl")).toMatchObject({ hidden: false, value: url, default: expect.stringMatching(/^https:\/\//), ownerOnly: true });
  expect(row(v, "allowedOrigins")).toMatchObject({ hidden: false, value: ["https://proxy.example"] });
  for (const key of ["claudePath", "notifyCommand"]) expect(row(v, key)).toMatchObject({ hidden: true, value: null, default: null, lock: "path" });
  expect(row(v, "logDetail")).toMatchObject({ hidden: false, lock: "this-computer" });
  const phone = await put({ key: "feedbackUrl", value: "http://127.0.0.1:10" }, { origin: PHONE });
  expect(phone.status).toBe(403); // and the server refuses a write from there
  expect(saved().feedbackUrl).toBe(url);
});

test("on this computer the feedback server is editable, and Reset puts the default back", async () => {
  const local = await get();
  expect(local.local).toBe(true);
  expect(row(local, "feedbackUrl")).toMatchObject({ hidden: false, value: row(local, "feedbackUrl").default });
  const set = await put({ key: "feedbackUrl", value: "http://127.0.0.1:9" });
  expect(set.status).toBe(200);
  expect(saved().feedbackUrl).toBe("http://127.0.0.1:9");
  expect((await put({ key: "feedbackUrl", value: "ftp://example.invalid" })).status).toBe(400);
  const reset = (await (await put({ key: "feedbackUrl", reset: true })).json()) as ConfigPutResult;
  expect(reset.change).toMatchObject({ key: "feedbackUrl", changed: true });
  expect(saved()).not.toHaveProperty("feedbackUrl");
  expect(row(reset, "feedbackUrl").value).toBe(row(reset, "feedbackUrl").default);
});

test("on this computer notifyCommand and terminalInput show, unless privacy mode is on", async () => {
  seed({ notifyCommand: ["/usr/bin/notify"], terminalInput: "paired" });
  expect(row(await get(), "notifyCommand")).toMatchObject({ hidden: false, value: ["/usr/bin/notify"] });
  setPrivacy(true);
  expect(row(await get(), "notifyCommand")).toMatchObject({ hidden: true, value: null, lock: "privacy" });
  expect(row(await get(), "terminalInput")).toMatchObject({ hidden: false, value: "paired" }); // an enum holds no path
});

// The owner's ssh tunnel: loopback peer, Host localhost on the laptop's port, no proxy header.
const TUNNEL_PORT = 5858; // test-only
const tunnelHost = `localhost:${TUNNEL_PORT}`;
const viaTunnel = (req: Request): Request => { checkAccess(req, "127.0.0.1", RW.access!, () => false); return req; };
const tunnelGet = async () => (await (await handleRequest(viaTunnel(new Request(`http://${tunnelHost}/api/config`, { headers: { origin: `http://${tunnelHost}`, host: tunnelHost } })), db, PORT, undefined, RW))!.json()) as ConfigView;
const tunnelPut = async (body: unknown) => {
  const etag = (await get()).etag;
  const req = new Request(`http://${tunnelHost}/api/config`, { method: "PUT", headers: { origin: `http://${tunnelHost}`, host: tunnelHost, "x-cm-token": TOKEN, "content-type": "application/json", "if-match": etag }, body: JSON.stringify(body) });
  return (await handleRequest(viaTunnel(req), db, PORT, undefined, RW))!;
};

test("a plain toggle is changeable from this computer, with no lock, also in privacy mode", async () => {
  for (const privacy of [false, true]) {
    setPrivacy(privacy);
    expect(row(await get(), "managerApprovals")).toMatchObject({ hidden: false, ownerOnly: true });
    expect(row(await get(), "managerApprovals")).not.toHaveProperty("lock");
  }
  setPrivacy(false);
  expect((await put({ key: "managerApprovals", value: false })).status).toBe(200);
  expect(saved().managerApprovals).toBe(false);
});

test("through the ssh tunnel a plain key is changeable and audited as the tunnel; program, path and network keys are locked", async () => {
  const v = await tunnelGet();
  expect(v.local).toBe(false);
  expect(row(v, "managerApprovals")).not.toHaveProperty("lock");
  expect(row(v, "logDetail")).not.toHaveProperty("lock");
  for (const key of ["notifyCommand", "claudePath"]) expect(row(v, key)).toMatchObject({ hidden: true, lock: "path" });
  for (const key of ["dashboardHost", "dashboardPort", "allowedHosts", "allowedOrigins", "terminalInput", "feedbackUrl"]) expect(row(v, key)).toMatchObject({ lock: "this-computer" });
  const ok = await tunnelPut({ key: "managerApprovals", value: false });
  expect(ok.status).toBe(200);
  expect(saved().managerApprovals).toBe(false);
  expect(((await ok.json()) as ConfigPutResult).change).toMatchObject({ key: "managerApprovals", to: false, changed: true });
  expect((await tunnelPut({ key: "managerApprovals", value: true })).status).toBe(200);
  for (const [key, value] of [["terminalInput", "paired"], ["dashboardHost", "0.0.0.0"], ["notifyCommand", ["sh"]], ["allowedHosts", ["x.example"]]] as const) {
    const res = await tunnelPut({ key, value });
    expect([key, res.status, ((await res.json()) as { code?: string }).code]).toEqual([key, 403, "local-only"]);
  }
  expect(saved()).not.toHaveProperty("dashboardHost");
  expect(saved()).not.toHaveProperty("notifyCommand");
});

test("a key that can loosen protection is locked over the tunnel (403 local-only), but changeable on this computer", async () => {
  expect(row(await tunnelGet(), "marketAgentPublish")).toMatchObject({ lock: "this-computer" });
  expect(row(await tunnelGet(), "managerApprovals")).not.toHaveProperty("lock");
  expect(row(await get(), "marketAgentPublish")).not.toHaveProperty("lock");
  const res = await tunnelPut({ key: "marketAgentPublish", value: false });
  const body = (await res.json()) as { error: string; code: string };
  expect([res.status, body.code]).toEqual([403, "local-only"]);
  expect(body.error).toContain("loosen protection");
  expect(existsSync(configPath())).toBe(false);
  expect((await put({ key: "marketAgentPublish", value: false })).status).toBe(200);
});

test("a tunnelled request with a proxy header, and an agent, are still refused", async () => {
  const etag = (await get()).etag;
  const headers = { origin: `http://${tunnelHost}`, host: tunnelHost, "x-forwarded-for": "203.0.113.9", "x-cm-token": TOKEN, "content-type": "application/json", "if-match": etag };
  const proxied = new Request(`http://${tunnelHost}/api/config`, { method: "PUT", headers, body: JSON.stringify({ key: "managerApprovals", value: false }) });
  expect((await handleRequest(viaTunnel(proxied), db, PORT, undefined, RW))!.status).toBe(403);
  expect((await put({ key: "managerApprovals", value: false }, { actor: "manager:abc" })).status).toBe(403);
  expect(existsSync(configPath())).toBe(false);
});

test("notifyCommand is set from this computer (200) and refused for an agent (403)", async () => {
  expect((await put({ key: "notifyCommand", value: ["notify-send", "done"] })).status).toBe(200);
  expect(saved().notifyCommand).toEqual(["notify-send", "done"]);
  expect((await put({ key: "notifyCommand", value: ["sh", "-c", "x"] }, { actor: "manager:abc" })).status).toBe(403);
  expect(saved().notifyCommand).toEqual(["notify-send", "done"]);
});

test("a request relayed by a proxy on a loopback bind is not local, even with a loopback peer and a forged Origin", async () => {
  const etag = (await get()).etag;
  const req = new Request(`${BASE}/api/config`, { method: "PUT", headers: { origin: BASE, "x-forwarded-for": "203.0.113.9", "x-cm-token": TOKEN, "content-type": "application/json", "if-match": etag }, body: JSON.stringify({ key: "logDetail", value: "off" }) });
  checkAccess(req, "127.0.0.1", RW.access!, () => true); // the peer is loopback: the proxy's own connection
  expect((await handleRequest(req, db, PORT, undefined, RW))!.status).toBe(403);
  expect(existsSync(configPath())).toBe(false);
  const marked = new Request(`${BASE}/api/config`, { method: "PUT", headers: { origin: BASE, "x-cm-token": TOKEN, "content-type": "application/json", "if-match": etag }, body: JSON.stringify({ key: "logDetail", value: "basic" }) });
  markActor(marked, "owner-app", { agent: false, id: null, by: "owner-app" });
  expect((await handleRequest(marked, db, PORT, undefined, RW))!.status).toBe(200); // in-process calls still pass
});
