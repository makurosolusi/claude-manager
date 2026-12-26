import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { resetAuthCache, type StatusRun } from "../src/claude/claude.auth.ts";
import { cancelLogin, resetLogin, type LoginChild } from "../src/claude/claude.auth.login.ts";
import { LOGIN_ENTRY, saveEntries, TOKEN_ENTRY } from "./connections.fixture.ts";
import { makeClaudeAuthModule } from "../src/server/claude.auth.api.ts";
import { BASE, PORT, RO, RW, TOKEN } from "./claude.fixture.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const db = new Database(":memory:");
const EMAIL = "owner@example.test"; // test-only
beforeEach(() => {
  resetAuthCache();
  resetLogin();
});
afterEach(() => cancelLogin());

function setup(status = { code: 1, stdout: JSON.stringify({ email: EMAIL }) }) {
  const spawned: string[][] = [];
  const kills = { n: 0 };
  const run: StatusRun = async () => status;
  const mod = makeClaudeAuthModule({
    status: { run, bin: "claude" },
    login: {
      env: {}, bin: "claude",
      spawn: (cmd): LoginChild => {
        spawned.push(cmd);
        return { stdout: null, exited: new Promise<number>(() => {}), kill: () => void kills.n++ };
      },
    },
  });
  return { mod, spawned, kills };
}
const post = (mod: ReturnType<typeof makeClaudeAuthModule>, path: string, o: { origin?: string | null; session?: typeof RW; headers?: Record<string, string> } = {}) =>
  mod.write(new Request(`${BASE}${path}`, {
    method: "POST",
    headers: { ...(o.origin === null ? {} : { origin: o.origin ?? BASE }), "x-cm-token": TOKEN, "content-type": "application/json", ...o.headers },
    body: "{}",
  }), db, path, o.session ?? RW, PORT);
const get = async (mod: ReturnType<typeof makeClaudeAuthModule>) => (await mod.read(db, new URL(`${BASE}/api/claude/auth`))) as Response;

describe("GET /api/claude/auth", () => {
  test("returns the view without the e-mail", async () => {
    const res = await get(setup().mod);
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(JSON.parse(text)).toMatchObject({ state: "signed-out", method: null, login: { state: "idle", url: null } });
    expect(text).not.toContain(EMAIL);
  });

  const viewWith = async (locked: boolean, code = 1) =>
    (await (await get(makeClaudeAuthModule({ status: { run: async () => ({ code, stdout: "{}" }), bin: "claude" }, locked: () => locked }))).json()) as Record<string, unknown>;

  test("signed out with only a login to answer with: no mayAnswer", async () => {
    saveEntries(LOGIN_ENTRY);
    expect(await viewWith(false)).not.toHaveProperty("mayAnswer");
  });

  test("an ssh session with a locked keychain cannot see the login: mayAnswer", async () => {
    expect(await viewWith(true)).toMatchObject({ state: "signed-out", mayAnswer: true });
  });

  test("a token connection beside the login entry: mayAnswer, and nothing else about the connection goes out", async () => {
    saveEntries(TOKEN_ENTRY, LOGIN_ENTRY);
    const v = await viewWith(false);
    expect(v).toMatchObject({ state: "signed-out", mayAnswer: true });
    expect(Object.keys(v).sort()).toEqual(["checkedAt", "login", "mayAnswer", "method", "state"]);
  });

  test("a paused token connection answers nothing: no mayAnswer", async () => {
    saveEntries({ ...TOKEN_ENTRY, paused: true }, LOGIN_ENTRY);
    expect(await viewWith(false)).not.toHaveProperty("mayAnswer");
  });

  test("other paths are not read", () => {
    expect(setup().mod.read(db, new URL(`${BASE}/api/claude/auth/login`))).toBeUndefined();
  });
});

describe("sign-in URL is local-only", () => {
  const URL_LINE = "https://claude.ai/oauth/authorize?code=abc\n"; // test-only
  const withUrl = () => {
    const out = new ReadableStream<Uint8Array>({ start: (c) => void c.enqueue(new TextEncoder().encode(URL_LINE)) });
    return makeClaudeAuthModule({
      status: { run: async () => ({ code: 1, stdout: "{}" }), bin: "claude" },
      login: { env: {}, bin: "claude", spawn: (): LoginChild => ({ stdout: out, exited: new Promise<number>(() => {}), kill() {} }) },
    });
  };
  const read = async (mod: ReturnType<typeof makeClaudeAuthModule>, origin?: string, host = `127.0.0.1:${PORT}`) =>
    (await ((await mod.read(db, new URL(`http://${host}/api/claude/auth`), new Request(`http://${host}/api/claude/auth`, { headers: origin ? { origin } : {} }), RW, PORT)) as Response).json()) as { login: { url: string | null } };

  test("GET gives the URL to loopback (no Origin, or a loopback Origin) and withholds it from a phone", async () => {
    const mod = withUrl();
    await post(mod, "/api/claude/auth/login");
    await Bun.sleep(20);
    expect((await read(mod)).login.url).toContain("claude.ai");
    expect((await read(mod, BASE)).login.url).toContain("claude.ai");
    expect((await read(mod, "https://phone.example.test", "phone.example.test")).login.url).toBeNull();
    expect((await read(mod, undefined, "phone.example.test")).login.url).toBeNull();
  });

  test("a paired phone cannot cancel the login", async () => {
    const s = setup();
    await post(s.mod, "/api/claude/auth/login");
    const phone = "https://phone.example.test";
    const res = await s.mod.write(new Request(`${BASE}/api/claude/auth/login/cancel`, {
      method: "POST", headers: { origin: phone, "x-cm-token": TOKEN, "content-type": "application/json" }, body: "{}",
    }), db, "/api/claude/auth/login/cancel", { ...RW, access: { hosts: [], origins: [phone] } as never }, PORT);
    expect([res.status, s.kills.n]).toEqual([403, 0]);
  });
});

describe("POST /api/claude/auth/login", () => {
  test("202 with a waiting view; a second POST joins it without a second spawn", async () => {
    const s = setup();
    const a = await post(s.mod, "/api/claude/auth/login");
    expect(a.status).toBe(202);
    expect(await a.json()).toMatchObject({ login: { state: "waiting" } });
    expect((await post(s.mod, "/api/claude/auth/login")).status).toBe(202);
    expect(s.spawned).toEqual([["claude", "auth", "login"]]);
  });

  test("a cross-site request and a missing token are 403 and spawn nothing", async () => {
    const s = setup();
    expect((await post(s.mod, "/api/claude/auth/login", { origin: "http://evil.example" })).status).toBe(403);
    expect((await post(s.mod, "/api/claude/auth/login", { origin: null })).status).toBe(403);
    expect((await post(s.mod, "/api/claude/auth/login", { headers: { "x-cm-token": "x".repeat(64) } })).status).toBe(403);
    expect((await post(s.mod, "/api/claude/auth/login", { session: RO })).status).toBe(403);
    expect(s.spawned).toEqual([]);
  });

  test("an allowed non-loopback origin (a paired phone) gets 403 local-only", async () => {
    const s = setup();
    const phone = "https://phone.example.test";
    const res = await s.mod.write(new Request(`${BASE}/api/claude/auth/login`, {
      method: "POST", headers: { origin: phone, "x-cm-token": TOKEN, "content-type": "application/json" }, body: "{}",
    }), db, "/api/claude/auth/login", { ...RW, access: { hosts: [], origins: [phone] } as never }, PORT);
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ code: "local-only" });
    expect(s.spawned).toEqual([]);
  });

  test("409 connection in custom mode and 409 claude-missing without the binary", async () => {
    const s = setup();
    saveEntries(TOKEN_ENTRY);
    const c = await post(s.mod, "/api/claude/auth/login");
    expect([c.status, (await c.json() as { code: string }).code]).toEqual([409, "connection"]);
    expect(s.spawned).toEqual([]);
    saveEntries(TOKEN_ENTRY, LOGIN_ENTRY); // a login entry set up in advance: sign-in applies while a token is current
    const missing = makeClaudeAuthModule({ login: { env: {}, bin: "nope", spawn: () => { throw Object.assign(new Error("x"), { code: "ENOENT" }); } } });
    const m = await post(missing, "/api/claude/auth/login");
    expect([m.status, (await m.json() as { code: string }).code]).toEqual([409, "claude-missing"]);
  });
});

describe("POST /api/claude/auth/login/cancel", () => {
  test("kills the login, answers cancelled, and is idempotent", async () => {
    const s = setup();
    await post(s.mod, "/api/claude/auth/login");
    const a = await post(s.mod, "/api/claude/auth/login/cancel");
    expect(a.status).toBe(200);
    expect(await a.json()).toMatchObject({ login: { state: "cancelled" } });
    expect((await post(s.mod, "/api/claude/auth/login/cancel")).status).toBe(200);
    expect(s.kills.n).toBe(1);
  });

  test("cross-site cancel is 403", async () => {
    expect((await post(setup().mod, "/api/claude/auth/login/cancel", { origin: "http://evil.example" })).status).toBe(403);
  });
});
