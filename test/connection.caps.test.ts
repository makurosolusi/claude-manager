import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { avoidWithoutVision, capKey, entryFacts, fileCapsStore, mappedModel, staticVision, visionFor, type CapsState, type CapsStore } from "../src/host/connection.caps.ts";
import { CAPS_RETRY_MS, metadataVision, probeVision, refreshCaps } from "../src/host/connection.caps.probe.ts";
import { readWork } from "../src/work/work.log.ts";
import { memPort, tokenEntry } from "./connection.port.fixture.ts";

// test-only: an in-memory caps store, and a fake fetch that answers the models list and the messages probe.
const memoryCaps = (caps: CapsState["caps"] = {}): CapsStore & { state: CapsState } => {
  const s = { state: { version: 1 as const, caps }, load: () => structuredClone(s.state), save: (n: CapsState) => void (s.state = structuredClone(n)) };
  return s;
};
const login = (id = "l") => ({ id, name: "Claude login", kind: "login" as const, tokenSetAt: "2026-12-01T00:00:00.000Z" });
const mapped = (id: string, token: string, model = `m-${id}`) => tokenEntry(id, token, { api: "anthropic", baseUrl: "http://proxy.invalid", models: { opus: model, sonnet: model, haiku: model } });

const json = (body: unknown, status = 200) => (async () => Response.json(body, { status })) as unknown as typeof fetch;
const modelList = (data: unknown[]) => json({ data });

describe("the caps store file", () => {
  const dirs: string[] = [];
  afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
  const dir = () => { const d = mkdtempSync(join(tmpdir(), "caps-")); dirs.push(d); return d; };

  test("a missing, corrupt, unreadable or wrongly shaped file reads empty; a round trip keeps the caps (0600, atomic)", () => {
    const d = dir();
    const path = join(d, "connection.caps.json");
    const store = fileCapsStore(path);
    expect(store.load()).toEqual({ version: 1, caps: {} });
    store.save({ version: 1, caps: { "a|fp|opus|m": { vision: false, at: 5 } } });
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(fileCapsStore(path).load()).toEqual({ version: 1, caps: { "a|fp|opus|m": { vision: false, at: 5 } } });
    for (const bad of ["{nope", "null", "[]", '{"caps":[]}', '{"caps":"x"}']) {
      writeFileSync(path, bad);
      expect(fileCapsStore(path).load()).toEqual({ version: 1, caps: {} });
    }
    const asDir = join(d, "dir.json");
    mkdirSync(asDir);
    expect(fileCapsStore(asDir).load()).toEqual({ version: 1, caps: {} }); // EISDIR: unreadable, still empty
  });
});

describe("static rule and stored caps", () => {
  test("login entries and the api.anthropic.com host are vision-capable with no call; other hosts are unknown", () => {
    expect(staticVision(login())).toBe(true);
    expect(staticVision(tokenEntry("a", "sk-a", { baseUrl: "https://api.anthropic.com/v1" }))).toBe(true);
    expect(staticVision(tokenEntry("a", "sk-a", { baseUrl: "https://api.deepseek.com/anthropic" }))).toBeNull();
    expect(staticVision(tokenEntry("a", "sk-a"))).toBeNull();
  });

  test("visionFor prefers the stored answer, then the static rule; mappedModel is the map's model or null", () => {
    const e = mapped("a", "sk-token-AA");
    const fp = "fp-AA";
    expect(mappedModel(e, "opus")).toBe("m-a");
    expect(mappedModel(tokenEntry("a", "sk-token-AA"), "opus")).toBeNull();
    const state = memoryCaps({ [capKey(e, fp, "opus", "m-a")]: { vision: false, at: 1 } });
    expect(visionFor(state.state, e, fp, "opus")).toBe(false);
    expect(visionFor(memoryCaps().state, login(), null, "opus")).toBe(true);
    expect(visionFor(memoryCaps().state, e, fp, "opus")).toBeNull(); // mapped, unknown = capable
  });

  test("avoidWithoutVision skips a no-vision entry only while another usable entry can read images", () => {
    const a = mapped("a", "sk-token-AA");
    const b = mapped("b", "sk-token-BB", "m-b");
    const port = memPort([a, b]);
    const now = new Date();
    const caps = memoryCaps({ [capKey(a, port.fp(a), "opus", "m-a")]: { vision: false, at: 1 } });
    expect(avoidWithoutVision(port, caps.state, "opus", now)).toEqual(["a"]);
    expect(entryFacts(b, port.fp(b), caps.state)).toEqual({ model: "m-b" }); // unknown vision is left out
    // every usable entry lacks vision: nothing avoided (the notice says images can't be read instead)
    const all = memoryCaps({ [capKey(a, port.fp(a), "opus", "m-a")]: { vision: false, at: 1 }, [capKey(b, port.fp(b), "opus", "m-b")]: { vision: false, at: 1 } });
    expect(avoidWithoutVision(port, all.state, "opus", now)).toBeUndefined();
    expect(entryFacts(b, port.fp(b), all.state)).toEqual({ model: "m-b", vision: false });
  });
});

describe("free models-list metadata", () => {
  test("input_modalities, capabilities.vision and a missing model", async () => {
    expect(await metadataVision("https://p.test", "k", "m", modelList([{ id: "m", input_modalities: ["text", "image"] }]))).toBe(true);
    expect(await metadataVision("https://p.test", "k", "m", modelList([{ id: "m", input_modalities: ["text"] }]))).toBe(false);
    expect(await metadataVision("https://p.test", "k", "m", modelList([{ id: "m", capabilities: { vision: true } }]))).toBe(true);
    expect(await metadataVision("https://p.test", "k", "m", modelList([{ id: "m", capabilities: { vision: false } }]))).toBe(false);
    expect(await metadataVision("https://p.test", "k", "m", modelList([{ id: "m", capabilities: { vision: { enabled: false } } }]))).toBe(false);
    expect(await metadataVision("https://p.test", "k", "m", modelList([{ id: "m", capabilities: { other: true } }]))).toBeNull();
    expect(await metadataVision("https://p.test", "k", "m", modelList([{ id: "x" }]))).toBeNull();
    expect(await metadataVision("https://p.test", "k", "m", json({ error: "no" }, 404))).toBeNull();
  });
});

describe("the tiny image probe", () => {
  test("red/merah is vision, anything else and a 400 are not; 429, 5xx and network errors are unknown", async () => {
    const ask = (body: { content?: { text?: string }[] }, status = 200) => (async () => Response.json(body, { status })) as unknown as typeof fetch;
    expect(await probeVision("https://p.test", "k", "m", ask({ content: [{ text: "The colour is red." }] }))).toBe(true);
    expect(await probeVision("https://p.test", "k", "m", ask({ content: [{ text: "merah" }] }))).toBe(true);
    expect(await probeVision("https://p.test", "k", "m", ask({ content: [{ text: "blue" }] }))).toBe(false);
    expect(await probeVision("https://p.test", "k", "m", ask({}, 400))).toBe(false);
    expect(await probeVision("https://p.test", "k", "m", ask({}, 429))).toBeNull();
    expect(await probeVision("https://p.test", "k", "m", ask({}, 503))).toBeNull();
    expect(await probeVision("https://p.test", "k", "m", (() => { throw new Error("net"); }) as unknown as typeof fetch)).toBeNull();
  });

  test("each probe is on the work log: 2xx and 400 are ok, everything else fails by category only", async () => {
    const logged = async (answer: () => Response) => {
      const before = new Set(readWork().map((i) => i.id));
      await probeVision("https://secret.test", "sk-secret", "m", (async () => answer()) as unknown as typeof fetch);
      const added = readWork().filter((i) => !before.has(i.id));
      expect(added).toHaveLength(1);
      expect(JSON.stringify(added)).not.toContain("secret");
      return added[0];
    };
    const base = { kind: "model", purpose: "vision_check", model: "m", costUsd: null };
    for (const status of [200, 400]) expect(await logged(() => Response.json({}, { status }))).toMatchObject({ ...base, state: "ok" });
    expect(await logged(() => Response.json({}, { status: 429 }))).toMatchObject({ ...base, state: "failed", why: "limit" });
    for (const status of [401, 403]) expect(await logged(() => Response.json({}, { status }))).toMatchObject({ state: "failed", why: "signin" });
    for (const status of [404, 503]) expect(await logged(() => Response.json({}, { status }))).toMatchObject({ state: "failed", why: "other" });
    expect(await logged(() => { throw new Error("https://secret.test sk-secret"); })).toMatchObject({ state: "failed", why: "other" });
  });

  test("the probe is one tiny image, max_tokens 5, to the entry's /v1/messages", async () => {
    let seen: { url: string; body: Record<string, unknown> } | null = null;
    const f = (async (input: string | URL | Request, init?: RequestInit) => {
      seen = { url: String(input), body: JSON.parse(String(init!.body)) };
      return Response.json({ content: [{ text: "red" }] });
    }) as unknown as typeof fetch;
    await probeVision("https://p.test/v1", "k", "deepseek-chat", f);
    expect(seen!.url).toBe("https://p.test/v1/messages");
    expect(seen!.body.model).toBe("deepseek-chat");
    expect(seen!.body.max_tokens).toBe(5);
    expect((seen!.body.messages as { content: unknown[] }[])[0]!.content).toContainEqual(expect.objectContaining({ type: "image" }));
  });
});

describe("refreshCaps (one probe per entry and tier per token/map change)", () => {
  const e = () => tokenEntry("a", "sk-token-AA", { api: "anthropic", baseUrl: "http://proxy.invalid", models: { opus: "m-a" } }); // opus only: one probe
  const cap = (port: ReturnType<typeof memPort>) => capKey(e(), port.fp(e()), "opus", "m-a");

  test("metadata first, else the probe; static entries and entries without a map are never called", async () => {
    const calls: string[] = [];
    const f = (async (input: string | URL | Request) => {
      calls.push(String(input));
      if (String(input).endsWith("/v1/models")) return Response.json({ data: [{ id: "m-a" }] });
      return Response.json({}, { status: 400 }); // no metadata for the model: the probe says no vision
    }) as unknown as typeof fetch;
    const port = memPort([e(), login()]);
    const store = memoryCaps();
    await refreshCaps(port, store, { fetch: f, now: () => 10 });
    expect(store.state.caps[cap(port)]).toEqual({ vision: false, at: 10 });
    expect(calls).toEqual(["http://proxy.invalid/v1/models", "http://proxy.invalid/v1/messages"]); // the login entry: nothing
    const again = calls.length;
    await refreshCaps(port, store, { fetch: f, now: () => 10 + 60_000 }); // a known answer: never probed in a loop
    expect(calls.length).toBe(again);
  });

  test("a hung probe is bounded by the timeout and a second pass does not re-enter while it runs", async () => {
    let calls = 0;
    const hung = (() => {
      calls++;
      return new Promise<Response>(() => undefined); // never answers, ignores AbortSignal
    }) as unknown as typeof fetch;
    const port = memPort([e()]);
    const store = memoryCaps();
    const first = refreshCaps(port, store, { fetch: hung, now: () => 10, timeoutMs: 25 });
    await refreshCaps(port, store, { fetch: hung, now: () => 10, timeoutMs: 25 }); // a recheck ok while the first is stuck
    expect(calls).toBe(1);
    await first;
    expect(store.state.caps[cap(port)]).toEqual({ vision: null, at: 10 }); // bounded: recorded unknown, not hung
    // the guard is released and the null answer holds until CAPS_RETRY_MS, then a working provider is probed again
    const ok = (async (input: string | URL | Request) =>
      String(input).endsWith("/v1/models") ? Response.json({ data: [{ id: "m-a" }] }) : Response.json({}, { status: 400 })) as unknown as typeof fetch;
    await refreshCaps(port, store, { fetch: ok, now: () => 10 + CAPS_RETRY_MS - 1, timeoutMs: 25 });
    expect(store.state.caps[cap(port)]).toEqual({ vision: null, at: 10 });
    await refreshCaps(port, store, { fetch: ok, now: () => 10 + CAPS_RETRY_MS + 1, timeoutMs: 25 });
    expect(store.state.caps[cap(port)]).toEqual({ vision: false, at: 10 + CAPS_RETRY_MS + 1 });
  });

  test("an inconclusive (null) answer is retried only after CAPS_RETRY_MS", async () => {
    let probes = 0;
    const f = (async (input: string | URL | Request) => {
      if (String(input).endsWith("/v1/models")) return Response.json({ data: [{ id: "m-a" }] });
      probes++;
      return Response.json({}, { status: 429 });
    }) as unknown as typeof fetch;
    const port = memPort([e()]);
    const store = memoryCaps();
    await refreshCaps(port, store, { fetch: f, now: () => 10 });
    expect(store.state.caps[cap(port)]).toEqual({ vision: null, at: 10 });
    await refreshCaps(port, store, { fetch: f, now: () => 10 + CAPS_RETRY_MS - 1 });
    expect(probes).toBe(1);
    await refreshCaps(port, store, { fetch: f, now: () => 10 + CAPS_RETRY_MS + 1 });
    expect(probes).toBe(2);
  });
});
