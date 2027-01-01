import { describe, expect, test } from "bun:test";
import type { ConnEntry } from "../src/claude/connections.types.ts";
import { quotaWatch, type QuotaWatchDeps } from "../src/host/connection.quota.watch.ts";
import { memPort, tokenEntry } from "./connection.port.fixture.ts";

const MIN = 60_000;
const LIMIT = 4_000_000;
const KEY = "sk-test-watch-KEY-0001"; // test-only

function world(entries: ConnEntry[] = [tokenEntry("a", KEY)]) {
  const port = memPort(entries);
  const w = {
    port, clock: Date.parse("2026-12-25T03:00:00Z"), used: 0, status: 200, telegramAnswer: "sent", running: new Set(["a"]),
    calls: 0, limit: LIMIT as number | "unlimited", upstream: null as null | { five_hour: unknown; seven_day: unknown }, sent: [] as string[], notices: new Map<string, string>(), backs: [] as string[], logs: [] as string[],
    /** Runs while the call is on its way. */
    during: undefined as (() => void) | undefined,
    /** The proxy answers only once this resolves. */
    gate: undefined as Promise<void> | undefined,
    /** Every notice call and withdraw, in order. */
    noticeLog: [] as string[],
  };
  const fetch = (async () => {
    w.calls++;
    w.during?.();
    await w.gate;
    const remaining = w.limit === "unlimited" ? "unlimited" : Math.max(0, w.limit - w.used);
    return new Response(JSON.stringify({ used: w.used, limit: w.limit, remaining, upstream: w.upstream }), { status: w.status });
  }) as unknown as typeof globalThis.fetch;
  const deps: QuotaWatchDeps = {
    port, running: () => w.running, onBack: (e) => void w.backs.push(e.id), log: (l) => void w.logs.push(l), language: () => "id",
    notice: (code, message) => void (w.noticeLog.push(`raise ${code}`), w.notices.has(code) || w.notices.set(code, message)),
    withdraw: (code) => void (w.noticeLog.push(`withdraw ${code}`), w.notices.delete(code)),
    telegram: (title, body) => (w.sent.push(`${title}: ${body}`), w.telegramAnswer),
    fetch, now: () => w.clock,
  };
  let watch = quotaWatch(deps);
  return {
    w,
    restart: () => void (w.notices.clear(), (watch = quotaWatch(deps))),
    look: (e: ConnEntry = port.entries[0]!) => watch.look(e),
    tick: () => watch.tick(),
    kept: () => port.quotaKept(port.entries[0]!),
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

describe("the central account", () => {
  const RESET = "2026-12-25T07:20:00.000Z";
  const WEEK = "2026-12-28T02:00:00.000Z";
  const up = (five: number | null, seven: number | null = null, fiveReset: string | null = RESET) => ({
    five_hour: five === null ? null : { utilization: five, resets_at: fiveReset },
    seven_day: seven === null ? null : { utilization: seven, resets_at: WEEK },
  });
  const at = (iso: string) => `${String(new Date(iso).getHours()).padStart(2, "0")}:${String(new Date(iso).getMinutes()).padStart(2, "0")}`;
  const CODE = "central:http://proxy.invalid";

  test("told once at 80% and once at 95%, also without a token quota, and it marks nothing", async () => {
    const t = world();
    t.w.limit = "unlimited";
    t.w.upstream = up(82, 40);
    await t.later(0);
    await t.later(5);
    expect(t.w.sent).toEqual([`Akun Claude pusat hampir penuh: Akun Claude pusat yang dipakai A sudah 82% dari batas 5 jam. Batas itu pulih sekitar jam ${at(RESET)}. Kalau batasnya tercapai, chat lewat koneksi ini bisa berhenti walau kuota Anda masih ada.`]);
    expect([...t.w.notices.keys()]).toEqual([CODE]);
    t.w.upstream = up(96, 40);
    await t.later(5);
    await t.later(5);
    expect(t.w.sent).toHaveLength(2);
    expect(t.w.sent[1]).toContain("96%");
    expect([t.w.port.marks.length, t.w.backs.length, t.w.port.kept.size]).toEqual([0, 0, 0]);
  });

  test("both windows at once are one message, the 7 day one with its day", async () => {
    const t = world();
    t.w.upstream = up(81, 96);
    await t.later(0);
    expect(t.w.sent).toHaveLength(1);
    expect(t.w.sent[0]).toContain("81% dari batas 5 jam dan 96% dari batas 7 hari");
    const day = new Date(WEEK).toLocaleDateString("id-ID", { weekday: "long", day: "numeric", month: "short" });
    expect(t.w.sent[0]).toContain(`Batas 7 hari pulih sekitar ${day} jam ${at(WEEK)}.`);
    expect(t.w.notices.size).toBe(1);
  });

  test("a percentage is not a fraction, and a passed or missing reset time is not said", async () => {
    const t = world();
    t.w.upstream = up(0.9);
    await t.later(0);
    expect(t.w.sent).toEqual([]);
    t.w.upstream = up(85, null, "2026-12-25T01:00:00.000Z");
    await t.later(5);
    expect(t.w.sent).toHaveLength(1);
    expect(t.w.sent[0]).not.toContain("pulih");
  });

  test("two tokens on one route are warned once; the same token on another route apart", async () => {
    const t = world([tokenEntry("a", KEY), tokenEntry("b", "sk-test-watch-KEY-0002", { baseUrl: "http://proxy.invalid/v1" }), tokenEntry("c", KEY, { baseUrl: "http://other.invalid" })]);
    t.w.running = new Set(["a", "b"]);
    t.w.upstream = up(85);
    await t.later(0);
    await t.later(5);
    expect([t.w.sent.length, t.w.notices.size]).toEqual([1, 1]);
    expect(t.w.sent[0]).toContain("dipakai A dan B");
    t.w.running = new Set(["c"]);
    await t.later(5);
    expect([t.w.sent.length, t.w.notices.size]).toEqual([2, 2]);
  });

  test("unknown keeps what was warned; a restart raises the notice again without a second message", async () => {
    const t = world();
    t.w.upstream = up(85);
    await t.later(0);
    for (const upstream of [null, up(null)]) {
      t.w.upstream = upstream;
      await t.later(5);
    }
    expect(t.w.port.central.get("http://proxy.invalid")!.fiveHour).toMatchObject({ pct: 85, warned: 80 });
    t.restart();
    t.w.upstream = up(86);
    await t.later(5);
    expect([t.w.sent.length, t.w.notices.get(CODE)!.includes("85%") || t.w.notices.get(CODE)!.includes("86%")]).toEqual([1, true]);
  });

  test("going back and forth around 80 keeps the one notice as it is", async () => {
    const t = world();
    t.w.upstream = up(80);
    await t.later(0);
    const first = [...t.w.noticeLog];
    for (const pct of [79, 80, 79, 81]) {
      t.w.upstream = up(pct);
      await t.later(5);
    }
    expect(t.w.noticeLog).toEqual(first);
    expect(first.filter((l) => l.startsWith("raise"))).toEqual([`raise ${CODE}`]);
    expect([t.w.calls, t.w.sent.length, t.w.notices.size]).toEqual([5, 1, 1]);
  });

  test("taken back more than 5 points under, then warned again on the next fill", async () => {
    const t = world();
    t.w.upstream = up(85);
    await t.later(0);
    t.w.upstream = up(76);
    await t.later(1);
    expect(t.w.notices.size).toBe(1);
    t.w.upstream = up(50);
    await t.later(5);
    expect(t.w.notices.size).toBe(0);
    t.w.upstream = up(81);
    await t.later(5);
    expect(t.w.sent).toHaveLength(2);
  });

  test("taken back once the window has reset, also with no new reading; the new window warns anew", async () => {
    const t = world();
    t.w.upstream = up(85);
    await t.later(0);
    t.w.running = new Set();
    await t.later(5 * 60);
    expect([t.w.notices.size, t.w.sent.length]).toEqual([0, 1]);
    t.w.running = new Set(["a"]);
    t.w.upstream = up(90, null, "2026-12-25T13:00:00.000Z");
    await t.later(5);
    expect([t.w.notices.size, t.w.sent.length]).toEqual([1, 2]);
  });

  test("pausing or removing the last connection of the route withdraws it", async () => {
    for (const entries of [[tokenEntry("a", KEY, { paused: true })], []]) {
      const t = world();
      t.w.upstream = up(85);
      await t.later(0);
      t.w.port.entries = entries;
      await t.later(1);
      expect(t.w.notices.size).toBe(0);
    }
  });

  test("a Telegram that refuses is tried again after ten minutes", async () => {
    const t = world();
    t.w.upstream = up(85);
    t.w.telegramAnswer = "refused";
    await t.later(0);
    await t.later(5);
    expect(t.w.sent).toHaveLength(1);
    t.w.telegramAnswer = "sent";
    await t.later(5);
    await t.later(5);
    expect(t.w.sent).toHaveLength(2);
  });

  test("403 is asked again after 30 minutes, 401 after six hours, 429 at the next turn and never marks", async () => {
    for (const [status, calls] of [[403, 2], [401, 1], [429, 2]] as const) {
      const t = world();
      t.w.status = status;
      await t.later(0, 100);
      await t.later(29);
      const early = t.w.calls;
      if (status === 403) expect(early).toBe(1);
      await t.later(1);
      expect([status, t.w.calls >= calls, t.w.port.marks.length, t.w.sent.length]).toEqual([status, true, 0, 0]);
      if (status === 401) expect(t.w.calls).toBe(1);
    }
  });
});

describe("the same token on another base URL", () => {
  test("starts its own quota: the old readings and warning do not carry over", async () => {
    const t = world();
    await t.later(0, 85);
    t.w.port.entries = [tokenEntry("a", KEY, { baseUrl: "http://other.invalid" })];
    expect(t.w.port.quotaKept(t.w.port.entries[0]!)).toBeNull();
    await t.later(1, 85);
    expect([t.w.sent.length, t.w.notices.size]).toEqual([2, 1]);
  });

  test("unlimited takes the quota warning back", async () => {
    const t = world();
    await t.later(0, 85);
    t.w.limit = "unlimited";
    await t.later(5);
    expect([t.w.notices.size, t.w.port.kept.size]).toEqual([0, 0]);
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

describe("a live look", () => {
  const SEC = 1_000;

  test("asks with no chat running, and again only 12 s after the last ask", async () => {
    const t = world();
    t.w.running = new Set();
    t.w.used = 1_000;
    const first = t.w.clock;
    expect(await t.look()).toBe("quota");
    t.w.used = 2_000;
    t.w.clock += 5 * SEC;
    expect(await t.look()).toBe("quota");
    expect([t.w.calls, t.kept()!.used, Date.parse(t.kept()!.at)]).toEqual([1, 1_000, first]);
    t.w.clock += 8 * SEC;
    await t.look();
    expect([t.w.calls, t.kept()!.used]).toEqual([2, 2_000]);
  });

  test("two looks and a timer tick at once are one call", async () => {
    const t = world();
    let open!: () => void;
    t.w.gate = new Promise((done) => (open = done));
    const all = Promise.all([t.look(), t.look(), t.tick()]);
    open();
    expect((await all).slice(0, 2)).toEqual(["quota", "quota"]);
    expect(t.w.calls).toBe(1);
    await t.later(1); // the look moved the schedule, so the timer does not ask again
    expect(t.w.calls).toBe(1);
  });

  test("a proxy slower than a look keeps the old numbers, not 'no answer'; the call is applied when it arrives", async () => {
    const t = world();
    t.w.used = 1_000;
    await t.look();
    let open!: () => void;
    t.w.gate = new Promise((done) => (open = done));
    t.w.used = 2_000;
    t.w.clock += 13 * SEC;
    const start = Date.now();
    expect(await t.look()).toBe("quota");
    expect(Date.now() - start).toBeLessThan(3_000);
    expect(t.kept()!.used).toBe(1_000);
    open();
    await Bun.sleep(5);
    expect(await t.look()).toBe("quota");
    expect([t.w.calls, t.kept()!.used]).toEqual([2, 2_000]);
  });

  test("a 500 is late, keeps the old numbers and is left alone for 60 s", async () => {
    const t = world();
    t.w.used = 1_000;
    await t.look();
    t.w.status = 500;
    t.w.clock += 13 * SEC;
    expect(await t.look()).toBe("late");
    t.w.clock += 59 * SEC;
    expect(await t.look()).toBe("late");
    expect([t.w.calls, t.kept()!.used]).toEqual([2, 1_000]);
    t.w.clock += SEC;
    await t.look();
    expect(t.w.calls).toBe(3);
  });

  test("before any answer a proxy slower than a look is late", async () => {
    const t = world();
    t.w.gate = new Promise(() => undefined);
    expect(await t.look()).toBe("late");
  });

  test("a 404 or a web page within ten minutes of good numbers is a redeploy: late, asked again after a minute", async () => {
    const t = world();
    t.w.used = 1_000;
    await t.look();
    t.w.status = 404;
    for (const min of [1, 8]) {
      t.w.clock += min * MIN;
      expect(await t.look()).toBe("late");
    }
    t.w.status = 200;
    t.w.clock += MIN;
    t.w.used = 2_000;
    expect([await t.look(), t.kept()!.used, t.w.calls]).toEqual(["quota", 2_000, 4]);
    t.w.status = 404;
    t.w.clock += 10 * MIN;
    expect(await t.look()).toBe("untold");
    t.w.clock += 60 * MIN;
    await t.look();
    expect(t.w.calls).toBe(5);
  });

  test("404 is untold for 6 h, 403 is paused for 30 min", async () => {
    for (const [status, told, min] of [[404, "untold", 360], [403, "paused", 30]] as const) {
      const t = world();
      t.w.status = status;
      expect(await t.look()).toBe(told);
      t.w.clock += (min - 1) * MIN;
      expect([await t.look(), t.w.calls]).toEqual([told, 1]);
      t.w.clock += MIN;
      await t.look();
      expect(t.w.calls).toBe(2);
    }
  });

  test("a warning reached in a look is told once, not again by the timer", async () => {
    const t = world();
    t.w.used = (LIMIT * 85) / 100;
    await t.look();
    await t.later(5);
    await t.later(5);
    expect([t.w.sent.length, t.w.notices.size]).toEqual([1, 1]);
  });

  test("a used-up token with room again ends its mark and lets waiting chats go", async () => {
    const t = world();
    t.w.running = new Set();
    t.w.port.mark(t.w.port.entries[0]!, { kind: "rate_limit", quota: true, resetsAt: new Date(t.w.clock + 3_600_000).toISOString() }, new Date(t.w.clock));
    t.w.used = 1_000;
    expect(await t.look()).toBe("quota");
    expect(t.w.backs).toEqual(["a"]);
    expect(t.w.port.health(t.w.port.entries[0]!, new Date(t.w.clock)).status).toBe("ok");
  });

  test("unlimited and central-only answers are told apart; entries that never count are not asked", async () => {
    const free = world();
    free.w.limit = "unlimited";
    expect(await free.look()).toBe("unlimited");
    const central = world();
    central.w.used = -1; // no usable token count, only the central account
    central.w.upstream = { five_hour: { utilization: 10 }, seven_day: null };
    expect(await central.look()).toBe("untold");
    for (const [entry, told] of [
      [tokenEntry("a", KEY, { api: "openai" }), "untold"],
      [tokenEntry("a", KEY, { kind: "login", token: undefined, baseUrl: undefined }), "untold"],
      [tokenEntry("a", KEY, { paused: true }), "paused"],
    ] as const) {
      const t = world([entry]);
      expect([await t.look(), t.w.calls]).toEqual([told, 0]);
    }
  });
});
