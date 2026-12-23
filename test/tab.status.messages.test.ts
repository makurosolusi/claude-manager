import { describe, expect, test } from "bun:test";
import type { ManagerRow } from "../src/server/managers.types.ts";
import { arrivalNotice } from "../src/host/review.notice.ts";
import { sleepingNow } from "../src/policy/policy.sleep.ts";
import { navLive } from "../src/web/lib/nav.live.ts";
import { tabState, tabStatus, titleFor } from "../src/web/lib/tab.status.ts";

// Friends' messages waiting for review: a badge on the Messages sidebar item; unread ones show in the tab beside what waits on the owner.

const NOW = Date.parse("2026-12-19T10:00:00Z");
const row = (id: string, status: string) => ({ id, status, createdAt: "2026-12-19T09:00:00Z", lastEventAt: "2026-12-19T09:59:00Z" }) as ManagerRow;

describe("tab", () => {
  test("unread messages beat working and stay beside the number of what waits on the owner, never in it", () => {
    const working = [row("a", "working")];
    expect(tabState({ count: 0, view: null }, working, 0)).toEqual({ working: 1, needs: 0, danger: false, unread: 0 });
    expect(tabStatus(tabState({ count: 0, view: null }, working, 2))).toEqual({ mode: "unread", count: 2, unread: 2 });
    const status = tabStatus(tabState({ count: 1, view: null }, working, 2));
    expect(status).toEqual({ mode: "needs", count: 1, severity: "amber", unread: 2 });
    expect(titleFor(status, "claude-manager")).toBe("(2) ! 1 needs you · claude-manager");
  });
});

describe("sidebar", () => {
  test("Inbox shows how many need the owner, without the pulse; at zero it shows nothing", () => {
    const base = { managers: [], now: NOW, browser: 0 };
    expect(navLive({ ...base, messages: 3 })["/inbox"]).toEqual({ count: 3, word: "need you", pulse: false });
    expect(navLive({ ...base, messages: 0 })).not.toHaveProperty("/inbox");
    expect(navLive(base)).not.toHaveProperty("/inbox");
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
