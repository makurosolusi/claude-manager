import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { openDb } from "../src/db/db.schema.ts";
import { serveHost } from "../src/host/host.socket.ts";
import { markActor } from "../src/server/access.guard.ts";
import { handleRequest } from "../src/server/dashboard.api.ts";
import { gatedFetch } from "../src/server/dashboard.serve.ts";
import { DEVICE_COOKIE, pair, pairCode } from "../src/server/devices.store.ts";
import { setPrivacy } from "../src/server/privacy.state.ts";
import { telegramDir } from "../src/telegram/telegram.db.ts";
import { SEND_TEXT_MAX } from "../src/telegram/telegram.send.ts";
import type { TgHistoryPage } from "../src/telegram/telegram.verbs.types.ts";
import { h, LAN, LAN_SESSION, LOOP, PORT, req, server, TOKEN } from "./managers.api.fixture.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const T = { "x-cm-token": TOKEN };
const SAME = { "sec-fetch-site": "same-origin" };
const TUNNEL = "localhost:5858"; // test-only: the laptop's end of an ssh tunnel
const MESSAGES = "/api/telegram/messages";
const calls: { verb: string; args: Record<string, unknown> }[] = [];
let page: () => TgHistoryPage;
let host: { stop(): void } | null = null;

const item = (text: string) => ({
  id: 1, at: "2026-12-19T10:00:00.000Z", from: "bot" as const, kind: "message" as const, text, replyTo: null,
  media: null, buttons: [], forwarded: false, viaDashboard: false, status: "sent" as const,
});
const PAGE: TgHistoryPage = { messages: [item("hello")], more: false, queued: [], linked: true, bot: { name: "Bot", username: "bot" } };

function startHost() {
  host = serveHost({
    handlers: {
      "telegram.history": (a) => (calls.push({ verb: "telegram.history", args: a as never }), page()),
      "telegram.note": (a) => (calls.push({ verb: "telegram.note", args: a as never }), { status: "queued" as const }),
    },
    log: () => {},
  });
}

async function raw(r: Request, session = LOOP, ip = "127.0.0.1"): Promise<Response> {
  const inner = (x: Request) => handleRequest(x, h.db, PORT, undefined, session) ?? new Response("Not Found", { status: 404 });
  return gatedFetch(inner, session.access!)(r, server(ip));
}
const json = async (r: Request, session = LOOP, ip = "127.0.0.1") => {
  const res = await raw(r, session, ip);
  return { status: res.status, headers: res.headers, body: (await res.json()) as any };
};
const agent = (r: Request) => (markActor(r, "manager:abc"), r);
const lanHeaders = (cookie: string, extra: Record<string, string> = {}) => ({ host: `${LAN}:${PORT}`, origin: `http://${LAN}:${PORT}`, cookie, ...extra });

/** A kept copy at telegram/media/<name>. */
async function keep(name: string, bytes: Uint8Array): Promise<void> {
  mkdirSync(join(telegramDir(), "media"), { recursive: true });
  await Bun.write(join(telegramDir(), "media", name), bytes);
}

beforeEach(() => {
  h.db = openDb();
  calls.length = 0;
  page = () => PAGE;
});
afterEach(() => {
  setPrivacy(false);
  host?.stop();
  host = null;
  h.db.close();
});

describe("who may use it", () => {
  test("an agent gets 403 on the read, the note and the media, and the host is never asked", async () => {
    startHost();
    await keep("1.png", new Uint8Array([1, 2, 3]));
    expect((await json(agent(req("GET", MESSAGES, undefined, T)))).status).toBe(403);
    expect((await json(agent(req("POST", MESSAGES, { text: "hi" })))).status).toBe(403);
    expect((await raw(agent(req("GET", "/api/telegram/media/1.png", undefined, SAME)))).status).toBe(403);
    expect(calls).toEqual([]);
  });

  test("this computer reads the page with no-store and the query passed through", async () => {
    startHost();
    const r = await json(req("GET", `${MESSAGES}?before=40&limit=20&q=50%25`, undefined, T));
    expect(r.status).toBe(200);
    expect(r.body).toEqual(PAGE);
    expect(r.headers.get("cache-control")).toBe("no-store");
    expect(calls).toEqual([{ verb: "telegram.history", args: { before: 40, limit: 20, q: "50%" } }]);
  });

  test("the ssh tunnel and a paired device are allowed; a LAN browser without pairing is refused", async () => {
    startHost();
    expect((await json(req("GET", MESSAGES, undefined, { ...T, host: TUNNEL }))).status).toBe(200);
    const { code } = await pairCode();
    const paired = await pair(code, "Phone", "192.168.1.30");
    if (!paired.ok) throw new Error(paired.error);
    const cookie = `${DEVICE_COOKIE}=${paired.token}`;
    expect((await json(req("GET", MESSAGES, undefined, lanHeaders(cookie, T)), LAN_SESSION, LAN)).status).toBe(200);
    expect((await json(req("POST", MESSAGES, { text: "from phone" }, lanHeaders(cookie)), LAN_SESSION, LAN)).status).toBe(200);
    const stranger = await json(req("GET", MESSAGES, undefined, { ...T, host: `${LAN}:${PORT}` }), LAN_SESSION, LAN);
    expect(stranger.status).toBeGreaterThanOrEqual(401);
    expect(calls.map((c) => c.verb)).toEqual(["telegram.history", "telegram.history", "telegram.note"]);
  });

  test("a read without the page token is refused", async () => {
    startHost();
    expect((await json(req("GET", MESSAGES))).status).toBe(403);
  });
});

describe("GET /api/telegram/messages", () => {
  test("a stopped host answers 200 with the empty host-down page", async () => {
    const r = await json(req("GET", MESSAGES, undefined, T));
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ hostDown: true, messages: [], queued: [], linked: false, bot: null, more: false });
  });

  test("a bad number is 400 before the host is asked", async () => {
    startHost();
    expect((await json(req("GET", `${MESSAGES}?after=-1`, undefined, T))).status).toBe(400);
    expect((await json(req("GET", `${MESSAGES}?limit=abc`, undefined, T))).status).toBe(400);
    expect(calls).toEqual([]);
  });

  test("privacy mode masks paths in message text", async () => {
    startHost();
    page = () => ({ ...PAGE, messages: [item(`see ${join(homedir(), "secret-project", "a.ts")}`)] });
    setPrivacy(true);
    const r = await json(req("GET", MESSAGES, undefined, T));
    expect(r.status).toBe(200);
    expect(r.body.messages[0].text).not.toContain(homedir());
    expect(r.body.messages[0].text).not.toContain("secret-project");
    expect(r.body.messages[0].text.startsWith("see ")).toBe(true);
  });
});

describe("POST /api/telegram/messages", () => {
  test("queues the note on the host", async () => {
    startHost();
    const r = await json(req("POST", MESSAGES, { text: "Buy milk" }));
    expect(r).toMatchObject({ status: 200, body: { status: "queued" } });
    expect(calls).toEqual([{ verb: "telegram.note", args: { text: "Buy milk" } }]);
  });

  test("an empty or too long text is 400, and the host is never asked", async () => {
    startHost();
    expect((await json(req("POST", MESSAGES, { text: "  " }))).status).toBe(400);
    expect((await json(req("POST", MESSAGES, {}))).status).toBe(400);
    const long = await json(req("POST", MESSAGES, { text: "x".repeat(SEND_TEXT_MAX + 1) }));
    expect(long.status).toBe(400);
    expect(JSON.stringify(long.body)).not.toContain("xxxx");
    expect(calls).toEqual([]);
  });

  test("a stopped host is 503 on a write", async () => {
    expect((await json(req("POST", MESSAGES, { text: "hi" }))).status).toBe(503);
  });
});

describe("GET /api/telegram/media/:file", () => {
  const bytes = new Uint8Array(Array.from({ length: 100 }, (_, i) => i));

  test("serves a kept copy with its type and the safety headers", async () => {
    await keep("12.png", bytes);
    const res = await raw(req("GET", "/api/telegram/media/12.png", undefined, SAME));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/png");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("content-security-policy")).toBe("sandbox; default-src 'none'");
    expect(res.headers.get("cache-control")).toBe("private, max-age=86400");
    expect(res.headers.get("accept-ranges")).toBe("bytes");
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(bytes);
  });

  test("a Range answers 206 with the asked bytes", async () => {
    await keep("7.mp4", bytes);
    const res = await raw(req("GET", "/api/telegram/media/7.mp4", undefined, { ...SAME, range: "bytes=10-19" }));
    expect(res.status).toBe(206);
    expect(res.headers.get("content-range")).toBe("bytes 10-19/100");
    expect(res.headers.get("content-type")).toBe("video/mp4");
    expect([...new Uint8Array(await res.arrayBuffer())]).toEqual([10, 11, 12, 13, 14, 15, 16, 17, 18, 19]);
  });

  test("a bad name, a ../ path and a copy no longer kept are 404", async () => {
    await keep("3.png", bytes);
    for (const name of ["a.png", "3.svg", "3.png.txt", "1234567890123.png", "..%2F..%2Fsettings.json", "%2e%2e%2f3.png", "3.PNG"]) {
      expect((await raw(req("GET", `/api/telegram/media/${name}`, undefined, SAME))).status).toBe(404);
    }
    expect((await raw(req("GET", "/api/telegram/media/9.png", undefined, SAME))).status).toBe(404);
  });

  test("another site and privacy mode are refused", async () => {
    await keep("4.png", bytes);
    expect((await raw(req("GET", "/api/telegram/media/4.png", undefined, { "sec-fetch-site": "cross-site" }))).status).toBe(403);
    setPrivacy(true);
    expect((await raw(req("GET", "/api/telegram/media/4.png", undefined, SAME))).status).toBe(403);
  });
});
