import { describe, expect, test } from "bun:test";
import type { OutboxItem } from "../src/nodes/nodes.types.ts";
import { TELEGRAM_DEFAULTS } from "../src/telegram/telegram.config.ts";
import { createNotifier, NODE_REPORTS_PER_HOUR } from "../src/telegram/telegram.notify.ts";
import type { OutItem, TelegramSettings } from "../src/telegram/telegram.types.ts";

// Node reports relayed to Telegram: at most NODE_REPORTS_PER_HOUR per node and rolling hour, then one "N more" line an hour.

const HOUR = 3_600_000;
const item = (id: string, o: Partial<OutboxItem> = {}): OutboxItem => ({ id, v: 1, kind: "blocker", title: `t ${id}`, body: "", project: "shop", refs: [], createdAt: 1, rowid: 1, ...o }); // test-only

function notifier(settings: Partial<TelegramSettings> = {}) {
  let now = Date.parse("2026-12-14T10:00:00Z");
  const pushed: OutItem[] = [];
  const n = createNotifier({
    push: (i) => (pushed.push(i), true), issue: () => "nonce", settings: () => ({ ...TELEGRAM_DEFAULTS, ...settings }), afk: () => false,
    watching: () => false, nameOf: (id) => id, inQuiet: () => false, now: () => now,
  });
  return { n, pushed, at: (ms: number) => void (now += ms) };
}
const batch = (prefix: string, count: number) => Array.from({ length: count }, (_, i) => item(`${prefix}${i}`));

describe("node report relay limit", () => {
  test("past the hourly limit the rest are counted in one N more line, once an hour", () => {
    const { n, pushed, at } = notifier();
    n.onNodeReports("box", batch("a", NODE_REPORTS_PER_HOUR + 5));
    expect(pushed.filter((p) => p.dedupe?.startsWith("node:box:"))).toHaveLength(NODE_REPORTS_PER_HOUR);
    expect(pushed.at(-1)).toMatchObject({ kind: "summary", text: "[box · shop] 5 more report(s) this hour are not sent here; read them in the dashboard." });
    at(60_000);
    n.onNodeReports("box", batch("b", 3)); // still over: no second "more" line within the hour
    expect(pushed).toHaveLength(NODE_REPORTS_PER_HOUR + 1);
    at(HOUR);
    n.onNodeReports("box", batch("c", 2)); // the hour has rolled: sent again
    expect(pushed.slice(-2).map((p) => p.dedupe)).toEqual(["node:box:c0", "node:box:c1"]);
  });

  test("with a Central, stored news is not capped and what needs him has a cap of its own", () => {
    const pushed: OutItem[] = [];
    const n = createNotifier({
      push: (i) => (pushed.push(i), true), keeps: (i) => !i.why, hasCentral: () => true, issue: () => "n", settings: () => TELEGRAM_DEFAULTS, afk: () => false,
      watching: () => false, nameOf: (id) => id, inQuiet: () => false, now: () => Date.parse("2026-12-14T10:00:00Z"),
    });
    n.onNodeReports("box", batch("news", NODE_REPORTS_PER_HOUR + 5));
    n.onNodeReports("box", Array.from({ length: NODE_REPORTS_PER_HOUR + 2 }, (_, i) => item(`ask${i}`, { kind: "ask" })));
    expect(pushed.filter((p) => !p.why && p.dedupe?.startsWith("node:"))).toHaveLength(NODE_REPORTS_PER_HOUR + 5);
    expect(pushed.filter((p) => p.why === "ask" && p.dedupe?.startsWith("node:"))).toHaveLength(NODE_REPORTS_PER_HOUR);
    expect(pushed.at(-1)).toMatchObject({ text: expect.stringContaining("2 more report(s)"), why: "ask" }); // what is left out needs him: never bundled
  });

  test("news a node handed over is filed, never pushed; only what was stored is receipted", () => {
    const row = item("n", { kind: "progress", tg: "central", title: "wave 3 merged", body: "x".repeat(900) });
    const pushed: OutItem[] = [];
    const filed: OutItem[] = [];
    let stores = false;
    const n = createNotifier({
      push: (i) => (pushed.push(i), true), file: (i) => stores && (filed.push(i), true), issue: () => "n", settings: () => TELEGRAM_DEFAULTS, afk: () => false,
      watching: () => false, nameOf: (id) => id, inQuiet: () => false, now: () => Date.parse("2026-12-14T10:00:00Z"),
    });
    expect(n.onNodeReports("box", [row])).toEqual([]);
    stores = true;
    expect(n.onNodeReports("box", [row])).toEqual(["n"]);
    expect(pushed).toEqual([]);
    expect(filed).toHaveLength(1);
    expect(filed[0]).toMatchObject({ kind: "done", urgent: false, dedupe: "node:box:n" });
    expect(filed[0]!.why).toBeUndefined();
    expect(filed[0]!.text).toBe(`[box · shop, unverified] node box\nwave 3 merged\n${"x".repeat(900)}`);
  });

  test("the limit is per node", () => {
    const { n, pushed } = notifier();
    n.onNodeReports("box", batch("a", NODE_REPORTS_PER_HOUR));
    n.onNodeReports("lab", batch("a", 2));
    expect(pushed.filter((p) => p.dedupe?.startsWith("node:lab:"))).toHaveLength(2);
    expect(pushed.some((p) => p.text.includes("more report"))).toBe(false);
  });

  test("kinds map to the owner's kinds; urgent are approvals, questions and blockers; a kind turned off is dropped", () => {
    const { n, pushed } = notifier({ kinds: ["approvals", "questions", "failed"] });
    n.onNodeReports("box", [item("1", { kind: "approval" }), item("2", { kind: "ask" }), item("3", { kind: "alert" }), item("4", { kind: "done" }), item("5", { kind: "progress" })]);
    expect(pushed.map((p) => [p.kind, p.urgent])).toEqual([["approvals", true], ["questions", true], ["failed", false]]);
    expect(pushed.every((p) => !p.buttons && p.text.startsWith("[box · shop, unverified]"))).toBe(true);
  });
});
