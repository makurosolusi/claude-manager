import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import type { ConnEntry } from "../src/claude/connections.types.ts";
import { MANAGERS_DEFAULTS } from "../src/config/config.managers.ts";
import { routeEnv } from "../src/gateway/gateway.env.ts";
import { gateway, resetGateway } from "../src/gateway/gateway.server.ts";
import { Approvals } from "../src/host/approvals.ts";
import { mapLine } from "../src/host/chat.events.ts";
import { ConnectionFailover } from "../src/host/connection.failover.ts";
import { ManagerRegistry } from "../src/host/manager.registry.ts";
import { memPort, tokenEntry } from "./connection.port.fixture.ts";
import { scene, T0 } from "./connection.scene.fixture.ts";
import { projectIn } from "./manager.registry.fixture.ts";
import { useTempHome } from "./test.home.ts";

// Failover through the local gateway: a stand-in `claude` (fixtures/fake-claude-proxy.ts, non-streamed requests only)
// calls the gateway with the local secret; the gateway calls a fake OpenAI-type upstream with the real key.

const ctx = useTempHome();
const FAKE = join(import.meta.dir, "fixtures", "fake-claude-proxy.ts");
const TOKENS = { dead: "sk-openai-rejected-DD", b: "sk-openai-good-BB", a: "sk-openai-limited-AA" }; // test-only
const MODELS = { opus: "big", sonnet: "mid", haiku: "small" };
const stops: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const s of stops.splice(0).reverse()) await s();
  resetGateway();
});

/** A fake OpenAI-type provider: 401 for `rejected` tokens, else a chat answer. Records the bearer token of each call. */
function upstream(rejected: string[]) {
  const auths: string[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (req) => {
      const token = (req.headers.get("authorization") ?? "").replace(/^Bearer /, "");
      auths.push(token);
      if (rejected.includes(token)) return Response.json({ error: { message: "bad key" } }, { status: 401 });
      return Response.json({ choices: [{ message: { content: "ok" }, finish_reason: "stop" }] });
    },
  });
  stops.push(() => server.stop(true));
  return { url: `http://127.0.0.1:${server.port}/v1`, auths };
}

const openai = (id: string, token: string, baseUrl: string): ConnEntry => tokenEntry(id, token, { api: "openai", baseUrl, models: MODELS });

describe("failover through the gateway", () => {
  test("an OpenAI-type entry whose provider answers 401 moves the chat to the next entry and is marked rejected", async () => {
    const up = upstream([TOKENS.dead]);
    const port = memPort([openai("a", TOKENS.dead, up.url), openai("b", TOKENS.b, up.url)]);
    port.env = routeEnv; // the file port's env: real routing through this process's gateway
    gateway({ list: () => port.list() });
    const store = join(ctx.home, "conv");
    mkdirSync(store, { recursive: true });
    const logs: string[] = [];
    let failover: ConnectionFailover | null = null;
    const reg = new ManagerRegistry({
      claudeBin: ["bun", FAKE], approvals: new Approvals({ timeoutMin: 0, audit: () => null }), settings: { ...MANAGERS_DEFAULTS },
      env: { PATH: process.env.PATH ?? "", FAKE_CONN_DIR: store, FAKE_CONN_REPLAY: "1" },
      onEvent: (e) => failover?.onEvent(e), loadSnapshot: () => null, save: () => undefined, state: { version: 1, managers: [], pins: {} },
      log: (l) => void logs.push(l), findTranscript: (sid) => (existsSync(join(store, `${sid}.json`)) ? join(store, `${sid}.json`) : null),
    });
    reg.useConnections(port);
    failover = new ConnectionFailover({ registry: reg, port, notify: (t) => void logs.push(t), log: (l) => void logs.push(l), announce: () => undefined, random: () => 0 });
    stops.push(() => reg.stopAll(), () => failover!.dispose());

    const m = await reg.start({ cwd: projectIn(ctx.home), prompt: "build the bridge" });
    const rec = () => reg.list().find((r) => r.id === m.id)!;
    for (const end = Date.now() + 8000; !(rec().lastTurnOk === true && up.auths.includes(TOKENS.b)); await Bun.sleep(20)) {
      if (Date.now() > end) throw new Error(`no good turn on B; log: ${logs.join(" | ")}`);
    }
    expect(rec().conn).toMatchObject({ id: "b", source: "list", api: "openai" });
    expect(port.marks).toEqual([{ id: "a", failure: { kind: "rejected" } }]);
    expect(port.current).toBe("b");
    expect(up.auths[0]).toBe(TOKENS.dead); // the provider saw the real keys, never the local secret
    expect(up.auths).not.toContain(gateway().secret);
    expect(JSON.stringify([logs, reg.list()])).not.toContain(TOKENS.b);

    expect(rec().conn).toMatchObject({ routed: true });
    const setB = (o: Partial<ConnEntry>) => (port.entries = port.entries.map((e) => (e.id === "b" ? { ...e, ...o } : e)));
    setB({ api: "anthropic" }); // the owner switches B's API type, keeping the map: still routed, but restarted onto the real type
    expect(reg.connStale(rec())).toBe(true);
    expect(await reg.applyConnections()).toEqual({ restarted: 1, pending: 0 });
    expect(rec().conn).toMatchObject({ id: "b", routed: true });
    expect(rec().conn!.api).toBeUndefined(); // a mapped Anthropic entry is not labelled "openai"
    expect(reg.connStale(rec())).toBe(false);
    setB({ models: undefined }); // no map: direct, off the gateway
    expect(reg.connStale(rec())).toBe(true);
    expect(reg.connStale({ ...rec(), conn: { ...rec().conn!, routed: false } })).toBe(false);
    setB({ models: MODELS }); // a map again: a direct child must move onto the gateway
    expect(reg.connStale({ ...rec(), conn: { ...rec().conn!, routed: false } })).toBe(true);

    // Stamps from before `routed` existed: an OpenAI one counts as routed, any other as direct.
    const { routed: _, ...old } = rec().conn!;
    setB({ api: "openai" });
    expect(reg.connStale({ ...rec(), conn: { ...old, api: "openai" } })).toBe(false);
    setB({ api: "anthropic" });
    expect(reg.connStale({ ...rec(), conn: { ...old } })).toBe(true); // was direct, now mapped: onto the gateway
    setB({ models: undefined });
    expect(reg.connStale({ ...rec(), conn: { ...old } })).toBe(false);
  });

  test("the owner's three entries: Default 429, deepseek 402 (both direct), then openai through the gateway answers", async () => {
    const direct = (status: number, words: string) => {
      const s = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response(words, { status }) });
      stops.push(() => s.stop(true));
      return `http://127.0.0.1:${s.port}`;
    };
    const up = upstream([]);
    const port = memPort([
      tokenEntry("default", TOKENS.a, { name: "Default", baseUrl: direct(429, "slow down") }),
      tokenEntry("deepseek", TOKENS.dead, { name: "deepseek", baseUrl: direct(402, "Insufficient Balance (request_id: 7c0f)") }),
      openai("openai", TOKENS.b, up.url),
    ]);
    port.env = routeEnv;
    gateway({ list: () => port.list() });
    const store = join(ctx.home, "conv3");
    mkdirSync(store, { recursive: true });
    const logs: string[] = [];
    const moves: (string | undefined)[][] = [];
    let failover: ConnectionFailover | null = null;
    const reg = new ManagerRegistry({
      claudeBin: ["bun", FAKE], approvals: new Approvals({ timeoutMin: 0, audit: () => null }), settings: { ...MANAGERS_DEFAULTS },
      env: { PATH: process.env.PATH ?? "", FAKE_CONN_DIR: store, FAKE_CONN_REPLAY: "1" },
      onEvent: (e) => failover?.onEvent(e), loadSnapshot: () => null, save: () => undefined, state: { version: 1, managers: [], pins: {} },
      log: (l) => void logs.push(l), findTranscript: (sid) => (existsSync(join(store, `${sid}.json`)) ? join(store, `${sid}.json`) : null),
    });
    reg.useConnections(port);
    failover = new ConnectionFailover({ registry: reg, port, notify: () => undefined, log: (l) => void logs.push(l), announce: (e) => void moves.push([e.from?.name, e.to?.name, e.cause]), random: () => 0 });
    stops.push(() => reg.stopAll(), () => failover!.dispose());
    const m = await reg.start({ cwd: projectIn(ctx.home), prompt: "build the bridge" });
    const rec = () => reg.list().find((r) => r.id === m.id)!;
    for (const until = Date.now() + 10_000; rec().lastTurnOk !== true && Date.now() < until; ) await Bun.sleep(20);
    expect(rec().conn).toMatchObject({ id: "openai", api: "openai", routed: true });
    expect(rec().lastTurnOk).toBe(true);
    expect(port.marks.map((k) => [k.id, k.failure.kind])).toEqual([["default", "rate_limit"], ["deepseek", "billing"]]);
    expect(moves).toEqual([["Default", "deepseek", "429"], ["deepseek", "OPENAI", "billing"]]);
    expect(up.auths).toEqual([TOKENS.b]); // one call: nothing ran twice
  }, 15_000);

  test("a 429 with retry-after reaches failover as rate_limit: the entry is exhausted until then", async () => {
    const limited = Bun.serve({
      hostname: "127.0.0.1", port: 0,
      fetch: () => Response.json({ error: { message: "slow down" } }, { status: 429, headers: { "retry-after": "120" } }),
    });
    stops.push(() => limited.stop(true));
    const port = memPort([openai("a", TOKENS.a, `http://127.0.0.1:${limited.port}/v1`), tokenEntry("b", TOKENS.b)]);
    gateway({ list: () => port.list() });
    const env = routeEnv({}, port.entries[0]!);
    const res = await fetch(`${env.ANTHROPIC_BASE_URL}/v1/messages`, {
      method: "POST", headers: { authorization: `Bearer ${env.ANTHROPIC_AUTH_TOKEN}` }, body: JSON.stringify({ model: "claude-sonnet-4-5", messages: [] }),
    });
    const body = (await res.json()) as { error: { type: string } };
    expect([res.status, body.error.type, res.headers.get("retry-after")]).toEqual([429, "rate_limit_error", "120"]);
    // What Claude Code reports for that answer after its first short retry, as the host maps it.
    const ev = mapLine({ type: "system", subtype: "api_retry", attempt: 2, max_retries: 10, retry_delay_ms: Number(res.headers.get("retry-after")) * 1000, error_status: res.status, error: body.error.type });
    const s = scene(port, 1);
    s.ev("m0", ev!);
    expect(port.marks).toEqual([{ id: "a", failure: { kind: "rate_limit", retryDelayMs: 120_000 } }]);
    expect(port.health(port.entries[0]!, new Date(T0))).toMatchObject({ status: "exhausted", until: new Date(T0 + 120_000).toISOString() });
  });
});
