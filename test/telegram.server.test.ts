import type { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { loadConfig } from "../src/config/config.store.ts";
import { openDb } from "../src/db/db.schema.ts";
import { HOST_CALL_TIMEOUT_MS, HostCallError, HostDownError, type CallOptions } from "../src/host/host.client.ts";
import type { HostCall } from "../src/host/host.types.ts";
import { markActor } from "../src/server/access.guard.ts";
import { makeTelegramModule } from "../src/server/telegram.api.ts";
import { CHANGE_NOTICE_MS } from "../src/telegram/telegram.verbs.notice.ts";
import { cleanTokenPaste, tokenSeenInPrompts } from "../src/server/telegram.leak.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const SESSION = "s".repeat(64); // test-only dashboard token
const PORT = 5757;
const TOKEN = `123456789:${"AbC_d-".repeat(6).slice(0, 35)}`; // test-only, not a real bot token
const BOT = { id: 123456789, username: "my_test_bot", name: "My Test" };
const STATUS = { tokenState: "ok", bot: BOT, owner: null, pair: null, lastPollAt: null, conflict: false, afk: false, testAt: null, target: { pinned: null, resolved: null } };

let db: Database;
const DASH_KEY = "dash-key-for-tests"; // test-only
let calls: { verb: string; args: unknown; opts?: CallOptions }[];
let reply: (req: HostCall) => unknown;
let mod: ReturnType<typeof makeTelegramModule>;

interface SendOpts { readOnly?: boolean; agent?: boolean; headers?: Record<string, string> }
async function send(method: string, path: string, body?: unknown, o: SendOpts = {}) {
  const req = new Request(`http://127.0.0.1:${PORT}${path}`, {
    method, headers: { origin: `http://127.0.0.1:${PORT}`, "x-cm-token": SESSION, "content-type": "application/json", ...o.headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  if (o.agent) markActor(req, "manager:abc");
  const res = await mod.write(req, db, path, { readOnly: o.readOnly ?? false, token: o.readOnly ? null : SESSION }, PORT);
  const text = await res.text();
  return { status: res.status, body: JSON.parse(text) as any, text };
}
async function get(o: SendOpts = {}) {
  const req = new Request(`http://127.0.0.1:${PORT}/api/telegram`, { headers: { "x-cm-token": SESSION, ...o.headers } });
  if (o.agent) markActor(req, "manager:abc");
  const res = (await mod.read(db, new URL(req.url), req, { readOnly: false, token: SESSION }, PORT))!;
  return { status: res.status, body: (await res.json()) as any };
}

beforeEach(() => {
  db = openDb();
  calls = [];
  reply = (req) => (req.verb === "telegram.token.set" ? { bot: BOT } : req.verb === "telegram.test" ? { messageId: 7 } : STATUS);
  mod = makeTelegramModule(async (req, opts) => {
    calls.push({ verb: req.verb, args: req.args, opts });
    return reply(req);
  }, async () => DASH_KEY);
});
afterEach(() => db.close());

describe("PUT /api/telegram/token", () => {
  test("cleans the paste, checks it on the host with a long timeout, and never echoes the token", async () => {
    const r = await send("PUT", "/api/telegram/token", { token: `  "${TOKEN}"\n` });
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ bot: BOT, leaked: false });
    expect(r.text).not.toContain(TOKEN);
    expect(calls).toEqual([{ verb: "telegram.token.set", args: { token: TOKEN, key: DASH_KEY }, opts: { timeoutMs: 45_000 } }]);
  });

  test("a paste without a token shape is refused before the host is asked", async () => {
    const r = await send("PUT", "/api/telegram/token", { token: "hello:world" });
    expect(r.status).toBe(400);
    expect(r.body.code).toBe("token-format");
    expect(calls).toEqual([]);
  });

  test("flags a token found in a stored prompt as leaked", async () => {
    db.run("INSERT INTO prompts (uuid, session_id, ts, text) VALUES ('u1', 's1', '2026-12-14T00:00:00Z', ?)", [`here is my bot ${TOKEN} thanks`]);
    expect((await send("PUT", "/api/telegram/token", { token: TOKEN })).body.leaked).toBe(true);
  });

  test("Telegram's refusal passes through with its status, the token cut out of the message", async () => {
    reply = () => { throw new HostCallError(`getMe 401 Unauthorized for ${TOKEN}`, 400, "token-invalid"); };
    const r = await send("PUT", "/api/telegram/token", { token: TOKEN });
    expect(r.status).toBe(400);
    expect(r.body.code).toBe("token-invalid");
    expect(r.text).not.toContain(TOKEN);
    expect(r.body.error).toContain("[token]");
  });

  test("DELETE removes the token on the host", async () => {
    reply = () => ({ removed: true });
    expect((await send("DELETE", "/api/telegram/token")).body).toEqual({ removed: true });
    expect(calls.map((c) => c.verb)).toEqual(["telegram.token.remove"]);
  });
});

describe("pairing, test, AFK", () => {
  test("each route reaches its own host verb", async () => {
    for (const [path, verb] of [["/api/telegram/pair", "telegram.pair"], ["/api/telegram/pair/confirm", "telegram.pair.confirm"], ["/api/telegram/unpair", "telegram.unpair"], ["/api/telegram/test", "telegram.test"]] as const) {
      expect((await send("POST", path, path.endsWith("/confirm") ? { userId: 5 } : {})).status).toBe(200);
      expect(calls.at(-1)!.verb).toBe(verb);
      expect((calls.at(-1)!.args as { key?: string }).key).toBe(DASH_KEY);
    }
    expect((await send("POST", "/api/telegram/afk", { on: true })).status).toBe(200);
    expect(calls.at(-1)).toMatchObject({ verb: "telegram.afk", args: { on: true } });
    expect((await send("POST", "/api/telegram/afk", { on: "yes" })).status).toBe(400);
  });

  test("confirm names the candidate the owner saw; without it the host is not asked (H3)", async () => {
    expect((await send("POST", "/api/telegram/pair/confirm", {})).status).toBe(400);
    expect(calls).toEqual([]);
    await send("POST", "/api/telegram/pair/confirm", { userId: 5 });
    expect(calls).toEqual([{ verb: "telegram.pair.confirm", args: { userId: 5, key: DASH_KEY }, opts: { timeoutMs: 15_000 } }]);
  });

  test("pairing and token changes wait past the owner warning (CHANGE_NOTICE_MS), so a slow warning is no failure here", async () => {
    await send("POST", "/api/telegram/pair", {});
    await send("POST", "/api/telegram/pair/confirm", { userId: 5 });
    await send("POST", "/api/telegram/unpair", {});
    await send("DELETE", "/api/telegram/token");
    expect(calls.map((c) => [c.verb, c.opts?.timeoutMs])).toEqual([
      ["telegram.pair", 15_000], ["telegram.pair.confirm", 15_000], ["telegram.unpair", 45_000], ["telegram.token.remove", 45_000],
    ]); // unpair and token changes also unlink the remotes over ssh (NODE_LINK_TIMEOUT_MS more)
    expect(15_000).toBeGreaterThan(CHANGE_NOTICE_MS + HOST_CALL_TIMEOUT_MS);
  });

  test("a host error keeps its status (no candidate = 404); a stopped host answers 503 start-host", async () => {
    reply = () => { throw new HostCallError("no one sent the code yet", 404); };
    expect((await send("POST", "/api/telegram/pair/confirm", { userId: 5 })).status).toBe(404);
    reply = () => { throw new HostDownError("host is not running"); };
    const down = await send("POST", "/api/telegram/pair", {});
    expect(down.status).toBe(503);
    expect(down.body.action).toBe("start-host");
  });
});

describe("owner only, from this computer", () => {
  const WRITES: [string, string, unknown][] = [
    ["PUT", "/api/telegram/token", { token: TOKEN }], ["DELETE", "/api/telegram/token", undefined], ["POST", "/api/telegram/pair", {}],
    ["POST", "/api/telegram/pair/confirm", { userId: 5 }], ["POST", "/api/telegram/unpair", {}], ["POST", "/api/telegram/test", {}],
    ["POST", "/api/telegram/afk", { on: true }], ["PUT", "/api/telegram/settings", { key: "enabled", value: false }],
  ];
  test("an agent caller gets 409 on every write and on the read, and the host is never asked", async () => {
    for (const [m, p, b] of WRITES) expect((await send(m, p, b, { agent: true })).status).toBe(409);
    expect((await get({ agent: true })).status).toBe(409);
    expect(calls).toEqual([]);
  });

  test("a proxied or LAN request, a read-only dashboard and a foreign origin are refused", async () => {
    for (const [m, p, b] of WRITES) {
      expect((await send(m, p, b, { headers: { "x-forwarded-for": "10.0.0.9" } })).body.code).toBe("local-only");
      expect((await send(m, p, b, { readOnly: true })).status).toBe(403);
      expect((await send(m, p, b, { headers: { origin: "http://evil.example" } })).status).toBe(403);
    }
    expect((await get({ headers: { "x-forwarded-for": "10.0.0.9" } })).body.code).toBe("local-only");
    expect(calls).toEqual([]);
  });
});

describe("GET /api/telegram and settings", () => {
  test("status and settings for the wizard; settings still come while the host is down", async () => {
    const ok = await get();
    expect(ok.body.status).toEqual(STATUS);
    expect(ok.body.settings.kinds).toContain("approvals");
    reply = () => { throw new HostDownError("down"); };
    const down = await get();
    expect(down.body).toMatchObject({ status: null, hostDown: true, settings: { enabled: true } });
  });

  test("PUT settings writes the telegram.* key and refuses unknown keys and bad values", async () => {
    const r = await send("PUT", "/api/telegram/settings", { key: "kinds", value: ["approvals", "failed"] });
    expect(r.status).toBe(200);
    expect(r.body.settings.kinds).toEqual(["approvals", "failed"]);
    expect((await loadConfig()).telegram?.kinds).toEqual(["approvals", "failed"]);
    expect((await send("PUT", "/api/telegram/settings", { key: "quietHours", value: "22:00-07:00" })).body.settings.quietHours).toBe("22:00-07:00");
    expect((await send("PUT", "/api/telegram/settings", { key: "quietHours", value: "late" })).status).toBe(400);
    expect((await send("PUT", "/api/telegram/settings", { key: "apiUrl", value: "http://x" })).status).toBe(400);
  });
});

describe("paste helpers", () => {
  test("cleanTokenPaste trims quotes and finds the token inside BotFather's sentence", () => {
    expect(cleanTokenPaste(`'${TOKEN}'`)).toBe(TOKEN);
    expect(cleanTokenPaste(`Use this token to access the HTTP API:\n${TOKEN}\nKeep it secure`)).toBe(TOKEN);
    expect(cleanTokenPaste("123:short")).toBeNull();
  });

  test("the leak check matches the exact token only: _ and - are not wildcards", () => {
    db.run("INSERT INTO prompts (uuid, session_id, ts, text) VALUES ('u2', 's1', '2026-12-14T00:00:00Z', ?)", [TOKEN.replaceAll("_", "x")]);
    expect(tokenSeenInPrompts(db, TOKEN)).toBe(false);
  });
});
