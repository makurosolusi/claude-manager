import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { ServerWebSocket } from "bun";
import { join } from "node:path";
import { createLink, ownChats, type ChatsLink } from "../src/chats/chats.link.ts";
import { chatsChanged } from "../src/chats/chats.signal.ts";
import { CHAT_TEXT_MAX, CHATS_FRAME_MS } from "../src/chats/chats.types.ts";
import { createVault } from "../src/chats/chats.vault.ts";
import { markActor } from "../src/server/access.guard.ts";
import { permissionTarget } from "../src/server/browser.permissions.api.ts";
import { handleRequest } from "../src/server/dashboard.api.ts";
import { gatedFetch } from "../src/server/dashboard.serve.ts";
import { createManagersHub, type WsData } from "../src/server/managers.ws.ts";
import { setPrivacy } from "../src/server/privacy.state.ts";
import { ANA, APP, closeLinks, FakeTelegram, FAST, GROUP, key, msg, photo, PNG, rpc, SESSION, sleep, until, user } from "./chat.card.fixture.ts";
import { LOOP, PORT, server, WRITE_HEADERS } from "./managers.api.fixture.ts";
import { useTempHome } from "./test.home.ts";

// /api/chats through the same gate and guards as the dashboard, and the frame on the socket. No Telegram, no secret store of this Mac.

useTempHome();
const ROOT = join(import.meta.dir, "..");
const real = ownChats.link;
let tg: FakeTelegram;
let stored: Map<string, string>;

beforeEach(() => {
  tg = new FakeTelegram().chat(ANA, [msg(ANA, 1, "one"), msg(ANA, 2, "", ANA, photo(2))]).chat(GROUP, [msg(GROUP, 3, "hello", ANA)]);
  stored = new Map();
  const backend = {
    label: "test", read: async (name: string) => stored.get(name) ?? null,
    put: async (name: string, value: string) => void stored.set(name, value), remove: async (name: string) => void stored.delete(name),
  };
  ownChats.link = createLink({ client: tg.make, vault: createVault(() => backend), times: FAST });
});
afterEach(() => {
  ownChats.link.close();
  closeLinks();
  ownChats.link = real;
  setPrivacy(false);
  permissionTarget.watch = null;
});

interface Opts { json?: unknown; raw?: string; agent?: boolean; headers?: Record<string, string> }
async function ask(method: string, path = "", o: Opts = {}): Promise<{ status: number; body: any; res: Response }> {
  const host = `127.0.0.1:${PORT}`;
  const req = new Request(`http://${host}/api/chats${path}`, {
    method, body: o.raw ?? (o.json === undefined ? undefined : JSON.stringify(o.json)), headers: { ...WRITE_HEADERS, host, origin: `http://${host}`, ...o.headers },
  });
  if (o.agent) markActor(req, "manager:abc");
  const res = await gatedFetch((r) => handleRequest(r, null as never, PORT, undefined, LOOP) ?? new Response("Not Found", { status: 404 }), LOOP.access!)(req, server("127.0.0.1"));
  return { status: res.status, res, body: res.headers.get("content-type")?.startsWith("application/json") ? await res.clone().json() : null };
}
const refused = (r: { status: number; body: any }) => [r.status, r.body?.code];
const step = (name: string) => until(async () => { const { body } = await ask("GET"); return body.step === name ? body : null; });
async function linkIt(): Promise<any> {
  await ask("POST", "/link", { json: APP });
  await step("scan");
  tg.scan();
  return step("ready");
}
const ROUTES: [method: string, path: string, json?: unknown][] = [
  ["GET", ""], ["GET", `/${ANA}`], ["GET", `/${ANA}/avatar`], ["GET", `/${ANA}/photo/2`], ["POST", "/link", APP], ["DELETE", "/link"], ["POST", "/password", { password: "x" }],
  ["POST", `/${ANA}/send`, { text: "x", key: key(1) }], ["POST", `/${ANA}/read`, { upTo: 1 }],
];

describe("who may use it", () => {
  test("every route as an agent: 403 agent, and nothing is stored or asked", async () => {
    for (const [method, path, json] of ROUTES) {
      const r = await ask(method, path, { json, agent: true });
      expect([method, path, ...refused(r), r.res.headers.get("cache-control")]).toEqual([method, path, 403, "agent", "no-store"]);
    }
    setPrivacy(true);
    expect(refused(await ask("GET", "", { agent: true }))).toEqual([403, "agent"]); // before privacy
    expect([stored.size, tg.made]).toEqual([0, 0]);
  });

  test("every route in privacy mode: 403 privacy", async () => {
    setPrivacy(true);
    for (const [method, path, json] of ROUTES) expect([method, path, ...refused(await ask(method, path, { json }))]).toEqual([method, path, 403, "privacy"]);
    expect([stored.size, tg.made]).toEqual([0, 0]);
  });

  test("while an agent's browser shows the dashboard: 409 agent on every route, but nothing linked is told as it is", async () => {
    const watching = { agentShowing: async () => ({ id: "b-1", sure: true }) } as never;
    permissionTarget.watch = watching;
    const first = await ask("GET");
    expect([first.status, first.body, first.res.headers.get("cache-control")]).toEqual([200, { step: "unlinked", app: false, ended: false }, "no-store"]);
    for (const [method, path, json] of ROUTES.slice(1)) expect([method, path, ...refused(await ask(method, path, { json }))]).toEqual([method, path, 409, "agent"]);
    expect([stored.size, tg.made]).toEqual([0, 0]);
    permissionTarget.watch = null;
    await ask("POST", "/link", { json: APP });
    await step("scan");
    permissionTarget.watch = watching;
    expect(refused(await ask("GET"))).toEqual([409, "agent"]); // the code signs somebody in
    permissionTarget.watch = null;
    tg.scan();
    await step("ready");
    permissionTarget.watch = watching;
    for (const [method, path, json] of ROUTES) expect([method, path, ...refused(await ask(method, path, { json }))]).toEqual([method, path, 409, "agent"]);
  });

  test("without the page's token nothing is read or written", async () => {
    for (const [method, path, json] of ROUTES) {
      const { status } = await ask(method, path, { json, headers: { "x-cm-token": "" } });
      expect([method, path, status]).toEqual([method, path, 403]);
    }
    expect(stored.size).toBe(0);
  });
});

describe("the whole way", () => {
  test("case 1: nothing stored: unlinked, never cached", async () => {
    const r = await ask("GET");
    expect([r.status, r.body, r.res.headers.get("cache-control")]).toEqual([200, { step: "unlinked", app: false, ended: false }, "no-store"]);
    expect(tg.made).toBe(0);
  });

  test("case 1: starting the server's routes and looking loads nothing of the library", async () => {
    const script = `
      const { ownChats, createLink } = await import("${ROOT}/src/chats/chats.link.ts");
      await import("${ROOT}/src/server/api.routes.ts");
      ownChats.link = createLink({ vault: { read: async () => ({ app: null, session: null }) } });
      await ownChats.link.look();
      const loaded = () => Object.keys(require.cache).some((f) => f.includes("@mtcute"));
      const before = loaded();
      await import("@mtcute/bun");
      console.log(JSON.stringify([before, loaded()]));
      process.exit(0);`;
    const p = Bun.spawn([process.execPath, "-e", script], { cwd: ROOT, stdout: "pipe", stderr: "pipe" });
    expect((await new Response(p.stdout).text()).trim()).toBe("[false,true]"); // the second proves that the check can see it
  }, 20_000);

  test("link, see, read, answer, unlink", async () => {
    const ready = await linkIt();
    expect(ready.chats.map((c: any) => c.name)).toEqual(["Family", "Ana"]);
    expect([...stored.values()].sort()).toEqual([`${APP.id}:${APP.hash}`, SESSION].sort());
    const page = (await ask("GET", `/${ANA}?limit=1`)).body;
    expect([page.messages.length, page.more, page.messages[0].file.id]).toEqual([1, true, `${ANA}/2`]);
    expect((await ask("GET", `/${GROUP}`)).body.messages[0].from.name).toBe("Ana");
    const sent = await ask("POST", `/${ANA}/send`, { json: { text: "hi", key: key(1), re: 1 } });
    expect([sent.status, sent.body.message.text, sent.body.message.quote.text]).toEqual([200, "hi", "one"]);
    tg.arrives(msg(ANA, 9, "and?"), ANA);
    expect((await ask("POST", `/${ANA}/read`, { json: { upTo: 9 } })).body).toEqual({ unread: 0 });
    expect((await ask("DELETE", "/link?app=1")).body).toEqual({ step: "unlinked", app: false, ended: false });
    expect([stored.size, tg.signedOut]).toEqual([0, 1]);
  });

  test("pictures: the bytes with their own type, never guessed, never cached", async () => {
    tg.peers = tg.peers.map((p) => (p.id === ANA ? user(ANA, "Ana", { photo: { _: "userProfilePhoto", photoId: p.accessHash, dcId: 2 } }) : p));
    await linkIt();
    for (const path of [`/${ANA}/photo/2`, `/${ANA}/avatar?v=1`]) {
      const { res } = await ask("GET", path);
      expect(["content-type", "x-content-type-options", "cache-control"].map((h) => res.headers.get(h))).toEqual(["image/png", "nosniff", "no-store"]);
      expect(new Uint8Array(await res.arrayBuffer())).toEqual(PNG);
    }
    expect(refused(await ask("GET", `/${ANA}/photo/1`))).toEqual([404, "no-message"]);
  });
});

describe("refusals", () => {
  test("case 3: wrong numbers are 400", async () => {
    for (const json of [{}, { id: "1", hash: APP.hash }, { id: 1, hash: "x" }, []]) expect(refused(await ask("POST", "/link", { json }))).toEqual([400, "bad-request"]);
    expect(stored.size).toBe(0);
  });

  test("case 12: each refusal of a send has its status", async () => {
    const send = (id: number, json: object) => ask("POST", `/${id}/send`, { json });
    expect(refused(await send(ANA, { text: "x", key: key(1) }))).toEqual([409, "unlinked"]);
    await linkIt();
    expect(refused(await send(ANA, { text: " ", key: key(1) }))).toEqual([400, "empty"]);
    expect(refused(await send(ANA, { text: "x".repeat(CHAT_TEXT_MAX + 1), key: key(1) }))).toEqual([413, "too-long"]);
    expect(refused(await send(ANA, { text: "x".repeat(200_000), key: key(1) }))).toEqual([413, "too-long"]);
    expect(refused(await send(31337, { text: "x", key: key(1) }))).toEqual([404, "no-chat"]);
    expect(refused(await send(ANA, { text: "x", key: key(1), re: 77 }))).toEqual([404, "no-message"]);
    tg.next.send = [rpc("CHAT_WRITE_FORBIDDEN"), rpc("SOMETHING_NEW"), rpc("FLOOD_WAIT_%d", 60)];
    expect(refused(await send(ANA, { text: "x", key: key(1) }))).toEqual([403, "no-write"]);
    expect(refused(await send(ANA, { text: "x", key: key(1) }))).toEqual([502, "failed"]);
    const wait = await send(ANA, { text: "x", key: key(1) });
    expect([...refused(wait), wait.body.until > Date.now() + 50_000]).toEqual([429, "wait", true]);
  });

  test("no network is 503 offline", async () => {
    await linkIt();
    tg.down = true;
    expect(refused(await ask("GET", `/${ANA}`))).toEqual([503, "offline"]);
  });

  test("addresses and bodies that are no such thing", async () => {
    await linkIt();
    for (const path of ["/abc", "/1/nope", "/1/photo/x"]) expect((await ask("GET", path)).status).toBe(404);
    for (const q of ["before=x", "before=0", "limit=-1"]) expect(refused(await ask("GET", `/${ANA}?${q}`))).toEqual([400, "bad-request"]);
    expect(refused(await ask("POST", `/${ANA}/read`, { json: { upTo: "1" } }))).toEqual([400, "bad-request"]);
    expect(refused(await ask("POST", "/password", { json: { password: "x" } }))).toEqual([400, "bad-request"]);
    expect(refused(await ask("POST", "/password", { raw: "{" }))).toEqual([400, "bad-request"]);
  });

  test("a fault of ours is 500 without its words", async () => {
    ownChats.link = { ...ownChats.link, look: () => Promise.reject(new Error("Ana said one")) } as ChatsLink;
    const r = await ask("GET");
    expect([r.status, r.body.code, JSON.stringify(r.body).includes("Ana")]).toEqual([500, "failed", false]);
  });
});

describe("the frame", () => {
  test("case 13: a burst is one frame at once and one at its end; none before hello or after stop", async () => {
    const token = "t".repeat(64); // test-only
    const hub = createManagersHub({ readOnly: false, token }, PORT);
    const frames: string[] = [];
    const ws = {
      data: { deviceId: null, by: "loopback", keyboard: "loopback#test", hello: false, subs: new Set(), tsubs: new Set(), holders: new Map(), helloTimer: null },
      readyState: 1, send: (s: string) => frames.push(s), getBufferedAmount: () => 0, close: () => undefined, ping: () => undefined,
    } as unknown as ServerWebSocket<WsData>;
    const chats = () => frames.map((f) => JSON.parse(f)).filter((f) => f.type === "chats");
    hub.websocket.open!(ws);
    chatsChanged();
    expect(chats()).toEqual([]);
    await sleep(CHATS_FRAME_MS + 50);
    hub.websocket.message!(ws, JSON.stringify({ type: "hello", token }));
    for (let i = 0; i < 30; i++) chatsChanged();
    expect(chats()).toEqual([{ type: "chats" }]);
    await sleep(CHATS_FRAME_MS + 50);
    expect(chats()).toHaveLength(2);
    hub.stop();
    chatsChanged();
    await sleep(CHATS_FRAME_MS + 50);
    expect(chats()).toHaveLength(2);
  });
});

test("a promise the library forgets neither ends the server nor puts its words in the log", async () => {
  const run = async (guard: string) => {
    const script = `const m = await import("${ROOT}/src/chats/chats.mtcute.ts"); ${guard}
      setTimeout(() => void Promise.reject(new Error("Ana said one")), 5);
      setTimeout(() => { console.log("alive"); process.exit(0); }, 60);`;
    const p = Bun.spawn([process.execPath, "-e", script], { cwd: ROOT, stdout: "pipe", stderr: "pipe" });
    return Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text()]);
  };
  expect((await run(""))[1]).toContain("Ana said one"); // what Bun does without the guard
  const [out, err] = await run("m.guardProcess();");
  expect([out.trim(), err.trim()]).toEqual(["alive", "own chats: left unhandled: Error"]);
}, 20_000);
