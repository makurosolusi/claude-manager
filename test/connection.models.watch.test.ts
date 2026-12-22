import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ConnEntry } from "../src/claude/connections.types.ts";
import { CATALOG_KEY, fileWatchStore, MODELS_WATCH_INTERVAL_MS, modelsTick as watchTick, type WatchDeps, type WatchState, type WatchStore } from "../src/host/connection.models.watch.ts";
import type { ConnectionsPort } from "../src/host/connections.port.ts";
import type { ModelInfo } from "../src/models/models.catalog.ts";
import type { RefreshResult } from "../src/models/models.refresh.ts";

// No network: the catalog refresh is always a fake.
const idle = async (): Promise<RefreshResult> => ({ added: [], latestChanged: [], ran: false });
const modelsTick = (...a: [ConnectionsPort, WatchStore, (l: string, code: string) => void, number, WatchDeps?]) =>
  watchTick(a[0], a[1], a[2], a[3], { refresh: idle, ...a[4] });
const model = (id: string, family: ModelInfo["family"] = "opus"): ModelInfo => ({ id, family, display_name: null, created_at: null, lifecycle: "active", sources: ["openrouter"], first_seen: "x" });

const DAY = MODELS_WATCH_INTERVAL_MS;
let ids: string[] = [];
const server = Bun.serve({
  port: 0,
  fetch: () => Response.json({ object: "list", data: ids.map((id) => ({ id })) }),
});
const entry = (over: Partial<ConnEntry> = {}): ConnEntry => ({
  id: "c1", name: "openai", kind: "token", api: "openai", baseUrl: `http://localhost:${server.port}`, token: "sk-secret-token",
  models: { opus: "gpt-6.2-sol", sonnet: "gpt-5.5", haiku: "gpt-5.5-mini" }, tokenSetAt: "2026-01-01T00:00:00Z", ...over,
});
const setup = (entries: ConnEntry[]) => {
  const port = { list: () => ({ entries }) } as unknown as ConnectionsPort;
  let state: WatchState = {};
  const store: WatchStore = { read: () => state, write: (s) => (state = s) };
  const sent: string[] = [];
  return { port, store, sent, send: (l: string) => sent.push(l) };
};
const BASE = ["gpt-6.2-sol", "gpt-5.5", "gpt-5.5-mini"];

describe("modelsTick", () => {
  test("notifies a newer model once, never twice", async () => {
    const s = setup([entry()]);
    ids = [...BASE, "gpt-6.3-sol"];
    await modelsTick(s.port, s.store, s.send, 1);
    expect(s.sent).toEqual(["Penyedia openai punya model baru gpt-6.3-sol (lebih baru dari pilihan Bapak gpt-6.2-sol). Ganti di Settings › Claude kalau mau."]);
    await modelsTick(s.port, s.store, s.send, 1 + DAY);
    expect(s.sent).toHaveLength(1);
  });

  test("runs at most once a day", async () => {
    const s = setup([entry()]);
    ids = BASE;
    await modelsTick(s.port, s.store, s.send, 1);
    ids = [...BASE, "gpt-6.3-sol"];
    await modelsTick(s.port, s.store, s.send, 1000);
    expect(s.sent).toHaveLength(0);
    await modelsTick(s.port, s.store, s.send, 1 + DAY);
    expect(s.sent).toHaveLength(1);
  });

  test("a vanished model is told once until fixed, then again if it vanishes again", async () => {
    const s = setup([entry()]);
    ids = ["gpt-6.2-sol", "gpt-5.5-mini"];
    await modelsTick(s.port, s.store, s.send, 1);
    expect(s.sent).toEqual(["Model gpt-5.5 tidak ada lagi di openai; koneksi itu akan gagal untuk tugas biasa. Pilih model lain di Settings › Claude."]);
    await modelsTick(s.port, s.store, s.send, 1 + DAY);
    expect(s.sent).toHaveLength(1);
    ids = BASE;
    await modelsTick(s.port, s.store, s.send, 1 + 2 * DAY);
    ids = ["gpt-6.2-sol", "gpt-5.5-mini"];
    await modelsTick(s.port, s.store, s.send, 1 + 3 * DAY);
    expect(s.sent).toHaveLength(2);
  });

  test("skips entries without a map, login entries, and failed lists; never leaks the token", async () => {
    const s = setup([entry({ id: "a", models: undefined }), entry({ id: "b", kind: "login" }), entry({ id: "c", baseUrl: "http://localhost:1" })]);
    ids = [...BASE, "gpt-6.3-sol"];
    await modelsTick(s.port, s.store, s.send, 1);
    expect(s.sent).toHaveLength(0);
    const t = setup([entry()]);
    await modelsTick(t.port, t.store, t.send, 1);
    expect(JSON.stringify([t.sent, t.store.read()])).not.toContain("sk-secret-token");
  });

  test("handles an Anthropic-type entry", async () => {
    const e = entry({ api: "anthropic", name: "proxy", models: { opus: "claude-opus-4-1", sonnet: "claude-sonnet-4-1", haiku: "claude-haiku-4-1" } });
    const s = setup([e]);
    ids = ["claude-opus-4-1", "claude-opus-5", "claude-sonnet-4-1", "claude-haiku-4-1"];
    await modelsTick(s.port, s.store, s.send, 1);
    expect(s.sent[0]).toContain("claude-opus-5");
  });

  test("sends the notices only after the state was written; a failed write sends nothing", async () => {
    ids = [...BASE, "gpt-6.3-sol"];
    const s = setup([entry()]);
    const order: string[] = [];
    const store: WatchStore = { read: () => s.store.read(), write: (st) => (order.push("write"), s.store.write(st)) };
    await modelsTick(s.port, store, (l) => (order.push("send"), s.sent.push(l)), 1);
    expect(order).toEqual(["write", "send"]);
    const t = setup([entry()]);
    const bad: WatchStore = { read: () => ({}), write: () => { throw new Error("disk full"); } };
    await expect(modelsTick(t.port, bad, t.send, 1)).rejects.toThrow("disk full");
    expect(t.sent).toEqual([]);
  });
});

describe("modelsTick catalog notices", () => {
  const tiers = (auto: Partial<Record<"think" | "work" | "basic", string>>) => async () => ({
    tiers: { think: "claude-opus-5-5", work: "claude-sonnet-5", basic: "claude-haiku-5" }, auto,
  });
  const run = (s: ReturnType<typeof setup>, res: Partial<RefreshResult>, d: WatchDeps = {}, now = 1) =>
    modelsTick(s.port, s.store, s.send, now, { refresh: async () => ({ added: [], latestChanged: [], ran: true, ...res }), latest: () => ({ opus: "claude-opus-5-6" }), ...d });

  test("covers a login-only list: one line per new model and per tier, auto and pinned worded apart", async () => {
    const s = setup([entry({ id: "l", kind: "login", models: undefined, token: undefined, baseUrl: undefined })]);
    const moved = await run(s, { added: [model("claude-opus-5-6")], latestChanged: ["think", "work"] }, { tiers: tiers({ think: "claude-opus-5-5" }) });
    expect(moved).toEqual(["think", "work"]);
    expect(s.sent).toEqual([
      "Model baru: claude-opus-5-6.",
      "Think sekarang pakai claude-opus-5-6 (otomatis terbaru).",
    ]); // work has no latest id in the fake, so no line
    const p = setup([]);
    await run(p, { latestChanged: ["think"] }, { tiers: tiers({}) });
    expect(p.sent).toEqual(["Think masih claude-opus-5-5; ada claude-opus-5-6. Ganti di Settings › Models."]);
  });

  test("tells each model once: a second run with the same result sends nothing, state survives in the store", async () => {
    const s = setup([]);
    const res = { added: [model("claude-opus-5-6")], latestChanged: ["think" as const] };
    await run(s, res, { tiers: tiers({}) });
    expect(s.sent).toHaveLength(2);
    expect(s.store.read()[CATALOG_KEY]!.newTold).toEqual(["claude-opus-5-6@opus", "think:claude-opus-5-6@opus"]);
    await run(s, res, { tiers: tiers({}) }, 2);
    expect(s.sent).toHaveLength(2);
  });

  test("a new OpenAI or deepseek model gives one notice, told once", async () => {
    const s = setup([]);
    const res = { added: [model("gpt-5.6", "other"), model("deepseek-v4", "other")] };
    await run(s, res);
    await run(s, res, {}, 2);
    expect(s.sent).toEqual(["Model baru: gpt-5.6.", "Model baru: deepseek-v4."]);
  });

  test("sends codes unique per line, and nothing when the refresh did not run or threw", async () => {
    const codes: string[] = [];
    const s = setup([]);
    await modelsTick(s.port, s.store, (_l, c) => codes.push(c), 1, { refresh: async () => ({ added: [model("a"), model("b")], latestChanged: [], ran: true }) });
    expect(codes).toEqual(["model-new:a", "model-new:b"]);
    const t = setup([]);
    expect(await modelsTick(t.port, t.store, t.send, 1)).toEqual([]);
    expect(await modelsTick(t.port, t.store, t.send, 1, { refresh: async () => { throw new Error("boom"); } })).toEqual([]);
    expect(t.sent).toEqual([]);
  });
});

describe("the model watch store file", () => {
  const dirs: string[] = [];
  afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
  const dir = () => { const d = mkdtempSync(join(tmpdir(), "watch-")); dirs.push(d); return d; };

  test("writes atomically with mode 0600 in a new directory and reads the state back", () => {
    const d = join(dir(), "nested", "home");
    const store = fileWatchStore(d);
    const state: WatchState = { c1: { checkedAt: 5, newTold: ["gpt-6.3-sol"], goneTold: ["old"] } };
    store.write(state);
    const file = join(d, "connection.models.json");
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(store.read()).toEqual(state);
  });

  test("a missing, corrupt or wrongly shaped file reads as empty and never throws", () => {
    const store = fileWatchStore(dir());
    expect(store.read()).toEqual({});
    const d = dir();
    const f = join(d, "connection.models.json");
    for (const bad of ["{nope", "null", "[]", "42", '"text"']) {
      writeFileSync(f, bad);
      expect(fileWatchStore(d).read()).toEqual({});
    }
    writeFileSync(f, JSON.stringify({
      good: { checkedAt: 5, newTold: ["a"], goneTold: [] },
      badTime: { checkedAt: "x", newTold: [], goneTold: [] },
      badLists: { checkedAt: 5, newTold: [1], goneTold: [] },
      notObject: 7,
    }));
    expect(fileWatchStore(d).read()).toEqual({ good: { checkedAt: 5, newTold: ["a"], goneTold: [] } });
  });

  test("write refuses a path outside tmpdir under test (never touches the real home)", () => {
    expect(() => fileWatchStore("/etc").write({})).toThrow(/refusing to write/);
  });
});
