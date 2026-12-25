import { describe, expect, test } from "bun:test";
import type { ConnEntry, ConnUsage } from "../src/claude/connections.types.ts";
import { quotaWatch, type QuotaWatchDeps } from "../src/host/connection.quota.watch.ts";
import { memPort, tokenEntry } from "./connection.port.fixture.ts";

const MIN = 60_000;
const LIMIT = 4_000_000;
const KEY = "sk-test-watch-KEY-0001"; // test-only

function world(entries: ConnEntry[] = [tokenEntry("a", KEY)]) {
  const port = memPort(entries);
  const w = {
    port, clock: Date.parse("2026-12-25T03:00:00Z"), used: 0, status: 200, telegramAnswer: "sent", running: new Set(["a"]),
    calls: 0, sent: [] as string[], notices: new Map<string, string>(), backs: [] as string[], logs: [] as string[],
    /** Runs while the call is on its way. */
    during: undefined as (() => void) | undefined,
  };
  const fetch = (async () => {
    w.calls++;
    w.during?.();
    return new Response(JSON.stringify({ used: w.used, limit: LIMIT }), { status: w.status });
  }) as unknown as typeof globalThis.fetch;
  const deps: QuotaWatchDeps = {
    port, running: () => w.running, onBack: (e) => void w.backs.push(e.id), log: (l) => void w.logs.push(l), language: () => "id",
    notice: (code, message) => void (w.notices.has(code) || w.notices.set(code, message)),
    withdraw: (code) => void w.notices.delete(code),
    telegram: (title, body) => (w.sent.push(`${title}: ${body}`), w.telegramAnswer),
    fetch, parse: (b) => b as ConnUsage, now: () => w.clock,
  };
  let watch = quotaWatch(deps);
  return {
    w,
    restart: () => void (w.notices.clear(), (watch = quotaWatch(deps))),
    /** `min` minutes pass, then the minute tick. */
    async later(min: number, pct?: number) {
      w.clock += min * MIN;
      if (pct !== undefined) w.used = (LIMIT * pct) / 100;
      await watch.tick();
    },
  };
}

describe("warnings", () => {
  test("80% and 95% are told once each, on the dashboard and Telegram, also after a restart", async () => {
    const t = world();
    await t.later(0, 80);
    await t.later(5, 82);
    expect(t.w.sent).toEqual(["Kuota Claude hampir habis: Kuota A sudah 80% terpakai, sisa 800 rb token. Reset atau tambah kuotanya supaya chat tidak berhenti."]);
    expect([...t.w.notices.keys()]).toEqual(["quota:a"]);
    t.restart();
    await t.later(5, 83);
    expect(t.w.sent).toHaveLength(1);
    expect(t.w.notices.get("quota:a")).toContain("Kuota A");
    await t.later(5, 96);
    t.restart();
    await t.later(5, 97);
    expect(t.w.sent).toHaveLength(2);
    expect(t.w.sent[1]).toContain("sudah 96% terpakai");
    expect(JSON.stringify([t.w.sent, t.w.logs, [...t.w.notices]])).not.toContain(KEY);
  });

  test("a jump straight past 95 is one warning", async () => {
    const t = world();
    await t.later(0, 99);
    await t.later(5);
    expect(t.w.sent).toHaveLength(1);
  });

  test("the forecast is added once the speed is known", async () => {
    const t = world();
    await t.later(0, 50);
    await t.later(15, 65);
    await t.later(15, 80);
    expect(t.w.sent[0]).toContain("Perkiraan habis sekitar jam ");
  });

  test("a Telegram that refuses is tried again after ten minutes", async () => {
    const t = world();
    t.w.telegramAnswer = "refused";
    await t.later(0, 85);
    await t.later(5);
    expect(t.w.sent).toHaveLength(1);
    t.w.telegramAnswer = "sent";
    await t.later(5);
    await t.later(5);
    expect(t.w.sent).toHaveLength(2);
  });

  test("a Telegram refused at 80% does not delay the 95% warning", async () => {
    const t = world();
    t.w.telegramAnswer = "refused";
    await t.later(0, 85);
    t.w.telegramAnswer = "sent";
    await t.later(1, 96);
    expect(t.w.sent).toHaveLength(2);
    expect(t.w.sent[1]).toContain("96%");
  });

  test("taking a warning back clears every notice of the group, also after a reorder", async () => {
    const [a, b] = [tokenEntry("a", KEY), tokenEntry("b", KEY)];
    const t = world([a, b]);
    await t.later(0, 85);
    t.w.port.entries = [b, a];
    await t.later(5, 85);
    await t.later(5, 10);
    expect([...t.w.notices.keys()]).toEqual([]);
  });

  test("a reset or a raise takes the notice back, and the next fill warns again", async () => {
    const t = world();
    await t.later(0, 85);
    await t.later(1, 76);
    expect(t.w.notices.size).toBe(1); // within the 5 points: no flapping
    await t.later(1, 10);
    expect(t.w.notices.size).toBe(0);
    await t.later(5, 81);
    expect(t.w.sent).toHaveLength(2);
  });

  test("pause, removal and a new token take the notice back", async () => {
    for (const change of ["pause", "remove", "token"] as const) {
      const t = world();
      await t.later(0, 85);
      if (change === "pause") t.w.port.entries = [tokenEntry("a", KEY, { paused: true })];
      else if (change === "remove") t.w.port.entries = [];
      else t.w.port.replaceToken("a", "sk-test-watch-KEY-0002");
      t.w.status = 404;
      await t.later(1);
      expect(t.w.notices.size).toBe(0);
    }
  });

  test("numbers of an entry changed while they were asked for are dropped", async () => {
    for (const change of ["token", "route", "pause", "remove"] as const) {
      const t = world();
      t.w.during = () => {
        if (change === "token") t.w.port.replaceToken("a", "sk-test-watch-KEY-0002");
        else if (change === "route") t.w.port.entries = [tokenEntry("a", KEY, { baseUrl: "http://other.invalid" })];
        else t.w.port.entries = change === "pause" ? [tokenEntry("a", KEY, { paused: true })] : [];
      };
      await t.later(0, 85);
      expect([change, t.w.sent.length, t.w.notices.size, t.w.port.kept.size]).toEqual([change, 0, 0, 0]);
    }
  });

  test("two entries on one token and route are asked and warned once", async () => {
    const t = world([tokenEntry("a", KEY), tokenEntry("b", KEY, { baseUrl: "http://proxy.invalid/v1" })]);
    t.w.running = new Set(["b"]);
    await t.later(0, 85);
    expect([t.w.calls, t.w.sent.length, t.w.notices.size]).toEqual([1, 1, 1]);
  });
});

describe("when it asks", () => {
  test("never for an idle, paused or OpenAI-type connection", async () => {
    const idle = world();
    idle.w.running = new Set();
    await idle.later(0, 90);
    const paused = world([tokenEntry("a", KEY, { paused: true })]);
    await paused.later(0, 90);
    const openai = world([tokenEntry("a", KEY, { api: "openai" })]);
    await openai.later(0, 90);
    expect([idle.w.calls, paused.w.calls, openai.w.calls]).toEqual([0, 0, 0]);
  });

  test("every five minutes, every minute from 70%", async () => {
    const t = world();
    await t.later(0, 10);
    for (let i = 0; i < 4; i++) await t.later(1);
    expect(t.w.calls).toBe(1);
    await t.later(1, 75);
    expect(t.w.calls).toBe(2);
    await t.later(1);
    expect(t.w.calls).toBe(3);
  });

  test("an address without a usage page is silent and asked again after six hours or on a new token", async () => {
    const t = world();
    t.w.status = 404;
    await t.later(0, 99);
    await t.later(60);
    expect([t.w.calls, t.w.sent.length, t.w.notices.size]).toEqual([1, 0, 0]);
    expect(t.w.port.quotaKept(t.w.port.entries[0]!)).toBeNull();
    t.w.port.replaceToken("a", "sk-test-watch-KEY-0002");
    await t.later(1);
    await t.later(360);
    expect(t.w.calls).toBe(3);
  });

  test("a network error is tried again at the next normal turn", async () => {
    const t = world();
    t.w.status = 500;
    await t.later(0);
    await t.later(1);
    await t.later(4);
    expect(t.w.calls).toBe(2);
  });
});

describe("the used-up mark", () => {
  const mark = (t: ReturnType<typeof world>) => t.w.port.mark(t.w.port.entries[0]!, { kind: "rate_limit", quota: true, resetsAt: new Date(t.w.clock + 3_600_000).toISOString() }, new Date(t.w.clock));

  test("ends as soon as a tenth is left, and waiting chats go", async () => {
    const t = world();
    t.w.running = new Set();
    mark(t);
    await t.later(1, 40);
    expect(t.w.backs).toEqual(["a"]);
    expect(t.w.port.health(t.w.port.entries[0]!, new Date(t.w.clock)).status).toBe("ok");
  });

  test("is held past the claimed reset while the quota is empty, and tells no second story", async () => {
    const t = world();
    t.w.running = new Set();
    mark(t);
    for (let i = 0; i < 20; i++) await t.later(5, 100);
    expect(t.w.port.health(t.w.port.entries[0]!, new Date(t.w.clock)).status).toBe("exhausted");
    expect([t.w.sent.length, t.w.backs.length, t.w.calls]).toEqual([0, 0, 20]);
  });
});
