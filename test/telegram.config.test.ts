import { describe, expect, test } from "bun:test";
import type { Config } from "../src/config/config.store.ts";
import { parseConfig } from "../src/config/config.store.ts";
import { findSetting } from "../src/control/config.settings.ts";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { inQuietHours, SCREENSHOT_DIRS_MAX, TELEGRAM_DEFAULTS, TELEGRAM_SETTINGS, telegramSettings } from "../src/telegram/telegram.config.ts";
import { TELEGRAM_TOKEN_RE } from "../src/telegram/telegram.types.ts";
import { HOST_VERBS, SHUTDOWN_SAFE_VERBS } from "../src/host/host.types.ts";
import { TELEGRAM_VERBS } from "../src/telegram/telegram.verbs.types.ts";

const withTelegram = (telegram: unknown): Config => parseConfig(JSON.stringify({ telegram }), "config.json");
const at = (hh: number, mm: number) => new Date(2026, 11, 14, hh, mm);

describe("telegram settings", () => {
  test("absent reads as the defaults: on, every kind but other, a summary every 4 h", () => {
    expect(telegramSettings(parseConfig("{}", "config.json"))).toEqual(TELEGRAM_DEFAULTS);
    expect(TELEGRAM_DEFAULTS.kinds).not.toContain("other");
  });

  test("saved values are kept raw and validated on read; bad shapes fall back, unknown kinds are dropped", () => {
    expect(telegramSettings(withTelegram({ enabled: false, kinds: ["done", "bogus"], quietHours: "22:00-07:00", summaryEveryMin: null, managerId: "m-1" })))
      .toEqual({ ...TELEGRAM_DEFAULTS, enabled: false, kinds: ["done"], quietHours: "22:00-07:00", summaryEveryMin: null, managerId: "m-1" });
    expect(telegramSettings(withTelegram({ enabled: "yes", kinds: "done", quietHours: "25:00-07:00", summaryEveryMin: 5, managerId: "", screenshots: "always", screenshotDirs: "/tmp" }))).toEqual(TELEGRAM_DEFAULTS);
  });

  test("screenshots default to send (an unset or an explicitly chosen ask is kept as saved) with no folders; a known mode and up to 10 absolute folders are kept, ~ is the home folder", () => {
    expect([TELEGRAM_DEFAULTS.screenshots, TELEGRAM_DEFAULTS.screenshotDirs, TELEGRAM_DEFAULTS.screenshotDefaults]).toEqual(["send", [], true]);
    expect(telegramSettings(withTelegram({})).screenshots).toBe("send");
    expect(telegramSettings(withTelegram({ screenshots: "ask" })).screenshots).toBe("send"); // the old default, unset once (config.migrate.ts)
    const chosen = parseConfig(JSON.stringify({ telegram: { screenshots: "ask" }, migrations: ["telegram.screenshots@3.26.0"] }), "config.json");
    expect(telegramSettings(chosen).screenshots).toBe("ask");
    expect(telegramSettings(withTelegram({ screenshotDefaults: false })).screenshotDefaults).toBe(false);
    expect(telegramSettings(withTelegram({ screenshotDefaults: "no" })).screenshotDefaults).toBe(true);
    expect([TELEGRAM_DEFAULTS.reminders, telegramSettings(withTelegram({ reminders: false })).reminders, telegramSettings(withTelegram({ reminders: "no" })).reminders]).toEqual([true, false, true]);
    // On also for an owner whose list of kinds is older than the morning summary.
    expect([telegramSettings(withTelegram({ kinds: ["done"] })).morning, telegramSettings(withTelegram({ morning: false })).morning]).toEqual([true, false]);
    const dirs = ["/a", "rel/b", 3, "~/shots", ...Array.from({ length: 12 }, (_, i) => `/d${i}`)];
    const s = telegramSettings(withTelegram({ screenshots: "send", screenshotDirs: dirs }));
    expect(s.screenshots).toBe("send");
    expect(s.screenshotDirs).toHaveLength(SCREENSHOT_DIRS_MAX);
    expect(s.screenshotDirs.slice(0, 3)).toEqual(["/a", join(process.env.HOME!, "shots"), "/d0"]);
    expect(telegramSettings(withTelegram({ screenshots: "off" })).screenshots).toBe("off");
  });

  test("every telegram.* row is owner-only and has no apiUrl (H1)", () => {
    expect(TELEGRAM_SETTINGS.map((s) => s.key)).toEqual(["telegram.enabled", "telegram.kinds", "telegram.quietHours", "telegram.summaryEveryMin", "telegram.managerId", "telegram.screenshots", "telegram.screenshotDirs", "telegram.screenshotDefaults", "telegram.reminders", "telegram.morning"]);
    for (const s of TELEGRAM_SETTINGS) expect([s.key, typeof s.ownerOnly]).toEqual([s.key, "string"]);
    expect(findSetting("telegram.apiUrl")).toBeUndefined();
    expect(findSetting("telegram.kinds")).toBeDefined();
  });

  test("screenshotDirs check refuses the home folder and accepts a real folder", async () => {
    const d = findSetting("telegram.screenshotDirs")!;
    await expect(d.check!("~")).rejects.toThrow(/too wide/);
    const dir = join(process.env.HOME!, "shots-check");
    mkdirSync(dir, { recursive: true });
    await d.check!(dir);
  });

  test("quietHours check refuses a malformed span", async () => {
    const q = findSetting("telegram.quietHours")!;
    await expect(q.check!("22-7")).rejects.toThrow(/HH:MM-HH:MM/);
    await q.check!("22:00-07:00");
  });

  test("inQuietHours: same-day span, a span past midnight, and none", () => {
    expect(inQuietHours({ quietHours: "12:00-13:00" }, at(12, 30))).toBe(true);
    expect(inQuietHours({ quietHours: "12:00-13:00" }, at(13, 0))).toBe(false);
    expect(inQuietHours({ quietHours: "22:00-07:00" }, at(23, 15))).toBe(true);
    expect(inQuietHours({ quietHours: "22:00-07:00" }, at(6, 59))).toBe(true);
    expect(inQuietHours({ quietHours: "22:00-07:00" }, at(7, 0))).toBe(false);
    expect(inQuietHours({ quietHours: "08:00-08:00" }, at(8, 0))).toBe(false);
    expect(inQuietHours({ quietHours: null }, at(3, 0))).toBe(false);
  });
});

describe("telegram contracts", () => {
  test("TELEGRAM_TOKEN_RE finds a token in text but not inside a longer word", () => {
    const token = `123456789:${"A".repeat(35)}`; // test-only
    expect(TELEGRAM_TOKEN_RE.test(`here: ${token} ok`)).toBe(true);
    expect(TELEGRAM_TOKEN_RE.test(`x${token}`)).toBe(false);
    expect(TELEGRAM_TOKEN_RE.test(`"${token}"`)).toBe(true); // quotes around a paste
    expect(TELEGRAM_TOKEN_RE.test(`${token}B`)).toBe(false);
    expect(TELEGRAM_TOKEN_RE.test(`123456789:${"A".repeat(34)}`)).toBe(false);
  });

  test("the telegram verbs are host verbs; only the read-only status and history are safe during shutdown", () => {
    for (const v of TELEGRAM_VERBS) expect(HOST_VERBS).toContain(v);
    expect(TELEGRAM_VERBS.filter((v) => SHUTDOWN_SAFE_VERBS.has(v))).toEqual(["telegram.status", "telegram.history"]);
  });
});
