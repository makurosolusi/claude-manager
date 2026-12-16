import { describe, expect, test } from "bun:test";
import { SETTINGS } from "../src/control/config.settings.ts";
import { ENTRIES, isSettingsSection, PHONE_UI_ENABLED, visibleValues, keysOf, searchSettings, SECTIONS } from "../src/web/lib/settings.registry.ts";

describe("settings registry", () => {
  test("every server setting has a home exactly once, and every home names a real setting", () => {
    const homes = ENTRIES.flatMap(keysOf);
    const keys = SETTINGS.map((s) => s.key);
    for (const k of keys) expect({ key: k, homes: homes.filter((h) => h === k).length }).toEqual({ key: k, homes: 1 });
    for (const h of homes) expect(keys).toContain(h);
  });

  test("a generic row only ever shows a plain key the PUT accepts (no op; owner-only keys are fine, except claudePath which has its own endpoint)", () => {
    for (const e of ENTRIES.filter((x) => x.configKey)) {
      const s = SETTINGS.find((x) => x.key === e.configKey)!;
      expect({ key: s.key, op: s.op !== undefined, ownTable: s.key === "claudePath" }).toEqual({ key: s.key, op: false, ownTable: false });
    }
  });

  test("entry ids are unique and every section has an entry", () => {
    const ids = ENTRIES.map((e) => e.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const s of SECTIONS) expect(ENTRIES.some((e) => e.section === s.id)).toBe(true);
  });

  test("section ids are the contract", () => {
    expect(SECTIONS.map((s) => s.id)).toEqual(["general", "claude-code", "protection", "budget", "managers", "feedback", "market", "access", "service"]);
    expect(isSettingsSection("budget")).toBe(true);
    expect(isSettingsSection("nope")).toBe(false);
    expect(isSettingsSection(null)).toBe(false);
  });

  test("search matches label, keywords, keys and server summaries; every word must match", () => {
    const ids = (q: string, rows?: { key: string; summary: string }[]) => searchSettings(q, rows).map((e) => e.id);
    expect(ids("")).toEqual([]);
    expect(ids("  ")).toEqual([]);
    expect(ids("THEME")).toEqual(["theme"]);
    expect(ids("dashboardPort")).toEqual(["dashboardPort"]);
    expect(ids("opus")).toContain("models");
    expect(ids("claudePath")).toEqual(["claude"]);
    expect(ids("zebra")).toEqual([]);
    expect(ids("zebra", [{ key: "dashboardHost", summary: "Zebra window" }])).toEqual(["dashboardHost"]);
    expect(ids("dashboard port")).toEqual(["dashboardPort"]);
  });

  test("phone pairing is on hold: the flag is off and search no longer finds Paired devices", () => {
    expect(PHONE_UI_ENABLED).toBe(false);
    expect(ENTRIES.some((e) => e.id === "devices")).toBe(true); // kept, so turning the flag on needs no other change
    expect(searchSettings("phone").map((e) => e.id)).not.toContain("devices");
    expect(searchSettings("paired devices").map((e) => e.id)).not.toContain("devices");
  });

  test("while pairing is on hold, searching pair or phone finds nothing and Terminal input does not offer paired", () => {
    expect(searchSettings("pair")).toEqual([]);
    expect(searchSettings("phone")).toEqual([]);
    expect(visibleValues("terminalInput", ["loopback", "paired"], "loopback")).toEqual(["loopback"]);
    expect(visibleValues("terminalInput", ["loopback", "paired"], "paired")).toEqual(["loopback", "paired"]); // the saved value stays visible
    expect(visibleValues("other", ["a", "paired"], "a")).toEqual(["a", "paired"]);
  });

  test("Feedback has its own section: the server address moved there, and search finds it without exposing a token", () => {
    expect(ENTRIES.find((e) => e.configKey === "feedbackUrl")?.section).toBe("feedback");
    expect(ENTRIES.filter((e) => e.section === "managers").map((e) => e.id)).not.toContain("feedbackUrl");
    expect(searchSettings("feedback token").map((e) => e.id)).toEqual(expect.arrayContaining(["feedback-reader"]));
    expect(searchSettings("take release resolve").map((e) => e.id)).toEqual(["feedback-inbox"]);
    expect(searchSettings("send now").map((e) => e.id)).toEqual(["feedback-queue"]);
    // Keywords are plain words: nothing token-shaped (long runs of letters and digits) or an env line with a value.
    for (const e of ENTRIES.filter((x) => x.section === "feedback")) {
      const hay = [e.label, e.help, ...(e.keywords ?? [])].join(" ");
      expect({ id: e.id, tokenLike: /[A-Za-z0-9_-]{24,}|=\S/.test(hay) }).toEqual({ id: e.id, tokenLike: false });
    }
  });
});
