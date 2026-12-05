import type { Database } from "bun:sqlite";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import pkg from "../package.json" with { type: "json" };
import { configPath } from "../src/config/config.store.ts";
import { openDb } from "../src/db/db.schema.ts";
import { markActor } from "../src/server/access.guard.ts";
import type { ConfigPutResult, ConfigView } from "../src/server/config.api.ts";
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
  for (const key of ["archiveEmptySessions", "smart.budget.dailyUsd", "tiers.work", "claudePath"]) {
    const res = await put({ key, value: key === "archiveEmptySessions" ? false : "x" });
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

test("the update check compares versions, caches a good answer and never caches a failure", async () => {
  clearUpdateCache();
  const [major, minor, patch] = pkg.version.split(".").map(Number) as [number, number, number];
  let calls = 0;
  const newer = async () => (calls++, { tag: `v${major}.${minor}.${patch + 1}`, body: "", sizes: {} });
  const first = await updateView(false, newer, 0);
  expect(first).toMatchObject({ current: pkg.version, latest: `${major}.${minor}.${patch + 1}`, newer: true });
  expect(first.url).toContain(`/releases/tag/v${major}.${minor}.${patch + 1}`);
  await updateView(false, newer, 1000);
  expect(calls).toBe(1);
  await updateView(true, newer, 2000);
  expect(calls).toBe(2);
  clearUpdateCache();
  const failed = await updateView(false, async () => { throw new Error("HTTP 503"); }, 0);
  expect(failed).toMatchObject({ latest: null, newer: false, url: null, error: expect.stringContaining("HTTP 503") });
  expect((await updateView(false, async () => ({ tag: "v0.0.1", body: "", sizes: {} }), 0)).newer).toBe(false);
});

test("logDetail is owner-only for agents but the owner may set it from this computer", async () => {
  const ok = await put({ key: "logDetail", value: "basic" });
  expect(ok.status).toBe(200);
  expect(saved().logDetail).toBe("basic");
  const agent = await put({ key: "logDetail", value: "off" }, { actor: "manager:abc" });
  expect(agent.status).toBe(403);
  expect(saved().logDetail).toBe("basic");
});
