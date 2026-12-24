import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync, statSync } from "node:fs";
import { CliError } from "../src/cli.error.ts";
import { dashboardKeyPath, keyMatches, writeDashboardKey } from "../src/telegram/telegram.dashkey.ts";
import { useTempHome } from "./test.home.ts";
import { HOST_CALL_TIMEOUT_MS } from "../src/host/host.client.ts";
import { CHANGE_NOTICE_MS } from "../src/telegram/telegram.verbs.notice.ts";
import type { HandlerContext, HostHandlers } from "../src/host/host.socket.ts";
import type { ManagerRecord } from "../src/host/host.types.ts";
import { TELEGRAM_DEFAULTS } from "../src/telegram/telegram.config.ts";
import type { PairedOwner, TgStateKey } from "../src/telegram/telegram.contracts.ts";
import { startTelegram, type ServiceWiring, type TelegramHost, type TelegramHostDeps, type TelegramServices } from "../src/telegram/telegram.host.ts";
import type { AppRow, AppsView } from "../src/server/machine.types.ts";
import type { OutItem, TelegramSettings, TgApi } from "../src/telegram/telegram.types.ts";

const CTX = {} as HandlerContext;
const FAKE_TOKEN = `123456789:${"A".repeat(35)}`; // test-only, not a real token
const KEY = "dashboard-key-for-tests"; // test-only
const OFFER = { code: "c", link: "https://t.me/my_bot?start=c", expiresAt: 5 };
const CANDIDATE = { userId: 7, chatId: 7, name: "Eve", username: null, at: 1 };
const owner: PairedOwner = { userId: 42, chatId: 42, name: "Owner", username: null, pairedAt: 1 };

/** In-memory services; `token` = what the store holds. */
function fakes(o: { token?: string | null; paired?: boolean; offer?: boolean } = {}) {
  const state = new Map<TgStateKey, string>();
  const pushed: OutItem[] = [];
  const bound: { nonces: string[]; messageId: number }[] = [];
  const loops = { poller: 0, outbox: 0, stopped: 0 };
  let wiring: ServiceWiring | undefined;
  let paired = o.paired ?? true;
  let confirmed = false;
  const order: string[] = [];
  let token = o.token === undefined ? FAKE_TOKEN : o.token;
  const services = (w: ServiceWiring): TelegramServices => {
    wiring = w;
    return {
      store: { get: (k) => state.get(k) ?? null, set: (k, v) => void (v === null ? state.delete(k) : state.set(k, v)), offset: () => 0, setOffset: () => undefined,
        enqueue: () => 1, due: () => [], retry: () => undefined, finish: () => undefined, sent: () => null, size: () => 0, prune: () => undefined, close: () => undefined },
      pairing: { open: (bot) => ({ code: "c", link: `https://t.me/${bot}?start=c`, expiresAt: 5 }), offer: () => (o.offer ? OFFER : null), claim: () => null,
        candidate: () => (o.offer ? CANDIDATE : null), confirm: () => ((confirmed = true), owner), owner: () => (paired ? owner : null), unpair: () => (order.push("unpair"), (paired = false), owner), isOwner: (f) => paired && f?.id === owner.userId },
      callbacks: { issue: (a, t) => `${a}:${t}`, bind: (nonces, _c, messageId) => void bound.push({ nonces, messageId }), redeem: () => null, peek: () => null },
      token: { state: () => (token ? "ok" : "missing"), read: async () => token, set: async () => ((token = FAKE_TOKEN), { id: 1, username: "my_bot", name: "Bot" }),
        remove: async () => (order.push("remove"), (token = null), true), markDead: () => state.set("tokenState", "dead") },
      outbox: { push: (i) => (pushed.push(i), true), start: () => void loops.outbox++, stop: async () => void loops.stopped++, size: () => pushed.length },
      poller: { start: () => void loops.poller++, stop: async () => void loops.stopped++, lastPollAt: () => null, conflict: () => false },
    };
  };
  return { services, state, pushed, bound, loops, wiring: () => wiring!, confirmed: () => confirmed, order };
}

const rec = (p: Partial<ManagerRecord>): ManagerRecord => ({ id: "x", cwd: "/p/app", mode: "chat", createdAt: "2026-12-01T00:00:00.000Z", lastEventAt: null, status: "waiting", ...p } as ManagerRecord);

useTempHome();
let host: TelegramHost | undefined;
afterEach(() => host?.dispose());

function start(o: { token?: string | null; paired?: boolean; offer?: boolean; hang?: boolean; slowMs?: number; realNotice?: boolean; managers?: ManagerRecord[]; settings?: Partial<TelegramSettings>; watching?: boolean; handlers?: HostHandlers; apps?: TelegramHostDeps["apps"] } = {}) {
  const f = fakes(o);
  const apiCalls: { method: string; params: unknown }[] = [];
  const api: TgApi = {
    call: async <T,>(method: string, params: unknown) => {
      apiCalls.push({ method, params });
      f.order.push(`api:${method}`);
      if (o.hang) await new Promise(() => undefined);
      if (o.slowMs) await Bun.sleep(o.slowMs);
      return { message_id: 77 } as T;
    },
  };
  const sent: { id: string; text: string; from?: string; ownerTry?: boolean }[] = [];
  const os: string[] = [];
  host = startTelegram({
    reg: { list: () => o.managers ?? [], send: async (id, text, _uuid, from, _images, _by, so) => void sent.push({ id, text, from, ownerTry: so?.ownerTry }) },
    handlers: () => o.handlers ?? {}, watching: () => o.watching ?? false, log: () => undefined, osNotify: (t) => void os.push(t),
    settings: () => ({ ...TELEGRAM_DEFAULTS, ...o.settings }), services: f.services, apiFor: () => api, secrets: async () => ["vault-secret-value"], dashboardKey: KEY, changeNoticeMs: o.realNotice ? undefined : 30, apps: o.apps,
  });
  return { ...f, host, apiCalls, sent, os };
}

describe("telegram host: start and verbs", () => {
  test("with a stored token the poller and outbox start; without one nothing runs", async () => {
    const on = start();
    await on.host.ready;
    expect(on.loops).toMatchObject({ poller: 1, outbox: 1 });
    const off = start({ token: null });
    await off.host.ready;
    expect(off.loops).toMatchObject({ poller: 0, outbox: 0 });
    expect((await off.host.handlers["telegram.status"]!({}, CTX)).tokenState).toBe("missing");
  });

  test("a question that is open in no chat any more is stale for the outbox; an open one and any other message are not", async () => {
    const open: Record<string, number[]> = { a: [1], b: [2] };
    const s = start({ managers: [rec({ id: "a" }), rec({ id: "b" })], handlers: { "questions.list": ((x: { managerId: string }) => ({ items: open[x.managerId]!.map((id) => ({ id })) })) as never } });
    const { stale } = s.wiring().outbox;
    expect(await Promise.all(["question:1", "question:2", "question:3", "approval:3"].map((k) => stale!(k)))).toEqual([false, false, true, false]);
  });

  test("the channel switched off keeps the loops stopped", async () => {
    const s = start({ settings: { enabled: false } });
    await s.host.ready;
    expect(s.loops).toMatchObject({ poller: 0, outbox: 0 });
  });

  test("status reports the bot, owner, AFK and the resolved target", async () => {
    const s = start({ managers: [rec({ id: "old", lastEventAt: "2026-12-10T00:00:00.000Z" }), rec({ id: "new", lastEventAt: "2026-12-12T00:00:00.000Z", name: "Main" })] });
    await s.host.ready;
    s.state.set("botId", "1").set("botUsername", "my_bot").set("botName", "Bot");
    await s.host.handlers["telegram.afk"]!({ on: true, key: KEY }, CTX);
    const st = await s.host.handlers["telegram.status"]!({}, CTX);
    expect(st).toMatchObject({ tokenState: "ok", bot: { id: 1, username: "my_bot", name: "Bot" }, owner: { id: 42, name: "Owner" }, afk: true, target: { pinned: null, resolved: "new" } });
  });

  test("Messages go to: a pinned manager wins; terminal managers and job runs are never the default", async () => {
    const managers = [rec({ id: "a", lastEventAt: "2026-12-10T00:00:00.000Z" }), rec({ id: "t", mode: "terminal", lastEventAt: "2026-12-13T00:00:00.000Z" }),
      rec({ id: "j", unattended: true, lastEventAt: "2026-12-14T00:00:00.000Z" })];
    const s = start({ managers });
    expect((await s.host.handlers["telegram.status"]!({}, CTX)).target.resolved).toBe("a");
    const pinned = start({ managers, settings: { managerId: "t" } });
    expect((await pinned.host.handlers["telegram.status"]!({}, CTX)).target).toEqual({ pinned: "t", resolved: "t" });
  });

  test("pair needs a bot; test sends through the API and records testAt; afk validates its arg", async () => {
    const s = start();
    await s.host.ready;
    await expect(Promise.resolve().then(() => s.host.handlers["telegram.pair"]!({ key: KEY }, CTX))).rejects.toThrow("set the bot token first");
    s.state.set("botUsername", "my_bot");
    await s.host.handlers["telegram.pair"]!({ key: KEY }, CTX);
    expect(await s.host.handlers["telegram.test"]!({ key: KEY }, CTX)).toEqual({ messageId: 77 });
    // the first call is the link-change warning that a new pairing link sends the paired owner
    expect(s.apiCalls.map((c) => (c.params as { text: string }).text.slice(0, 40))).toEqual(["Your claude-manager Telegram link was ch", "claude-manager: test message. Telegram w"]);
    expect(s.state.get("testAt")).toBeString();
    await expect(Promise.resolve().then(() => s.host.handlers["telegram.afk"]!({ on: "yes" as unknown as boolean, key: KEY }, CTX))).rejects.toThrow("on must be true or false");
  });

  test("token.set restarts the loops; token.remove stops them", async () => {
    const s = start({ token: null });
    await s.host.ready;
    expect(await s.host.handlers["telegram.token.set"]!({ token: FAKE_TOKEN, key: KEY }, CTX)).toEqual({ bot: { id: 1, username: "my_bot", name: "Bot" } });
    expect(s.loops).toMatchObject({ poller: 1, outbox: 1 });
    expect(await s.host.handlers["telegram.token.remove"]!({ key: KEY }, CTX)).toEqual({ removed: true });
    expect(s.loops.stopped).toBe(2);
  });

  test("services that fail to open leave every verb answering 500 and the host running", () => {
    host = startTelegram({ reg: { list: () => [], send: async () => undefined }, handlers: () => ({}), watching: () => false, log: () => undefined, osNotify: () => undefined,
      services: () => { throw new Error("telegram.db locked"); } });
    expect(() => host!.handlers["telegram.status"]!({}, CTX)).toThrow("Telegram is unavailable on this host: telegram.db locked");
    expect(() => host!.onEvent({ type: "inbox", count: 1 })).not.toThrow();
  });
});

describe("telegram host: dashboard-only verbs (H3)", () => {
  const forbidden = async (fn: () => unknown) => {
    const err = await Promise.resolve().then(fn).then(() => null, (e: unknown) => e as CliError);
    expect(err).toBeInstanceOf(CliError);
    expect(err!.exitCode).toBe(403);
    expect(err!.message).not.toContain(KEY);
  };

  test("without the dashboard key pair, confirm, unpair, token changes, test and AFK answer 403", async () => {
    const s = start({ offer: true });
    await s.host.ready;
    s.state.set("botUsername", "my_bot");
    const h = s.host.handlers;
    for (const key of [undefined, "", "wrong-key", KEY.slice(0, -1)]) {
      await forbidden(() => h["telegram.pair"]!({ key }, CTX));
      await forbidden(() => h["telegram.pair.confirm"]!({ key, userId: 7 }, CTX));
      await forbidden(() => h["telegram.unpair"]!({ key }, CTX));
      await forbidden(() => h["telegram.token.set"]!({ key, token: FAKE_TOKEN }, CTX));
      await forbidden(() => h["telegram.token.remove"]!({ key }, CTX));
      await forbidden(() => h["telegram.test"]!({ key }, CTX));
      await forbidden(() => h["telegram.afk"]!({ key, on: true }, CTX));
    }
    expect(s.confirmed()).toBe(false);
    expect(s.loops.stopped).toBe(0);
    expect(s.apiCalls).toEqual([]);
    expect(s.state.has("afk")).toBe(false);
  });

  test("status shows the pairing link and candidate only with the key", async () => {
    const s = start({ offer: true });
    expect((await s.host.handlers["telegram.status"]!({}, CTX)).pair).toBeNull();
    expect((await s.host.handlers["telegram.status"]!({ key: KEY }, CTX)).pair).toEqual({ link: OFFER.link, expiresAt: new Date(5).toISOString(), candidate: { userId: 7, name: "Eve", username: null } });
  });

  test("confirm binds only the candidate the dashboard showed", async () => {
    const s = start({ offer: true });
    const err = await Promise.resolve().then(() => s.host.handlers["telegram.pair.confirm"]!({ key: KEY, userId: 8 }, CTX)).then(() => null, (e: unknown) => e as CliError);
    expect(err?.reason).toBe("conflict");
    expect(s.confirmed()).toBe(false);
    await s.host.handlers["telegram.pair.confirm"]!({ key: KEY, userId: 7 }, CTX);
    expect(s.confirmed()).toBe(true);
    expect(s.pushed.map((p) => p.text)).toEqual(["claude-manager: paired. Messages you send here go to your manager chat; /help lists the commands."]);
  });

  test("the host writes a random 0600 key per boot; keyMatches is exact", () => {
    const path = dashboardKeyPath();
    const a = writeDashboardKey(path), b = writeDashboardKey(path);
    expect(a).not.toBe(b);
    expect(readFileSync(path, "utf8")).toBe(b);
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect([keyMatches(b, b), keyMatches(b, a), keyMatches(b, undefined), keyMatches(b, "")]).toEqual([true, false, false, false]);
  });
});

describe("telegram host: link-change warning (defense in depth)", () => {
  test("the paired owner is told through the current bot before the token is removed or the pairing dropped", async () => {
    const s = start();
    await s.host.ready;
    await s.host.handlers["telegram.token.remove"]!({ key: KEY }, CTX);
    const s2 = start();
    await s2.host.ready;
    await s2.host.handlers["telegram.unpair"]!({ key: KEY }, CTX);
    expect(s.order).toEqual(["api:sendMessage", "remove"]);
    expect(s2.order).toEqual(["api:sendMessage", "unpair"]);
    expect(s.apiCalls[0]).toEqual({ method: "sendMessage", params: { chat_id: 42, text: expect.stringContaining("Your claude-manager Telegram link was changed from the dashboard on ") } });
    expect((s.apiCalls[0]!.params as { text: string }).text).toContain("If this wasn't you, open the dashboard and check Settings › Telegram.");
  });

  test("a Telegram that never answers delays the change by the short limit only", async () => {
    const s = start({ hang: true });
    await s.host.ready;
    const t0 = Date.now();
    await s.host.handlers["telegram.unpair"]!({ key: KEY }, CTX);
    expect(Date.now() - t0).toBeLessThan(1000);
    expect(s.order).toEqual(["api:sendMessage", "unpair"]);
  });

  test("a warning Telegram answers only after 4 s stops at CHANGE_NOTICE_MS, well inside the host call timeout", async () => {
    const s = start({ slowMs: 4000, realNotice: true });
    await s.host.ready;
    const t0 = Date.now();
    await s.host.handlers["telegram.unpair"]!({ key: KEY }, CTX);
    const took = Date.now() - t0;
    expect(took).toBeGreaterThanOrEqual(CHANGE_NOTICE_MS - 50);
    expect(took).toBeLessThan(HOST_CALL_TIMEOUT_MS);
    expect(s.order).toEqual(["api:sendMessage", "unpair"]);
  }, 10_000);

  test("nobody paired: no warning is sent", async () => {
    const s = start({ paired: false });
    await s.host.ready;
    await s.host.handlers["telegram.token.remove"]!({ key: KEY }, CTX);
    expect(s.order).toEqual(["remove"]);
  });
});

describe("telegram host: wiring", () => {
  test("an approval event becomes an outbox item; the sent message binds its button nonces", async () => {
    const s = start({ managers: [rec({ id: "m1" })] });
    await s.host.ready;
    s.host.onEvent({ type: "approval", managerId: "m1", approval: { id: "ap1", managerId: "m1", tool: "Bash", kind: "tool", input: { command: "ls" }, expiresAt: null } });
    expect(s.pushed[0]).toMatchObject({ kind: "approvals", text: "Approval needed: app asks to use Bash.\nls" });
    s.wiring().outbox.onSent!(s.pushed[0]!, [5, 6]);
    expect(s.bound).toEqual([{ nonces: ["approval.allow:ap1", "approval.deny:ap1"], messageId: 6 }]);
  });

  test("owner messages from the poller reach the manager as an app turn with the Telegram label", async () => {
    const s = start({ managers: [rec({ id: "m1" })] });
    await s.host.ready;
    await s.wiring().poller.onUpdate({ update_id: 1, message: { message_id: 1, from: { id: 42, is_bot: false, first_name: "O" }, chat: { id: 42, type: "private" }, date: Date.now() / 1000, text: "run the tests" } });
    expect(s.sent).toHaveLength(1);
    expect(s.sent[0]).toMatchObject({ id: "m1", from: "app", ownerTry: true }); // policy label stays "app"; only the spawn may try an exhausted connection
    expect(s.sent[0]!.text).toStartWith("[claude-manager] Message from the owner via Telegram");
  });

  test.each([
    ["never chosen", null, ["apps.close"]],
    ["off", "off", []],
  ] as const)("/apps with the close-apps switch %s", async (_name, value, actions) => {
    const idle: AppRow = { asn: "0x0-0x1", pid: 700, startedAt: "2026-12-01T00:00:00.000Z", bundleId: "com.example.foo", name: "Foo", memBytes: 2 ** 31, freedBytes: 2 ** 30, cpu: 0, procs: 1, idleMin: 180, protected: null, suggest: { score: 1, extraWorkers: 1, why: "idle" } };
    const view: AppsView = { supported: true, apps: [idle], availableBytes: 2 ** 32, cap: 1, ratio: 1, activitySince: null, metric: "footprint", scannedAt: idle.startedAt };
    const s = start({ apps: { platform: "darwin", scan: async () => view, quit: async () => { throw new Error("listing must not quit"); } } });
    await s.host.ready;
    if (value !== null) s.state.set("closeApps", value);
    await s.wiring().poller.onUpdate({ update_id: 1, message: { message_id: 1, from: { id: 42, is_bot: false, first_name: "O" }, chat: { id: 42, type: "private" }, date: Date.now() / 1000, text: "/apps" } });
    const reply = s.pushed.at(-1)!;
    expect(reply.text).toContain("Foo · 2.0 GB");
    expect((reply.buttons ?? []).flat().map((b) => b.callback_data.split(":")[0])).toEqual([...actions]);
  });

  test("the outbox is told the quiet hours from settings", () => {
    expect(start({ settings: { quietHours: "00:00-23:59" } }).wiring().quiet(new Date(2026, 0, 1, 12).getTime())).toBe(true);
    expect(start().wiring().quiet(new Date(2026, 0, 1, 12).getTime())).toBe(false);
  });

  test("outbound text is redacted: vault values, token patterns and known secret shapes", async () => {
    const s = start();
    await s.host.ready;
    const out = s.wiring().outbox.redact(`token ${FAKE_TOKEN} and vault-secret-value`);
    expect(out).not.toContain(FAKE_TOKEN);
    expect(out).not.toContain("vault-secret-value");
  });

  test("a dead token is marked and raises an OS notification; skipped stale updates tell the owner", async () => {
    const s = start();
    await s.host.ready;
    s.wiring().poller.onDead();
    s.wiring().onSkipped({ stale: 2, notPrivate: 0 });
    expect(s.state.get("tokenState")).toBe("dead");
    expect(s.os[0]).toContain("revoked");
    expect(s.pushed.map((p) => p.text)).toEqual(["2 message(s) older than 10 minutes were skipped. Send them again if they still matter."]);
  });
});
