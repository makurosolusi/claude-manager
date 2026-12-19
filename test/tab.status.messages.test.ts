import { describe, expect, test } from "bun:test";
import type { ManagerRow } from "../src/server/managers.types.ts";
import { sleepingNow } from "../src/policy/policy.sleep.ts";
import { navLive } from "../src/web/lib/nav.live.ts";
import { tabState, tabStatus, titleFor } from "../src/web/lib/tab.status.ts";

// Friends' messages waiting for review: a badge on the Messages sidebar item and the tab's "needs you" state.

const NOW = Date.parse("2026-12-19T10:00:00Z");
const row = (id: string, status: string) => ({ id, status, createdAt: "2026-12-19T09:00:00Z", lastEventAt: "2026-12-19T09:59:00Z" }) as ManagerRow;

describe("tab", () => {
  test("waiting messages count toward needs (amber) and beat working; none leaves the state as before", () => {
    const working = [row("a", "working")];
    expect(tabState([], working, NOW)).toEqual({ working: 1, approvals: 0, questions: 0, errors: 0 });
    expect(tabState([], working, NOW, 0)).not.toHaveProperty("messages");
    const s = tabState([], working, NOW, 2);
    expect(s.messages).toBe(2);
    const status = tabStatus(s);
    expect(status).toEqual({ mode: "needs", count: 2, severity: "amber" });
    expect(titleFor(status, "claude-manager")).toBe("! Needs you · claude-manager");
    expect(tabStatus({ working: 0, approvals: 1, questions: 0, errors: 1, messages: 3 })).toEqual({ mode: "needs", count: 5, severity: "red" });
  });
});

describe("sidebar", () => {
  test("Messages shows how many wait, without the pulse; at zero it shows nothing", () => {
    const base = { managers: [], now: NOW, browser: 0, jobs: 0 };
    expect(navLive({ ...base, messages: 3 })["/messages"]).toEqual({ count: 3, word: "waiting", pulse: false });
    expect(navLive({ ...base, messages: 0 })).not.toHaveProperty("/messages");
    expect(navLive(base)).not.toHaveProperty("/messages");
  });
});

describe("sleepingNow", () => {
  const sleep = (until: string) => ({ sleep: { since: "2026-12-19T08:00:00Z", until, projectDir: "/work/shop", maxContinues: 3 } });
  test("true before the sleep's end in any project, false after it or with no sleep", () => {
    expect(sleepingNow(sleep("2026-12-19T12:00:00Z"), new Date(NOW))).toBe(true);
    expect(sleepingNow(sleep("2026-12-19T09:00:00Z"), new Date(NOW))).toBe(false);
    expect(sleepingNow({ sleep: undefined }, new Date(NOW))).toBe(false);
    expect(sleepingNow(null, new Date(NOW))).toBe(false);
  });
});
