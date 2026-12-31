import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { HelperError } from "../src/desktop/desktop.client.ts";
import { CHAT_APPS, type MessagesAnswer } from "../src/messages/messages.apps.ts";
import { markActor } from "../src/server/access.guard.ts";
import { makeMessagesModule, makeOthers } from "../src/server/messages.api.ts";
import { BASE, PORT, RW, TOKEN } from "./claude.fixture.ts";

const WA = "net.whatsapp.WhatsApp";
const MAIL = "com.apple.mail";
const app = (id: string, name: string, badge = "", social = false) => ({ id, name, badge, social });

const warn = console.warn;
beforeEach(() => void (console.warn = () => {}));
afterEach(() => void (console.warn = warn));

function rig(platform = "darwin", exit = 0) {
  const r = {
    now: 1_000_000,
    calls: 0,
    on: true,
    state: "ready",
    reply: (): unknown => ({ apps: [app(WA, "WhatsApp", "3")], unread: [] }),
    ran: [] as string[][],
    asked: [] as string[],
    png: (): Uint8Array | null => new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
    asks: [] as unknown[],
    host: (): Promise<unknown> => Promise.resolve({ devices: [] }),
    mac: "office",
  };
  const others = makeOthers((async (req: unknown, opts: unknown) => (r.asks.push([req, opts]), r.host())) as never, async () => "dash-key", 20);
  const broker = {
    enabled: () => r.on,
    view: () => ({ state: r.state }),
    badges: async () => (r.calls++, r.reply()),
  };
  const mod = makeMessagesModule(broker as never, async (argv) => (r.ran.push(argv), exit), platform, () => r.now, async (id) => (r.asked.push(id), r.png()), others, undefined, () => r.mac);
  const request = (path: string, init: RequestInit, agent?: boolean) => {
    const req = new Request(`${BASE}${path}`, init);
    if (agent) markActor(req, "manager:abcdef123456");
    return req;
  };
  const get = (over: { agent?: boolean; headers?: Record<string, string> } = {}) => {
    const req = request("/api/messages", { headers: { "x-cm-token": TOKEN, ...over.headers } }, over.agent);
    return mod.read(undefined as never, new URL(req.url), req, RW, PORT) as Promise<Response>;
  };
  const read = async () => (await (await get()).json()) as MessagesAnswer;
  const open = (body: unknown, over: { agent?: boolean; headers?: Record<string, string> } = {}) => {
    const headers = { origin: BASE, "x-cm-token": TOKEN, "content-type": "application/json", ...over.headers };
    return mod.write(request("/api/messages/open", { method: "POST", headers, body: JSON.stringify(body) }, over.agent), undefined as never, "/api/messages/open", RW, PORT);
  };
  const icon = (query: string, over: { agent?: boolean; headers?: Record<string, string>; session?: typeof RW } = {}) => {
    const req = request(`/api/messages/icon${query}`, { headers: { "sec-fetch-site": "same-origin", ...over.headers } }, over.agent);
    return mod.read(undefined as never, new URL(req.url), req, over.session ?? RW, PORT) as Promise<Response>;
  };
  return Object.assign(r, { get, read, open, icon, mod });
}

describe("GET /api/messages with another Mac", () => {
  const TG = "ru.keepcoder.Telegram";
  const laptop = (r: ReturnType<typeof rig>) => () => Promise.resolve({ devices: [{ name: "air-malik", at: r.now, apps: [{ id: TG, name: "Telegram", badge: "2" }] }] });
  const theirs = { id: TG, name: "Telegram", badge: "2", count: 2, from: { name: "air-malik", since: null } };

  test("its rows follow ours; they have no icon and do not open here", async () => {
    const r = rig();
    r.host = laptop(r);
    expect((await r.read()).apps).toEqual([{ id: WA, name: "WhatsApp", badge: "3", count: 3 }, theirs]);
    expect(r.asks).toEqual([[{ verb: "messages.others", args: { key: "dash-key" } }, { timeoutMs: 20, gapRetry: false }]]);
    expect((await r.icon(`?id=${TG}`)).status).toBe(404);
    expect((await r.open({ id: TG })).status).toBe(400);
    expect([r.asked, r.ran]).toEqual([[], []]);
  });

  test("cases 8, 9: an icon only the other Mac has is served from the last answer; an app of ours keeps its own", async () => {
    const png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
    const icon = Buffer.from(png).toString("base64");
    for (const platform of ["darwin", "linux"]) {
      const r = rig(platform);
      if (platform === "linux") r.state = "unsupported";
      r.host = () => Promise.resolve({ devices: [{ name: "air-malik", at: r.now, apps: [{ id: TG, name: "Telegram", badge: "2", icon }, { id: WA, name: "WhatsApp", badge: "1", icon }] }] });
      const answer = await (await r.get()).text();
      expect(answer).not.toContain(icon);
      expect((JSON.parse(answer) as MessagesAnswer).apps.find((a) => a.id === TG)).toEqual({ ...theirs, from: { ...theirs.from, icon: true } });
      const res = await r.icon(`?id=${TG}`);
      expect([res.status, res.headers.get("content-type"), res.headers.get("cache-control"), res.headers.get("x-content-type-options")]).toEqual([200, "image/png", "private, max-age=86400", "nosniff"]);
      expect([...new Uint8Array(await res.arrayBuffer())]).toEqual(png);
      expect((await r.icon("?id=x.unknown")).status).toBe(404);
      expect((await r.icon(`?id=${TG}`, { agent: true })).status).toBe(403);
      expect(r.asked).toEqual([]);
      if (platform === "linux") continue;
      expect((await r.read()).apps[0]).not.toHaveProperty("from");
      expect([...new Uint8Array(await (await r.icon(`?id=${WA}`)).arrayBuffer())]).toEqual([...r.png()!]);
      expect(r.asked).toEqual([WA]);
    }
  });

  test("case 5: they show whatever state this Mac is in", async () => {
    for (const state of ["off", "unsupported", "permission", "failed"] as const) {
      const r = rig();
      r.host = laptop(r);
      if (state === "off") r.on = false;
      if (state === "unsupported") r.state = state;
      if (state === "permission" || state === "failed") r.reply = () => Promise.reject(new HelperError(state === "failed" ? "helper" : state, "no"));
      expect(await r.read()).toEqual({ state, at: null, here: true, mac: "office", apps: [theirs] });
    }
  });

  test("cases 6, 7: a slow, failing or odd host leaves our apps and logs nothing; the next poll works", async () => {
    const r = rig();
    const logged: unknown[] = [];
    console.warn = (line: unknown) => void logged.push(line);
    const hosts = [() => new Promise(() => {}), () => Promise.reject(new Error("unknown verb")), () => Promise.resolve({ devices: "x" }), () => Promise.resolve(null)];
    for (const host of hosts) {
      r.host = host;
      expect((await r.read()).apps.map((a) => a.id)).toEqual([WA]);
    }
    r.host = laptop(r);
    expect((await r.read()).apps.map((a) => a.id)).toEqual([WA, TG]);
    expect(logged).toEqual([]);
  });

  test("no key asks nothing", async () => {
    let calls = 0;
    expect(await makeOthers((async () => ++calls) as never, async () => null)()).toEqual([]);
    expect(calls).toBe(0);
  });

  test("case 9: a refused request asks the host nothing", async () => {
    const r = rig();
    await r.get({ agent: true });
    await r.get({ headers: { "x-cm-token": "wrong" } });
    expect(r.asks).toEqual([]);
  });
});

describe("GET /api/messages/icon", () => {
  test("the PNG of an app of the last reading", async () => {
    const r = rig();
    await r.read();
    const res = await r.icon(`?id=${WA}`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/png");
    expect(res.headers.get("cache-control")).toBe("private, max-age=86400");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect([...new Uint8Array(await res.arrayBuffer())]).toEqual([...r.png()!]);
    expect(r.asked).toEqual([WA]);
  });

  test("another id, another platform: 404, nothing made", async () => {
    const r = rig();
    expect((await r.icon(`?id=${WA}`)).status).toBe(404); // nothing read yet
    await r.read();
    for (const query of [`?id=${MAIL}`, "?id=", "", "?id=../../x"]) expect((await r.icon(query)).status).toBe(404);
    const linux = rig("linux");
    await linux.read();
    expect((await linux.icon(`?id=${WA}`)).status).toBe(404);
    expect([...r.asked, ...linux.asked]).toEqual([]);
  });

  test("no icon and a failed making are a 404 with an error", async () => {
    const r = rig();
    await r.read();
    for (const png of [() => null, () => { throw new Error("sips"); }]) {
      r.png = png;
      const res = await r.icon(`?id=${WA}`);
      expect(res.status).toBe(404);
      expect(((await res.json()) as { error: string }).error).toBe("no icon");
    }
  });

  test("refused as checkAsset does", async () => {
    const r = rig();
    await r.read();
    const q = `?id=${WA}`;
    expect((await r.icon(q, { agent: true })).status).toBe(403);
    expect((await r.icon(q, { headers: { "sec-fetch-site": "cross-site" } })).status).toBe(403);
    expect((await r.icon(q, { session: { ...RW, readOnly: true } })).status).toBe(403);
    expect(r.asked).toEqual([]);
  });

  test("the icon path is no write", () => {
    const r = rig();
    expect(r.mod.matches("/api/messages/icon")).toBe(true);
    expect(r.mod.isWrite("POST", "/api/messages/icon")).toBe(false);
  });
});

test("the table: unique ids, https web pages", () => {
  expect(new Set(CHAT_APPS.map((a) => a.id)).size).toBe(CHAT_APPS.length);
  for (const a of CHAT_APPS) expect(a.web === null || a.web.startsWith("https://")).toBe(true);
});

describe("GET /api/messages", () => {
  test("cases 1-3: the badge as a number, or none", async () => {
    const cases: [string, number | null][] = [["3", 3], ["1,234", 1234], ["1.234", 1234], ["99+", null], ["•", null], ["new", null], ["1,23", null], ["", null]];
    for (const [badge, count] of cases) {
      const r = rig();
      r.reply = () => ({ apps: [app(WA, "WhatsApp", badge)], unread: [] });
      expect(await r.read()).toEqual({ state: "ok", at: r.now, here: true, mac: "office", apps: [{ id: WA, name: "WhatsApp", badge, count }] });
    }
  });

  test("case 4: apps of the table and social apps only", async () => {
    const r = rig();
    r.reply = () => ({ apps: [app(MAIL, "Mail", "12"), app("com.apple.systempreferences", "System Settings", "1"), app("x.chat", "X Chat", "", true)], unread: [] });
    expect((await r.read()).apps.map((a) => [a.id, a.count])).toEqual([[MAIL, 12], ["x.chat", null]]);
  });

  test("a badge that could not be read is null, never no badge", async () => {
    const r = rig();
    r.reply = () => ({ apps: [app("x.chat", "X Chat", "2", true)], unread: [] });
    await r.read();
    r.now += 5000;
    r.reply = () => ({ apps: [app(MAIL, "Surat")], unread: [MAIL, "x.chat", WA, "no.name"] });
    expect((await r.read()).apps).toEqual([
      { id: MAIL, name: "Surat", badge: null, count: null },
      { id: "x.chat", name: "X Chat", badge: null, count: null },
      { id: WA, name: "WhatsApp", badge: null, count: null },
    ]);
  });

  test("case 5: a failure keeps the last good names without numbers, and its time", async () => {
    const broken = [{}, null, { apps: [{ id: WA }], unread: [] }, { apps: [], unread: [1] }];
    const failures: [() => unknown, string][] = [
      [() => Promise.reject(new HelperError("permission", "no")), "permission"],
      [() => Promise.reject(new HelperError("helper", "gone")), "failed"],
      ...broken.map((b): [() => unknown, string] => [() => b, "failed"]),
    ];
    for (const [reply, state] of failures) {
      const r = rig();
      const at = r.now;
      await r.read();
      r.now += 5000;
      r.reply = reply;
      expect(await r.read()).toEqual({ state, at, here: true, mac: "office", apps: [{ id: WA, name: "WhatsApp", badge: null, count: null }] } as MessagesAnswer);
    }
  });

  test("case 5: a failure before any good reading", async () => {
    const r = rig();
    r.reply = () => Promise.reject(new HelperError("helper", "gone"));
    expect(await r.read()).toEqual({ state: "failed", at: null, here: true, mac: "office", apps: [] });
  });

  test("case 6: off and unsupported never call the helper, and forget the apps", async () => {
    const r = rig();
    await r.read();
    r.on = false;
    r.state = "off";
    expect(await r.read()).toEqual({ state: "off", at: null, here: true, mac: "office", apps: [] });
    expect((await r.open({ id: WA })).status).toBe(400);
    r.state = "unsupported";
    expect((await r.read()).state).toBe("unsupported");
    expect(r.calls).toBe(1);
    r.on = true;
    r.state = "ready";
    expect((await r.read()).state).toBe("ok");
    expect(r.calls).toBe(2);
  });

  test("case 7: one reading for all for 5 s, also a failed one", async () => {
    for (const reply of [() => ({ apps: [], unread: [] }), () => Promise.reject(new HelperError("helper", "gone"))]) {
      const r = rig();
      r.reply = reply;
      await Promise.all([r.read(), r.read()]);
      r.now += 4000;
      await r.read();
      expect(r.calls).toBe(1);
      r.now += 1000;
      await r.read();
      expect(r.calls).toBe(2);
    }
  });

  test("a clock set back does not keep an old reading fresh", async () => {
    const r = rig();
    await r.read();
    r.now -= 3_600_000;
    r.reply = () => ({ apps: [app(WA, "WhatsApp", "7")], unread: [] });
    expect((await r.read()).apps[0]!.count).toBe(7);
    expect(r.calls).toBe(2);
  });

  test("a reading that ends after switching off brings no app back", async () => {
    const r = rig();
    const slow = Promise.withResolvers<unknown>();
    r.reply = () => slow.promise;
    const first = r.read();
    r.on = false;
    expect((await r.read()).state).toBe("off");
    slow.resolve({ apps: [app(WA, "WhatsApp", "3")], unread: [] });
    await first;
    expect((await r.open({ id: WA })).status).toBe(400);
    expect(r.ran).toEqual([]);
  });

  test("an older reading that ends last does not replace a newer one", async () => {
    const r = rig();
    const slow = Promise.withResolvers<unknown>();
    r.reply = () => slow.promise;
    const first = r.read();
    r.on = false;
    await r.read();
    r.on = true;
    r.reply = () => ({ apps: [app(MAIL, "Mail", "1")], unread: [] });
    await r.read();
    slow.resolve({ apps: [app(WA, "WhatsApp", "3")], unread: [] });
    await first;
    expect((await r.open({ id: WA })).status).toBe(400);
    expect((await r.open({ id: MAIL })).status).toBe(200);
  });

  test("case 8: an agent gets 403 before anything is read", async () => {
    const r = rig();
    expect((await r.get({ agent: true })).status).toBe(403);
    expect((await r.get({ headers: { "x-cm-token": "wrong" } })).status).toBe(403);
    expect(r.calls).toBe(0);
  });

  test("the answer names the Mac the dashboard runs on, as it is called at this reading", async () => {
    const r = rig();
    expect((await r.read()).mac).toBe("office");
    r.mac = "studio";
    expect((await r.read()).mac).toBe("studio");
  });

  test("here is false for another device", async () => {
    const r = rig();
    expect(((await (await r.get({ headers: { "x-forwarded-for": "203.0.113.9" } })).json()) as MessagesAnswer).here).toBe(false);
  });
});

describe("POST /api/messages/open", () => {
  test("opens an app of the last reading", async () => {
    const r = rig();
    await r.read();
    expect((await r.open({ id: WA })).status).toBe(200);
    expect(r.ran).toEqual([["open", "-b", WA]]);
  });

  test("cases 8, 9: refusals run nothing", async () => {
    const r = rig();
    expect((await r.open({ id: WA })).status).toBe(400); // nothing read yet
    await r.read();
    for (const body of [{ id: "x.unknown" }, { id: MAIL }, { id: "" }, { id: 1 }, {}, null]) expect((await r.open(body)).status).toBe(400);
    expect((await r.open({ id: WA }, { agent: true })).status).toBe(403);
    expect((await r.open({ id: WA }, { headers: { "x-forwarded-for": "203.0.113.9" } })).status).toBe(403);
    expect(r.ran).toEqual([]);
  });

  test("case 9: open that fails is 502; another platform is 501", async () => {
    const failing = rig("darwin", 1);
    await failing.read();
    expect((await failing.open({ id: WA })).status).toBe(502);
    const linux = rig("linux");
    expect((await linux.open({ id: WA })).status).toBe(501);
    expect(linux.ran).toEqual([]);
  });
});
