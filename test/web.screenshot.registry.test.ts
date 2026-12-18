import { beforeEach, describe, expect, test } from "bun:test";
import { pickEntry, registerScreenshot, resetScreenshotRegistry, runShortcut, type ShotEntry } from "../src/web/lib/screenshot.registry.ts";

const key = { key: "S", metaKey: false, ctrlKey: true, shiftKey: true, altKey: false, target: null } as Parameters<typeof runShortcut>[0];
const mk = (visible = true) => { const calls = { n: 0 }; const e: ShotEntry = { start: () => { calls.n++; }, contains: () => false, visible: () => visible }; return { e, calls }; };

beforeEach(resetScreenshotRegistry);

describe("screenshot shortcut registry", () => {
  test("two registered: exactly one starts, the last mounted", () => {
    const a = mk(), b = mk();
    registerScreenshot(a.e); registerScreenshot(b.e);
    expect(runShortcut(key, "Win32")).toBe(true);
    expect([a.calls.n, b.calls.n]).toEqual([0, 1]);
  });
  test("hidden composers are skipped; none visible does nothing", () => {
    const a = mk(), b = mk(false);
    registerScreenshot(a.e); registerScreenshot(b.e);
    runShortcut(key, "Win32");
    expect([a.calls.n, b.calls.n]).toEqual([1, 0]);
    expect(pickEntry([b.e], null)).toBeNull();
  });
  test("the focused visible composer wins over a later one", () => {
    const a = mk(), b = mk();
    expect(pickEntry([a.e, b.e], a.e)).toBe(a.e);
  });
  test("unregistering removes it; other keys do nothing", () => {
    const a = mk();
    const off = registerScreenshot(a.e);
    off();
    expect(runShortcut(key, "Win32")).toBe(false);
    expect(runShortcut({ ...key, key: "x" }, "Win32")).toBe(false);
  });
});
