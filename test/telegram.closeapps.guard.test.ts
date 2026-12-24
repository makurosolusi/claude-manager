import type { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { CliError } from "../src/cli.error.ts";
import { configPath, loadConfig } from "../src/config/config.store.ts";
import { changeSetting } from "../src/control/config.change.ts";
import { callerOf } from "../src/control/control.caller.ts";
import { openDb } from "../src/db/db.schema.ts";
import { HostCallError } from "../src/host/host.client.ts";
import type { HostCall } from "../src/host/host.types.ts";
import { policyAuditFilePath } from "../src/policy/policy.paths.ts";
import { checkAccess, markActor } from "../src/server/access.guard.ts";
import { makeTelegramModule } from "../src/server/telegram.api.ts";
import type { WriteSession } from "../src/server/write.guard.ts";
import { closeAppsAllowed } from "../src/telegram/telegram.apps.ts";
import { openTelegramDb } from "../src/telegram/telegram.db.ts";
import { telegramSettings } from "../src/telegram/telegram.config.ts";
import { telegramVerbs, type VerbContext } from "../src/telegram/telegram.host.verbs.ts";
import { createPairing } from "../src/telegram/telegram.pairing.ts";
import { createStore } from "../src/telegram/telegram.store.ts";
import type { TgMessage } from "../src/telegram/telegram.types.ts";
import { refusal } from "../src/web/lib/drive.guard.ts";
import { useTempHome } from "./test.home.ts";

// The switch that lets a chat close apps: kept in the Telegram state, written only by the page on this computer.

const home = useTempHome();
const PORT = 5757;
const LOCAL = `127.0.0.1:${PORT}`;
const TUNNEL = "localhost:5858";
const TOKEN = "t".repeat(64); // test-only token
const DASH_KEY = "k".repeat(64); // test-only key
const RW: WriteSession = { readOnly: false, token: TOKEN, access: { bind: "127.0.0.1", port: PORT, hosts: [LOCAL], origins: [], proxyHosts: [] } };
let db: Database;
let tg: Database;
beforeEach(() => { db = openDb(); tg = openTelegramDb(join(home.home, `tg-${crypto.randomUUID()}.db`)); });
afterEach(() => { db.close(); tg.close(); });

const audit = () => (existsSync(policyAuditFilePath()) ? readFileSync(policyAuditFilePath(), "utf8").trim().split("\n").map((l) => JSON.parse(l) as { role: string; rule: string; decision: string }) : []);
const auditSince = (from: number) => audit().slice(from).map((l) => [l.role, l.rule, l.decision]);

/** The real host verbs over a real Telegram store and pairing. */
function host() {
  const store = createStore({ db: tg, now: Date.now });
  const pairing = createPairing({ db: tg, store, now: Date.now, tell: () => undefined, forgetQueued: () => undefined, notify: { os: () => undefined, chat: async () => undefined } } as unknown as Parameters<typeof createPairing>[0]);
  const svc = { store, pairing, token: { state: () => "ok" }, poller: { lastPollAt: () => null, conflict: () => false } } as unknown as VerbContext["svc"];
  const verbs = telegramVerbs({ svc, dashKey: DASH_KEY, settings: () => telegramSettings({} as Parameters<typeof telegramSettings>[0]), target: () => null, afk: () => false, api: () => null, useToken: async () => undefined, push: () => true, now: Date.now, log: () => undefined });
  const call = async (req: HostCall) => {
    try {
      return await (verbs[req.verb] as (a: unknown) => unknown)(req.args);
    } catch (err) {
      if (err instanceof CliError) throw new HostCallError(err.message, 403, err.code);
      throw err;
    }
  };
  const pair = (userId: number) => {
    const { code } = pairing.open("bot");
    pairing.claim({ message_id: 1, date: 0, chat: { id: userId, type: "private" }, from: { id: userId, is_bot: false, first_name: "O" }, text: `/start ${code}` } as TgMessage);
    pairing.confirm();
  };
  return { store, pairing, call, pair, verbs };
}

interface Via { host?: string; agent?: boolean; origin?: string }
function request(body: unknown, o: Via): Request {
  const at = o.host ?? LOCAL;
  const req = new Request(`http://${at}/api/telegram/close-apps`, { method: "PUT", headers: { origin: o.origin ?? `http://${at}`, host: at, "x-cm-token": TOKEN, "content-type": "application/json" }, body: JSON.stringify(body) });
  checkAccess(req, "127.0.0.1", RW.access!, () => false);
  if (o.agent) markActor(req, "manager:abc");
  return req;
}
const write = (h: ReturnType<typeof host>, on: boolean, o: Via = {}) =>
  makeTelegramModule(h.call, async () => DASH_KEY).write(request({ on }, o), db, "/api/telegram/close-apps", RW, PORT);
const stored = (h: ReturnType<typeof host>) => h.store.get("closeApps");
const shown = async (h: ReturnType<typeof host>) => ((await h.call({ verb: "telegram.status", args: {} } as HostCall)) as { closeApps: boolean }).closeApps;

describe("the close-apps switch", () => {
  test("an edit of config.json changes nothing, and no setting of that name exists", async () => {
    const h = host();
    mkdirSync(dirname(configPath()), { recursive: true });
    writeFileSync(configPath(), JSON.stringify({ telegram: { closeApps: false } }));
    expect(telegramSettings(await loadConfig())).not.toHaveProperty("closeApps");
    expect(await shown(h)).toBe(true);
    await expect(changeSetting("telegram.closeApps", { value: false }, { db, caller: callerOf({}), dryRun: false })).rejects.toThrow("telegram.closeApps");
  });

  test.each([
    [null, true],
    ["on", true],
    ["off", false],
    ["", false],
    ["1", false],
    ["ON", false],
  ] as const)("the stored value %p means on: %p", async (value, on) => {
    const h = host();
    h.store.set("closeApps", value);
    expect(closeAppsAllowed(value)).toBe(on);
    expect(await shown(h)).toBe(on);
  });

  test("the host verb without the dashboard key is 403 and changes nothing", () => {
    const h = host();
    for (const args of [{ on: false }, { on: false, key: "x".repeat(64) }]) {
      let caught: unknown;
      try {
        (h.verbs["telegram.closeApps.set"] as (a: unknown) => unknown)(args);
      } catch (err) {
        caught = err;
      }
      expect(caught).toMatchObject({ exitCode: expect.any(Number) });
      expect((caught as Error).message).toContain("dashboard");
    }
    expect(stored(h)).toBeNull();
  });

  test("the page on this computer turns it off and on, and both are audited", async () => {
    const h = host();
    const from = audit().length;
    for (const on of [false, true]) {
      const res = await write(h, on);
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ closeApps: on });
      expect(stored(h)).toBe(on ? "on" : "off");
    }
    expect(auditSince(from)).toEqual([["dashboard", "changed:telegram.closeApps=off", "allow"], ["dashboard", "changed:telegram.closeApps=on", "allow"]]);
  });

  test.each([
    ["an agent", { agent: true }, 409],
    ["the tunnel", { host: TUNNEL }, 403],
    ["a phone", { host: "192.168.1.20:5757" }, 403],
  ] as const)("%s is refused both ways, and audited", async (_name, via, status) => {
    const h = host();
    const from = audit().length;
    const access = RW.access!;
    access.hosts.push("192.168.1.20:5757");
    try {
      for (const on of [true, false]) expect((await write(h, on, via)).status).toBe(status);
    } finally {
      access.hosts.pop();
    }
    expect(stored(h)).toBeNull();
    expect(audit().slice(from).map((l) => [l.rule, l.decision])).toEqual(Array(2).fill(["refused-change:telegram.closeApps", "error"]));
  });

  test("an off the owner chose stays off through unpairing and pairing, also with another account", async () => {
    const h = host();
    h.pair(1);
    await write(h, false);
    h.pairing.unpair();
    expect(await shown(h)).toBe(false);
    h.pair(1);
    expect(await shown(h)).toBe(false);
    h.pair(2);
    expect(await shown(h)).toBe(false);
    h.pairing.reset();
    h.pair(3);
    expect(await shown(h)).toBe(false);
  });

  test("a manager driving the dashboard may not click the switch", () => {
    const chain = [{ tag: "INPUT", type: "checkbox", role: "switch" }, { tag: "DIV", id: "setting-telegram" }];
    expect(refusal({ route: "/settings/notifications", name: "Close idle apps from Telegram", chain })).toBe("an owner-only setting");
  });
});
