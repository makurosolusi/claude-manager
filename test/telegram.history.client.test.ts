import { afterEach, describe, expect, test } from "bun:test";
import { SEND_TEXT_MAX } from "../src/telegram/telegram.send.ts";
import type { TgHistoryItem, TgHistoryPage } from "../src/telegram/telegram.verbs.types.ts";
import {
  atCap, chatRows, dayLabel, fetchPage, groupRuns, LIST_MAX, matchParts, mediaUrl, mergeMessages, nearBottom, NOTE_MAX, PAGE_LIMIT, RUN_GAP_MS, timeLabel, widgetMeta,
} from "../src/web/lib/telegram.history.client.ts";

// test-only fixtures: local-time stamps, so day boundaries hold in any time zone
const at = (y: number, mo: number, d: number, h = 12, mi = 0) => new Date(y, mo - 1, d, h, mi).toISOString();
const NOW = Date.parse(at(2026, 12, 19, 15));
const msg = (id: number, over: Partial<TgHistoryItem> = {}): TgHistoryItem => ({
  id, at: at(2026, 12, 19, 10, id), from: "owner", kind: "message", text: `text ${id}`, replyTo: null, media: null, buttons: [], forwarded: false, viaDashboard: false, status: "received", ...over,
});
const page = (over: Partial<TgHistoryPage> = {}): TgHistoryPage => ({ messages: [], more: false, queued: [], linked: true, bot: { name: "Bot", username: "bot" }, ...over });

describe("telegram history client helpers", () => {
  test("day labels: Today, Yesterday, then the local date (the year only when not this year)", () => {
    expect(dayLabel(at(2026, 12, 19, 0, 5), NOW)).toBe("Today");
    expect(dayLabel(at(2026, 12, 18, 23, 55), NOW)).toBe("Yesterday");
    expect(dayLabel(at(2026, 12, 1), NOW)).not.toMatch(/Today|Yesterday|2026/);
    expect(dayLabel(at(2025, 6, 1), NOW)).toContain("2025");
    expect(timeLabel(at(2026, 12, 19, 9, 5))).toBe("09:05");
  });

  test("runs: same sender within 5 min sit tight and only the last has the tail; a new day starts a new group", () => {
    const rows = [
      msg(1), msg(2, { at: at(2026, 12, 19, 10, 3) }), msg(3, { from: "bot", at: at(2026, 12, 19, 10, 4) }),
      msg(4, { from: "bot", at: new Date(Date.parse(at(2026, 12, 19, 10, 4)) + RUN_GAP_MS + 1).toISOString() }), msg(5, { at: at(2026, 12, 18, 9) }),
    ].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
    const days = groupRuns(rows, NOW);
    expect(days.map((d) => d.label)).toEqual(["Yesterday", "Today"]);
    const today = days[1]!.rows.map((r) => [r.msg.id, r.tight, r.tail]);
    expect(today).toEqual([[1, false, false], [2, true, true], [3, false, true], [4, false, true]]);
  });

  test("mediaUrl points at the kept copy and is null when nothing was kept", () => {
    expect(mediaUrl({ file: "12.jpg" })).toBe("/api/telegram/media/12.jpg");
    expect(mediaUrl({ file: null })).toBeNull();
  });

  test("nearBottom: within 300 px of the end", () => {
    expect(nearBottom({ scrollHeight: 2000, scrollTop: 1500, clientHeight: 400 })).toBe(true);
    expect(nearBottom({ scrollHeight: 2000, scrollTop: 1000, clientHeight: 400 })).toBe(false);
  });

  test("matchParts marks every match in any case and keeps the rest", () => {
    expect(matchParts("Deploy done, deploy again", "deploy")).toEqual([
      { text: "Deploy", hit: true }, { text: " done, ", hit: false }, { text: "deploy", hit: true }, { text: " again", hit: false },
    ]);
    expect(matchParts("plain", " ")).toEqual([{ text: "plain", hit: false }]);
  });

  test("merge keeps one copy per id, ascending, capped at the newest; atCap stops older pages before the cap", () => {
    expect(mergeMessages([msg(3), msg(1)], [msg(2), msg(3, { text: "new" })]).map((m) => [m.id, m.text])).toEqual([[1, "text 1"], [2, "text 2"], [3, "new"]]);
    expect(mergeMessages([], Array.from({ length: LIST_MAX + 5 }, (_, i) => msg(i))).length).toBe(LIST_MAX);
    expect(atCap(Array(LIST_MAX - PAGE_LIMIT))).toBe(false);
    expect(atCap(Array(LIST_MAX - PAGE_LIMIT + 1))).toBe(true);
  });

  test("queued outbox items follow the kept messages as bot rows; the widget line shows the newest", () => {
    const p = page({ messages: [msg(1)], queued: [{ id: "q7", at: at(2026, 12, 19, 14, 5), kind: "done", text: `Finished ${"x".repeat(60)}`, attempts: 1 }] });
    const rows = chatRows(p);
    expect(rows.map((r) => [r.id, r.from, r.status])).toEqual([[1, "owner", "received"], ["q7", "bot", "queued"]]);
    expect(widgetMeta(p)).toBe(`14:05 · Finished ${"x".repeat(30)}…`);
    expect(widgetMeta(page({ linked: false }))).toBe("Not linked");
    expect(widgetMeta(page({ messages: [msg(1, { text: "", media: { type: "photo", name: "", bytes: 1, file: null } })] }))).toBe("10:01 · Photo");
    expect(widgetMeta(null)).toBe("");
  });

  test("the composer limit is the server's", () => {
    expect(NOTE_MAX).toBe(SEND_TEXT_MAX);
  });
});

describe("fetchPage", () => {
  const real = globalThis.fetch;
  afterEach(() => { globalThis.fetch = real; });
  const answer = (body: unknown) => {
    const calls: string[] = [];
    globalThis.fetch = (async (url: string) => {
      calls.push(String(url));
      return Response.json(String(url) === "/api/session" ? { token: "t" } : body);
    }) as unknown as typeof fetch;
    return calls;
  };

  test("asks with the query and returns the page", async () => {
    const calls = answer(page({ messages: [msg(1)] }));
    expect((await fetchPage({ after: 4, limit: 50, q: "" })).messages).toHaveLength(1);
    expect(calls.at(-1)).toBe("/api/telegram/messages?after=4&limit=50");
  });

  test("a stopped host is an answer, not an error", async () => {
    answer({ hostDown: true, messages: [], queued: [], linked: false, bot: null, more: false });
    expect(await fetchPage({})).toMatchObject({ hostDown: true, linked: false, messages: [] });
  });
});
