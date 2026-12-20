import { afterEach, describe, expect, test } from "bun:test";
import { entryEnv } from "../src/claude/connection.env.ts";
import type { ConnEntry, ConnList } from "../src/claude/connections.types.ts";
import { routeEnv } from "../src/gateway/gateway.env.ts";
import { gateway, resetGateway, routed } from "../src/gateway/gateway.server.ts";

// The passthrough for an Anthropic-type connection with a model map, against a fake Anthropic-type upstream.

const TOKEN = "sk-zai-real-key-2222"; // test-only
const MAP = { opus: "glm-5", sonnet: "glm-4.7", haiku: "glm-4.5-air" };
const stops: (() => void)[] = [];
afterEach(() => {
  resetGateway();
  for (const s of stops.splice(0)) s();
});

interface Seen { path: string; search: string; headers: Headers; body: string }

function world(handler: (req: Request) => Response | Promise<Response>, entry: Partial<ConnEntry> = {}) {
  const seen: Seen[] = [];
  const up = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: async (req) => {
      const u = new URL(req.url);
      seen.push({ path: u.pathname, search: u.search, headers: req.headers, body: await req.clone().text() });
      return handler(req);
    },
  });
  stops.push(() => up.stop(true));
  const list: ConnList = {
    version: 2, mode: "auto", setAt: "x", source: "ui",
    entries: [{ id: "z1", name: "Z.ai", kind: "token", api: "anthropic", baseUrl: `http://127.0.0.1:${up.port}/api/anthropic/`, token: TOKEN, models: MAP, tokenSetAt: "x", ...entry }],
  };
  const g = gateway({ list: () => list });
  const call = (body: unknown, o: { path?: string; headers?: Record<string, string>; init?: RequestInit } = {}) =>
    fetch(`${g.url("z1")}${o.path ?? "/v1/messages?beta=true"}`, {
      method: "POST",
      headers: { authorization: `Bearer ${g.secret}`, "content-type": "application/json", "anthropic-version": "2023-06-01", "anthropic-beta": "claude-code-20250219,interleaved-thinking-2025-05-14", ...o.headers },
      body: typeof body === "string" ? body : JSON.stringify(body),
      ...o.init,
    });
  return { g, seen, list, call, port: up.port };
}

const ask = (extra: Record<string, unknown> = {}) => ({ model: "claude-opus-5-5", max_tokens: 100, thinking: { type: "enabled", budget_tokens: 2048 }, messages: [{ role: "user", content: "hi" }], ...extra });

describe("routing", () => {
  test("an Anthropic-type entry is routed only with a non-empty map; routeEnv then hides the real key", () => {
    const e: ConnEntry = { id: "z 1", name: "Z", kind: "token", baseUrl: "https://api.z.ai/api/anthropic", token: TOKEN, tokenSetAt: "x" };
    const base = { PATH: "/bin" };
    for (const plain of [e, { ...e, api: "anthropic" as const }, { ...e, models: {} }]) {
      expect(routed(plain)).toBe(false);
      expect(routeEnv(base, plain)).toEqual(entryEnv(base, plain));
    }
    const mapped = { ...e, models: MAP };
    expect(routed(mapped)).toBe(true);
    const env = routeEnv(base, mapped);
    const g = gateway();
    expect(env.ANTHROPIC_BASE_URL).toBe(`http://127.0.0.1:${g.port}/c/z%201`);
    expect(env.ANTHROPIC_AUTH_TOKEN).toBe(g.secret);
    expect(JSON.stringify(env)).not.toContain(TOKEN);
    expect(routed({ id: "l", name: "L", kind: "login", models: MAP, tokenSetAt: "x" })).toBe(false);
  });

  test("without the secret, or once the map is removed, nothing reaches the upstream", async () => {
    const w = world(() => Response.json({}));
    expect((await w.call(ask(), { headers: { authorization: "Bearer wrong" } })).status).toBe(401);
    expect((await w.call(ask(), { headers: { origin: "http://evil.example" } })).status).toBe(403);
    delete w.list.entries[0]!.models;
    const r = await w.call(ask());
    expect(r.status).toBe(404);
    expect(w.seen).toEqual([]);
  });
});

describe("passthrough", () => {
  test("rewrites only `model`; path, query, anthropic headers and the rest of the body go on; the real key replaces the secret", async () => {
    const reply = { id: "msg_1", type: "message", role: "assistant", model: "glm-5", content: [{ type: "text", text: "hey" }], stop_reason: "end_turn", usage: { input_tokens: 5, output_tokens: 1 } };
    const w = world(() => Response.json(reply, { headers: { "request-id": "req_1" } }));
    const r = await w.call(ask());
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual(reply);
    expect(r.headers.get("request-id")).toBe("req_1");
    const s = w.seen[0]!;
    expect([s.path, s.search]).toEqual(["/api/anthropic/v1/messages", "?beta=true"]);
    expect(JSON.parse(s.body)).toEqual({ ...ask(), model: "glm-5" });
    expect(s.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
    expect(s.headers.get("x-api-key")).toBeNull();
    expect(s.headers.get("anthropic-version")).toBe("2023-06-01");
    expect(s.headers.get("anthropic-beta")).toBe("claude-code-20250219,interleaved-thinking-2025-05-14");
    expect(s.headers.get("host")).toBe(`127.0.0.1:${w.port}`);
    expect(JSON.stringify([...s.headers])).not.toContain(w.g.secret);

    await w.call(ask({ model: "claude-haiku-4-5-20251001" }));
    await w.call(ask({ model: "claude-sonnet-4-6[1m]" }));
    expect(w.seen.slice(1).map((x) => JSON.parse(x.body).model)).toEqual(["glm-4.5-air", "glm-4.7"]);
  });

  test("an unmapped tier keeps the Claude name; count_tokens is forwarded with the mapped model", async () => {
    const w = world(() => Response.json({ input_tokens: 7 }), { models: { opus: "glm-5" } });
    await w.call(ask({ model: "claude-sonnet-4-6" }));
    expect(JSON.parse(w.seen[0]!.body).model).toBe("claude-sonnet-4-6");
    const c = await w.call({ model: "claude-opus-5-5", messages: [] }, { path: "/v1/messages/count_tokens?beta=true" });
    expect(await c.json()).toEqual({ input_tokens: 7 });
    expect([w.seen[1]!.path, JSON.parse(w.seen[1]!.body).model]).toEqual(["/api/anthropic/v1/messages/count_tokens", "glm-5"]);
  });

  test("only the top-level model string changes: large integers, spacing and nested model keys keep their bytes", async () => {
    const w = world(() => Response.json({}));
    const raw = '{ "metadata": {"model": "claude-opus-x", "n": 12345678901234567890},\n  "model" : "claude-opus-5-5", "max_tokens": 100, "x": "a\\"model\\": b" }';
    await w.call(raw);
    expect(w.seen[0]!.body).toBe(raw.replace('"model" : "claude-opus-5-5"', '"model" : "glm-5"'));
    const odd = '{"mod\\u0065l": "claude-haiku-4-5", "n": 1}'; // an escaped key: re-serialised, still mapped
    await w.call(odd);
    expect(JSON.parse(w.seen[1]!.body)).toEqual({ model: "glm-4.5-air", n: 1 });
  });

  test("a body that is not JSON, or has no string model, goes on byte for byte", async () => {
    const w = world(() => Response.json({ type: "error", error: { type: "invalid_request_error", message: "bad json" } }, { status: 400 }));
    for (const raw of ["{not json", '{"model": 5}', "[1, 2]"]) {
      const r = await w.call(raw);
      expect(r.status).toBe(400);
    }
    expect(w.seen.map((s) => s.body)).toEqual(["{not json", '{"model": 5}', "[1, 2]"]);
  });

  test("the client disconnecting after the stream started aborts the upstream stream", async () => {
    let cancelled = false;
    const w = world(() => {
      const body = new ReadableStream({
        start(c) { c.enqueue(new TextEncoder().encode('event: message_start\ndata: {"type":"message_start"}\n\n')); },
        cancel() { cancelled = true; },
      });
      return new Response(body, { headers: { "content-type": "text/event-stream" } });
    });
    const ac = new AbortController();
    const r = await w.call(ask({ stream: true }), { init: { signal: ac.signal } });
    const reader = r.body!.getReader();
    expect(new TextDecoder().decode((await reader.read()).value)).toContain("message_start");
    ac.abort();
    await reader.read().catch(() => null);
    for (let i = 0; i < 100 && !cancelled; i++) await Bun.sleep(10);
    expect(cancelled).toBe(true);
  });

  test("a stream comes back byte for byte", async () => {
    const sse = 'event: message_start\ndata: {"type":"message_start","message":{"model":"glm-5"}}\n\nevent: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"h\\u00e9"}}\n\nevent: message_stop\ndata: {"type":"message_stop"}\n\n';
    const w = world(() => {
      const bytes = new TextEncoder().encode(sse);
      const body = new ReadableStream({ start(c) { c.enqueue(bytes.slice(0, 40)); c.enqueue(bytes.slice(40)); c.close(); } });
      return new Response(body, { headers: { "content-type": "text/event-stream" } });
    });
    const r = await w.call(ask({ stream: true }));
    expect(r.headers.get("content-type")).toBe("text/event-stream");
    expect(await r.text()).toBe(sse);
  });

  test("the upstream status, headers and error body pass through unchanged", async () => {
    const cases: { status: number; body: string; headers: Record<string, string> }[] = [
      { status: 429, body: '{"type":"error","error":{"type":"rate_limit_error","message":"slow down"}}', headers: { "retry-after": "17" } },
      { status: 401, body: '{"type":"error","error":{"type":"authentication_error","message":"bad key"}}', headers: {} },
      { status: 529, body: '{"type":"error","error":{"type":"overloaded_error","message":"busy"}}', headers: {} },
    ];
    let i = 0;
    const w = world(() => {
      const c = cases[i++]!;
      return new Response(c.body, { status: c.status, headers: { "content-type": "application/json", ...c.headers } });
    });
    for (const c of cases) {
      const r = await w.call(ask());
      expect([r.status, await r.text()]).toEqual([c.status, c.body]);
      if (c.status === 429) expect(r.headers.get("retry-after")).toBe("17");
    }
  });

  test("a redirect is refused (the key never follows it) and an unreachable upstream answers 502 api_error", async () => {
    let hit = false;
    const other = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => ((hit = true), Response.json({})) });
    stops.push(() => other.stop(true));
    const w = world(() => Response.redirect(`http://127.0.0.1:${other.port}/v1/messages`, 307));
    const r = await w.call(ask());
    expect(r.status).toBe(502);
    expect(await r.json()).toMatchObject({ type: "error", error: { type: "api_error" } });
    expect(hit).toBe(false);
    w.list.entries[0]!.baseUrl = "http://127.0.0.1:1";
    expect((await w.call(ask())).status).toBe(502);
  });

  test("the client disconnecting aborts the upstream request", async () => {
    let upstreamAborted = false;
    let started!: () => void;
    const begun = new Promise<void>((r) => (started = r));
    const w = world((req) => {
      req.signal.addEventListener("abort", () => (upstreamAborted = true));
      started();
      return new Promise<Response>(() => {}); // never answers
    });
    const ac = new AbortController();
    const pending = w.call(ask({ stream: true }), { init: { signal: ac.signal } }).catch(() => null);
    await begun;
    ac.abort();
    await pending;
    for (let i = 0; i < 100 && !upstreamAborted; i++) await Bun.sleep(10);
    expect(upstreamAborted).toBe(true);
  });
});
