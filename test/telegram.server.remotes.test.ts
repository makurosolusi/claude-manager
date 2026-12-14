import type { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../src/config/config.store.ts";
import { changeSetting } from "../src/control/config.change.ts";
import { openDb } from "../src/db/db.schema.ts";
import { HostCallError, type CallOptions } from "../src/host/host.client.ts";
import type { HostCall } from "../src/host/host.types.ts";
import { markActor } from "../src/server/access.guard.ts";
import { makeTelegramModule } from "../src/server/telegram.api.ts";
import { makeTelegramRemotesModule } from "../src/server/telegram.remotes.api.ts";
import { removeTempDir, useTempHome } from "./test.home.ts";

// Part C server routes: the remotes link routes and the screenshot settings, owner-only from this computer.

useTempHome();
const SESSION = "s".repeat(64); // test-only dashboard token
const PORT = 5757; // test-only: a request URL, no server listens
const DASH_KEY = "dash-key-for-tests"; // test-only
const LINK = "/api/telegram/remotes/link";
const UNLINK = "/api/telegram/remotes/unlink";

let db: Database;
let calls: { verb: string; args: unknown; opts?: CallOptions }[];
let reply: (req: HostCall) => unknown;
let shots: string;
const caller = async (req: HostCall, opts?: CallOptions) => (calls.push({ verb: req.verb, args: req.args, opts }), reply(req));
const remotes = () => makeTelegramRemotesModule(caller, async () => DASH_KEY);
const settingsMod = () => makeTelegramModule(caller, async () => DASH_KEY);

interface SendOpts { agent?: boolean; headers?: Record<string, string>; mod?: ReturnType<typeof remotes> }
async function send(method: string, path: string, body?: unknown, o: SendOpts = {}) {
  const req = new Request(`http://127.0.0.1:${PORT}${path}`, {
    method, headers: { origin: `http://127.0.0.1:${PORT}`, "x-cm-token": SESSION, "content-type": "application/json", ...o.headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  if (o.agent) markActor(req, "manager:abc");
  const res = await (o.mod ?? remotes()).write(req, db, path, { readOnly: false, token: SESSION }, PORT);
  return { status: res.status, body: (await res.json()) as any };
}

beforeEach(() => {
  db = openDb();
  calls = [];
  reply = () => ({ results: [{ node: "box", ok: true, reachable: true }] });
  shots = realpathSync(mkdtempSync(join(tmpdir(), "cm-shots-")));
});
afterEach(() => {
  db.close();
  removeTempDir(shots);
});

describe("POST /api/telegram/remotes/link|unlink", () => {
  test("the routes match their exact paths only", () => {
    const m = remotes();
    expect([m.matches(LINK), m.matches(UNLINK), m.matches("/api/telegram/remotes"), m.matches("/api/telegram")]).toEqual([true, true, false, false]);
    expect([m.isWrite("POST", LINK), m.isWrite("GET", LINK)]).toEqual([true, false]);
  });

  test("each reaches its host verb with the dashboard key and the named remotes; the answer passes through", async () => {
    const r = await send("POST", LINK, { nodes: ["box"] });
    expect(r).toEqual({ status: 200, body: { results: [{ node: "box", ok: true, reachable: true }] } });
    await send("POST", UNLINK, {});
    expect(calls.map((c) => [c.verb, c.args])).toEqual([["telegram.nodes.link", { nodes: ["box"], key: DASH_KEY }], ["telegram.nodes.unlink", { key: DASH_KEY }]]);
  });

  test("an agent gets 409 and the host is never asked", async () => {
    for (const p of [LINK, UNLINK]) expect((await send("POST", p, {}, { agent: true })).status).toBe(409);
    expect(calls).toEqual([]);
  });

  test("a LAN request or a foreign origin is refused; a bad nodes list is a 400", async () => {
    expect((await send("POST", LINK, {}, { headers: { "x-forwarded-for": "10.0.0.9" } })).body.code).toBe("local-only");
    expect((await send("POST", LINK, {}, { headers: { origin: "http://evil.example" } })).status).toBe(403);
    expect((await send("POST", LINK, { nodes: "box" })).status).toBe(400);
    expect((await send("POST", LINK, { nodes: [1] })).status).toBe(400);
    expect(calls).toEqual([]);
  });

  test("a host refusal keeps its status and message", async () => {
    reply = () => { throw new HostCallError("pair your Telegram account first", 409); };
    expect(await send("POST", LINK, {})).toEqual({ status: 409, body: { error: "pair your Telegram account first" } });
  });
});

describe("screenshot settings", () => {
  const put = (key: string, value: unknown, o: SendOpts = {}) => send("PUT", "/api/telegram/settings", { key, value }, { ...o, mod: settingsMod() });

  test("the owner sets the mode and the folders from Settings", async () => {
    expect((await put("screenshots", "send")).body.settings.screenshots).toBe("send");
    const r = await put("screenshotDirs", [shots]);
    expect(r.status).toBe(200);
    expect(r.body.settings.screenshotDirs).toEqual([shots]);
    expect((await loadConfig()).telegram).toMatchObject({ screenshots: "send", screenshotDirs: [shots] });
  });

  test("an unknown mode and an unsafe or missing folder are refused, and nothing is stored", async () => {
    expect((await put("screenshots", "always")).status).toBe(400);
    expect((await put("screenshotDirs", ["/"])).status).toBe(400);
    expect((await put("screenshotDirs", [process.env.HOME!])).status).toBe(400);
    expect((await put("screenshotDirs", [join(shots, "missing")])).status).toBe(400);
    expect((await loadConfig()).telegram?.screenshotDirs).toBeUndefined();
  });

  test("removing a folder works while another kept folder is gone from disk; only added folders are checked", async () => {
    const a = join(shots, "a"), b = join(shots, "b"), c = join(shots, "c");
    for (const d of [a, b, c]) mkdirSync(d);
    expect((await put("screenshotDirs", [a, b, c])).status).toBe(200);
    rmSync(a, { recursive: true });
    const r = await put("screenshotDirs", [a, b]); // c removed; a is stale but kept
    expect([r.status, r.body.settings?.screenshotDirs]).toEqual([200, [a, b]]);
    expect((await put("screenshotDirs", [a, b, join(shots, "new-missing")])).status).toBe(400);
  });

  test("an agent is refused on the route and through config set", async () => {
    expect((await put("screenshots", "send", { agent: true })).status).toBe(409);
    const agent = { agent: true, id: "manager:abc", by: "manager:abc" } as const;
    for (const [key, value] of [["telegram.screenshots", "send"], ["telegram.screenshotDirs", [shots]]] as const) {
      await expect(changeSetting(key, { value }, { db, caller: agent, dryRun: false })).rejects.toThrow("owner-only");
    }
    expect((await loadConfig()).telegram).toBeUndefined();
  });
});
