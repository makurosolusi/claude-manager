import type { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { loadConfig } from "../src/config/config.store.ts";
import { changeSetting } from "../src/control/config.change.ts";
import { type Caller, callerOf, withOwnerYes } from "../src/control/control.caller.ts";
import { openDb } from "../src/db/db.schema.ts";
import { policyAuditFilePath } from "../src/policy/policy.paths.ts";
import { checkAccess, markActor } from "../src/server/access.guard.ts";
import { handleRequest } from "../src/server/dashboard.api.ts";
import { makeTelegramModule } from "../src/server/telegram.api.ts";
import type { WriteSession } from "../src/server/write.guard.ts";
import { refusal } from "../src/web/lib/drive.guard.ts";
import { useTempHome } from "./test.home.ts";

// The switch that lets a chat close apps: only the owner, on the page on this computer (or his own terminal with a yes).

useTempHome();
const KEY = "telegram.closeApps";
const PORT = 5757;
const LOCAL = `127.0.0.1:${PORT}`;
const TUNNEL = "localhost:5858";
const TOKEN = "t".repeat(64); // test-only token
const RW: WriteSession = { readOnly: false, token: TOKEN, access: { bind: "127.0.0.1", port: PORT, hosts: [LOCAL], origins: [], proxyHosts: [] } };
const AGENT = callerOf({ CLAUDE_CODE_SESSION_ID: "s-1" });
let db: Database;
beforeEach(() => { db = openDb(); });
afterEach(() => db.close());

const isOn = async () => (await loadConfig()).telegram?.closeApps === true;
const audit = () => (existsSync(policyAuditFilePath()) ? readFileSync(policyAuditFilePath(), "utf8").trim().split("\n").map((l) => JSON.parse(l) as { role: string; rule: string; decision: string }) : []);
const set = (caller: Caller, value: boolean | null) => changeSetting(KEY, value === null ? null : { value }, { db, caller, dryRun: false });

interface Via { host?: string; agent?: boolean }
function request(method: string, path: string, body: unknown, o: Via, headers: Record<string, string> = {}): Request {
  const host = o.host ?? LOCAL;
  const req = new Request(`http://${host}${path}`, { method, headers: { origin: `http://${host}`, host, "x-cm-token": TOKEN, "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
  checkAccess(req, "127.0.0.1", RW.access!, () => false);
  if (o.agent) markActor(req, "manager:abc");
  return req;
}
const viaTelegram = async (value: boolean, o: Via = {}) => {
  const path = "/api/telegram/settings";
  const mod = makeTelegramModule(async () => ({}), async () => null);
  return mod.write(request("PUT", path, { key: "closeApps", value }, o), db, path, RW, PORT);
};
const viaConfig = async (value: boolean, o: Via = {}) => {
  const etag = ((await (await handleRequest(new Request(`http://${LOCAL}/api/config`), db, PORT, undefined, RW))!.json()) as { etag: string }).etag;
  return (await handleRequest(request("PUT", "/api/config", { key: KEY, value }, o, { "if-match": etag }), db, PORT, undefined, RW))!;
};

describe("turning telegram.closeApps on", () => {
  test("an agent's config set and reset are refused and audited, on and off", async () => {
    for (const value of [true, false, null]) await expect(set(AGENT, value)).rejects.toThrow("owner-only");
    expect(await isOn()).toBe(false);
    expect(audit().map((l) => [l.role, l.rule, l.decision])).toEqual(Array(3).fill(["manager", `manager-change:config.${KEY}`, "error"]));
  });

  test("a command line without agent marks needs the owner's yes, and the try is audited", async () => {
    const cli = callerOf({});
    await expect(withOwnerYes(cli, null, () => set(cli, true))).rejects.toThrow("needs your yes in a terminal: telegram.closeApps = on");
    expect(await isOn()).toBe(false);
    expect(audit()).toMatchObject([{ role: "cli", rule: `refused-change:config.${KEY}` }]);
    const owner = callerOf({});
    await withOwnerYes(owner, () => true, () => set(owner, true));
    expect(await isOn()).toBe(true);
    const off = callerOf({}); // turning it off asks nothing
    await set(off, false);
    expect(await isOn()).toBe(false);
  });

  test.each([["tunnel", { host: TUNNEL }, "dashboard (tunnel)"]] as const)("PUT /api/config through the %s is refused and audited", async (_name, via, role) => {
    const res = await viaConfig(true, via);
    expect(res.status).toBe(403);
    expect(await isOn()).toBe(false);
    expect(audit()).toMatchObject([{ role, rule: `refused-change:config.${KEY}` }]);
  });

  test("PUT /api/telegram/settings through the tunnel is refused both ways with a plain message, and audited", async () => {
    for (const value of [true, false]) {
      const res = await viaTelegram(value, { host: TUNNEL });
      expect(res.status).toBe(403);
      expect(((await res.json()) as { error: string }).error).toContain("on the computer that runs claude-manager");
    }
    expect(await isOn()).toBe(false);
    expect(audit().map((l) => l.rule)).toEqual(Array(2).fill(`refused-change:config.${KEY}`));
  });

  test("an agent's request on either API is refused and audited", async () => {
    expect((await viaTelegram(true, { agent: true })).status).toBe(409);
    expect((await viaConfig(true, { agent: true })).status).toBeGreaterThanOrEqual(403);
    expect(await isOn()).toBe(false);
    expect(audit().map((l) => l.rule)).toEqual(Array(2).fill(`manager-change:config.${KEY}`));
  });

  test("a manager driving the dashboard may not click the switch", () => {
    const chain = [{ tag: "INPUT", type: "checkbox", role: "switch" }, { tag: "DIV", id: "setting-telegram" }];
    expect(refusal({ route: "/settings/notifications", name: "Close idle apps from Telegram", chain })).toBe("an owner-only setting");
  });

  test("the owner's page on this computer switches it on and off, on either API, with nothing to audit", async () => {
    for (const write of [viaTelegram, viaConfig]) {
      for (const value of [true, false]) {
        expect((await write(value)).status).toBe(200);
        expect(await isOn()).toBe(value);
      }
    }
    expect(audit()).toEqual([]);
  });
});
