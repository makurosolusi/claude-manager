import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { authStatus, resetAuthCache, STATUS_TTL_MS, type StatusRun } from "../src/claude/claude.auth.ts";
import { cancelLogin, loginView, LoginRefused, resetLogin, signInUrl, startLogin, type LoginChild } from "../src/claude/claude.auth.login.ts";
import { saveConnection } from "../src/claude/connection.store.ts";
import { useTempHome } from "./test.home.ts";
import { scriptBin } from "./test.platform.ts";

useTempHome();
const EMAIL = "owner@example.test"; // test-only
const NOW = new Date("2026-12-03T10:00:00Z"); // test-only
beforeEach(() => {
  resetAuthCache();
  resetLogin();
});
afterEach(() => {
  cancelLogin();
});

const ran = (out: { code: number; stdout?: string } | Error) => {
  const calls: string[][] = [];
  const run: StatusRun = async (cmd) => {
    calls.push(cmd);
    if (out instanceof Error) throw out;
    return { code: out.code, stdout: out.stdout ?? "" };
  };
  return { calls, run };
};

describe("authStatus", () => {
  test("exit 0 is signed-in with the method only; exit 1 signed-out; another code unknown; ENOENT missing", async () => {
    const json = JSON.stringify({ loggedIn: true, authMethod: "claude.ai", email: EMAIL });
    const a = await authStatus({ run: ran({ code: 0, stdout: json }).run, now: () => NOW, bin: "claude" });
    expect(a).toEqual({ state: "signed-in", method: "claude.ai", checkedAt: NOW.toISOString() });
    expect(JSON.stringify(a)).not.toContain(EMAIL);
    resetAuthCache();
    expect(await authStatus({ run: ran({ code: 1 }).run })).toMatchObject({ state: "signed-out", method: null });
    resetAuthCache();
    expect(await authStatus({ run: ran({ code: 2 }).run })).toMatchObject({ state: "unknown" });
    resetAuthCache();
    expect(await authStatus({ run: ran(Object.assign(new Error("spawn"), { code: "ENOENT" })).run })).toMatchObject({ state: "missing" });
    // Not reused: once Claude Code is installed or located, the next read sees it.
    expect(await authStatus({ run: ran({ code: 1 }).run })).toMatchObject({ state: "signed-out" });
  });

  test("a real child that exits on its own is read by its exit code, not taken for a timeout", async () => {
    expect(await authStatus({ bin: "true" })).toMatchObject({ state: "signed-in" }); // `true auth status` exits 0
    resetAuthCache();
    expect(await authStatus({ bin: "false" })).toMatchObject({ state: "signed-out" }); // exits 1
  });

  test("asks `auth status` with the given binary and caches for 30 s", async () => {
    const r = ran({ code: 1 });
    await authStatus({ run: r.run, now: () => NOW, bin: "/x/claude" });
    await authStatus({ run: r.run, now: () => new Date(NOW.getTime() + STATUS_TTL_MS - 1) });
    expect(r.calls).toEqual([["/x/claude", "auth", "status"]]);
    await authStatus({ run: r.run, now: () => new Date(NOW.getTime() + STATUS_TTL_MS) });
    expect(r.calls).toHaveLength(2);
  });

  test("a custom connection answers `connection` without spawning", async () => {
    saveConnection({ mode: "custom", baseUrl: "https://proxy.example.test", token: "sk-test-secret-token-abcd" }, "none");
    const r = ran({ code: 0 });
    expect(await authStatus({ run: r.run })).toMatchObject({ state: "connection" });
    expect(r.calls).toEqual([]);
  });
});

/** A login child driven by the test: `say` writes stdout, `end` exits it. */
function fakeChild() {
  let out!: ReadableStreamDefaultController<Uint8Array>;
  let finish!: (code: number) => void;
  const stdout = new ReadableStream<Uint8Array>({ start: (c) => void (out = c) });
  const exited = new Promise<number>((res) => void (finish = res));
  const state = { killed: 0 };
  const child: LoginChild = { stdout, exited, kill: () => { state.killed++; finish(143); out.close(); } };
  return { child, state, say: (t: string) => out.enqueue(new TextEncoder().encode(t)), end: (code: number) => { finish(code); try { out.close(); } catch { /* already closed */ } } };
}
const until = async (ok: () => boolean) => {
  for (const end = Date.now() + 2000; !ok(); await Bun.sleep(5)) if (Date.now() > end) throw new Error("timed out");
};
const OSC = (url: string) => `Opening browser to sign in…\nIf the browser didn't open, visit:\n\x1b]8;;${url}\x1b\\${url}\x1b]8;;\x1b\\\nPaste code here if prompted > `;

describe("signInUrl", () => {
  test("reads an OSC-8 link on an allowed host and drops others", () => {
    expect(signInUrl(OSC("https://claude.ai/oauth/authorize?code=true&state=s"))).toBe("https://claude.ai/oauth/authorize?code=true&state=s");
    expect(signInUrl("visit https://console.anthropic.com/oauth")).toBe("https://console.anthropic.com/oauth");
    expect(signInUrl(OSC("https://evil.example/claude.ai"))).toBeNull();
    expect(signInUrl("http://claude.ai/x")).toBeNull();
    expect(signInUrl("no url here")).toBeNull();
    expect(signInUrl("docs https://evil.example/a then https://claude.ai/b")).toBe("https://claude.ai/b");
  });
});

describe("login lifecycle", () => {
  const start = (c: ReturnType<typeof fakeChild>, timeoutMs?: number) => startLogin({ spawn: () => c.child, bin: "claude", timeoutMs, env: {} });

  test("waiting with the URL, then done on exit 0 and the status cache dropped", async () => {
    const c = fakeChild();
    expect(start(c)).toEqual({ state: "waiting", url: null });
    c.say(OSC("https://claude.ai/oauth/authorize?x=1"));
    await until(() => loginView().url !== null);
    expect(loginView()).toEqual({ state: "waiting", url: "https://claude.ai/oauth/authorize?x=1" });
    await authStatus({ run: ran({ code: 1 }).run, now: () => NOW });
    c.end(0);
    await until(() => loginView().state === "done");
    const r = ran({ code: 0, stdout: JSON.stringify({ authMethod: "claude.ai", email: EMAIL }) });
    expect(await authStatus({ run: r.run, now: () => NOW })).toMatchObject({ state: "signed-in" });
    expect(JSON.stringify(loginView())).not.toContain(EMAIL);
  });

  test("a URL on another host and an e-mail in stdout never reach the view", async () => {
    const c = fakeChild();
    start(c);
    c.say(`signed in as ${EMAIL}\nvisit https://evil.example/x\n`);
    await Bun.sleep(30);
    expect(loginView()).toEqual({ state: "waiting", url: null });
    expect(JSON.stringify(loginView())).not.toContain(EMAIL);
    c.end(1);
  });

  test("a second start joins the waiting login without spawning", () => {
    const c = fakeChild();
    let spawned = 0;
    const spawn = () => (spawned++, c.child);
    startLogin({ spawn, bin: "claude", env: {} });
    expect(startLogin({ spawn, bin: "claude", env: {} })).toEqual({ state: "waiting", url: null });
    expect(spawned).toBe(1);
  });

  test("a non-zero exit fails with `exited`", async () => {
    const c = fakeChild();
    start(c);
    c.end(1);
    await until(() => loginView().state === "failed");
    expect(loginView()).toEqual({ state: "failed", url: null, reason: "exited" });
  });

  test("the timeout kills the child and fails with `timeout`", async () => {
    const c = fakeChild();
    start(c, 20);
    await until(() => loginView().state === "failed");
    expect(loginView()).toMatchObject({ state: "failed", reason: "timeout" });
    expect(c.state.killed).toBe(1);
  });

  test("cancel kills the child, ends `cancelled`, and is idempotent", async () => {
    const c = fakeChild();
    start(c);
    expect(cancelLogin()).toEqual({ state: "cancelled", url: null });
    expect(cancelLogin().state).toBe("cancelled");
    await Bun.sleep(20);
    expect(c.state.killed).toBe(1);
    expect(loginView().state).toBe("cancelled");
    expect(cancelLogin().state).toBe("cancelled");
  });

  test("refused for a custom connection and for a missing binary", () => {
    expect(() => startLogin({ spawn: () => { throw Object.assign(new Error("spawn"), { code: "ENOENT" }); }, bin: "nope", env: {} })).toThrow(LoginRefused);
    saveConnection({ mode: "custom", baseUrl: "https://proxy.example.test", token: "sk-test-secret-token-abcd" }, "none");
    let spawned = false;
    expect(() => startLogin({ spawn: () => (spawned = true, fakeChild().child) })).toThrow(/custom connection/);
    expect(spawned).toBe(false);
    expect(loginView().state).toBe("idle");
  });
});

describe("real login child", () => {
  test("cancel ends the child and clears the pending SIGKILL timer", async () => {
    const bin = await scriptBin(join(mkdtempSync(join(tmpdir(), "cm-login-")), "claude"), "await Bun.sleep(30_000);\n");
    const graceTimers: unknown[] = [];
    const cleared: unknown[] = [];
    const realSet = globalThis.setTimeout;
    const realClear = globalThis.clearTimeout;
    const set = spyOn(globalThis, "setTimeout").mockImplementation(((fn: () => void, ms?: number) => {
      const t = realSet(fn, ms);
      if (ms === 2000) graceTimers.push(t); // KILL_GRACE_MS
      return t;
    }) as never);
    const clear = spyOn(globalThis, "clearTimeout").mockImplementation(((t: never) => (cleared.push(t), realClear(t))) as never);
    try {
      startLogin({ bin, env: {} });
      cancelLogin();
      for (let i = 0; i < 50 && !cleared.some((t) => graceTimers.includes(t)); i++) await Bun.sleep(50);
      expect(graceTimers).toHaveLength(1);
      expect(cleared).toContain(graceTimers[0]);
    } finally {
      set.mockRestore();
      clear.mockRestore();
      rmSync(dirname(bin), { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); // Windows: the killed child may hold its exe briefly
    }
  }, 60_000); // Windows compiles the stub
});
