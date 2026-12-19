import { describe, expect, test } from "bun:test";
import type { ManagerRow } from "../src/server/managers.types.ts";
import { arrivalNotice } from "../src/host/review.notice.ts";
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

describe("what an arrival sets off on the host", () => {
  const on = { asleep: () => false, soundOn: () => true };
  test("a waiting, unmuted message: Telegram and the sound", () => {
    expect(arrivalNotice({ state: "waiting", muted: false }, on)).toEqual({ telegram: true, sound: true });
  });
  test("muted, or not waiting: nothing, and neither sleep nor config is read", () => {
    const untouched = { asleep: () => { throw new Error("read"); }, soundOn: () => { throw new Error("read"); } };
    expect(arrivalNotice({ state: "waiting", muted: true }, untouched)).toEqual({ telegram: false, sound: false });
    for (const state of ["forwarded", "limited", "rejected"] as const) expect(arrivalNotice({ state, muted: false }, untouched)).toEqual({ telegram: false, sound: false });
  });
  test("asleep or sound off: Telegram only (the notifier holds it for the digest while asleep)", () => {
    expect(arrivalNotice({ state: "waiting", muted: false }, { ...on, asleep: () => true })).toEqual({ telegram: true, sound: false });
    expect(arrivalNotice({ state: "waiting", muted: false }, { ...on, soundOn: () => false })).toEqual({ telegram: true, sound: false });
  });
});

describe("sleepingNow", () => {
  const LATER = "2026-12-19T12:00:00Z";
  const at = new Date(NOW);
  test("true before the end of the owner's sleep, false after it or with no sleep", () => {
    expect(sleepingNow({ until: LATER }, at)).toBe(true); // an older build's sleep: the owner's, every session
    expect(sleepingNow({ until: "2026-12-19T09:00:00Z" }, at)).toBe(false);
    expect(sleepingNow(undefined, at)).toBe(false);
    expect(sleepingNow(null, at)).toBe(false);
  });

  test("only the owner's sleep counts: a manager's sleep for its project's managers does not silence the owner", () => {
    expect(sleepingNow({ until: LATER, scope: "managers", by: "manager:m1" }, at)).toBe(false);
    expect(sleepingNow({ until: LATER, scope: "managers", by: "dashboard" }, at)).toBe(true);
    expect(sleepingNow({ until: LATER, scope: "managers", by: "cli" }, at)).toBe(true);
    expect(sleepingNow({ until: LATER, scope: "managers" }, at)).toBe(true);
    expect(sleepingNow({ until: LATER, scope: "all", by: "cli" }, at)).toBe(true);
  });
});
