import { describe, expect, test } from "bun:test";
import { SETTINGS } from "../src/control/config.settings.ts";
import { setCurrentLang } from "../src/lang/lang.ts";
import { ENTRIES, entryShown, focusSection, isSettingsSection, PHONE_UI_ENABLED, visibleValues, keysOf, searchSettings, SECTIONS } from "../src/web/lib/settings.registry.ts";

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

  test("an old Notifications link to a voice or speech spot lands on Voice, ⌘K row or not", () => {
    for (const id of ["voice", "voice-server", "voice-test", "voice-key", "voice-browser", "voice-enabled", "voice-telegram", "speech-providers", "speech-openai", "speech-server", "voice-status", "voice-try-mic", "speech-auto"]) expect({ id, at: focusSection(id) }).toEqual({ id, at: "voice" });
    expect([focusSection("sounds"), focusSection("telegram"), focusSection("nope"), focusSection(null)]).toEqual(["notifications", "notifications", undefined, undefined]);
  });

  test("each sound is found by what it is for and opens its own row", () => {
    for (const [q, spot] of [["private chat sound", "sound-chat"], ["sound yes or no", "sound-request"], ["sound permission", "sound-confirm"], ["sound message for a manager", "sound-message"]] as const) {
      expect(searchSettings(q).map((e) => e.id)).toContain("sounds");
      expect(ENTRIES.find((e) => e.id === "sounds")!.spots!.map((s) => s.id)).toContain(spot);
      expect(focusSection(spot)).toBe("notifications");
    }
  });

  test("every title and description reads in Indonesian, and search takes either language", () => {
    const english = new Map(ENTRIES.map((e) => [e.id, e.help]));
    setCurrentLang("id");
    try {
      // Names that are common computer terms stay as they are; a description never does.
      for (const e of ENTRIES) expect({ id: e.id, english: e.help === english.get(e.id) }).toEqual({ id: e.id, english: false });
      for (const s of SECTIONS) expect(s.description).toMatch(/\b(dan|yang|di|Anda)\b/);
      expect(searchSettings("salin teks").map((e) => e.id)).toContain("copy-select");
      expect(searchSettings("copy selected").map((e) => e.id)).toContain("copy-select");
    } finally {
      setCurrentLang("en");
    }
    expect(searchSettings("salin teks").map((e) => e.id)).toContain("copy-select");
  });

  test("section ids are the contract", () => {
    expect(SECTIONS.map((s) => s.id)).toEqual(["general", "notifications", "messages", "voice", "shortcuts", "managers", "protection", "budget", "models", "claude-code", "market", "feedback", "system"]);
    expect(isSettingsSection("budget")).toBe(true);
    expect(isSettingsSection("nope")).toBe(false);
    expect(isSettingsSection(null)).toBe(false);
  });

  test("cleanup layout: rows live in the planned sections and rare ones sit in the Advanced fold", () => {
    const at = (id: string) => ENTRIES.find((e) => e.id === id)!;
    expect(["telegram", "sounds", "notifyCommand", "nodes.escalateAfterMin"].map((i) => at(i).section)).toEqual(Array(4).fill("notifications"));
    expect(["speech-providers", "voice"].map((i) => at(i).section)).toEqual(["voice", "voice"]);
    expect(at("voice").covers).not.toContain("voice.telegram");
    expect(JSON.stringify(at("voice"))).not.toContain("Telegram");
    expect(["dashboardHost", "dashboardPort", "allowedHosts", "allowedOrigins", "terminalInput", "service"].map((i) => at(i).section)).toEqual(Array(6).fill("system"));
    expect(at("autoUpdate")).toMatchObject({ section: "system", configKey: "autoUpdate" });
    expect(at("autoUpdate").advanced).toBeUndefined();
    expect(["ownerLanguage", "nameStyle"].map((i) => at(i).group)).toEqual(["Language", "Language"]);
    expect(at("copy-select").section).toBe("general");
    expect(at("managerApprovals").section).toBe("protection");
    expect(ENTRIES.filter((e) => e.advanced).map((e) => e.id).sort()).toEqual(
      ["allowedHosts", "allowedOrigins", "brainMirrorToAutoMemory", "browserHistoryDays", "dashboardHost", "dashboardPort", "feedbackUrl", "hostMaxManagers", "logDetail", "managerApprovalGraceMin", "memoryLatelyHidden", "nodes.escalateAfterMin", "notifyCommand", "terminalInput"]);
    expect(at("hostMaxManagers").help).toContain("Auto for this machine");
    expect(at("ownerLanguage").label).toBe("Managers write to me in");
  });

  test("tier models live in their own Models section, in plain view, and their ⌘K spots land there", () => {
    const models = ENTRIES.find((e) => e.id === "models")!;
    expect(models).toMatchObject({ section: "models", covers: ["tiers.think", "tiers.work", "tiers.basic"] });
    expect(models.advanced).toBeUndefined();
    expect(models.spots?.map((s) => s.id)).toEqual(["models-check", "models-hierarchy"]);
    expect(["models", "models-check", "models-hierarchy"].map(focusSection)).toEqual(["models", "models", "models"]);
    expect(ENTRIES.filter((e) => e.section === "budget").map((e) => e.id)).toEqual(["budget"]);
    expect(searchSettings("newest model").map((e) => e.id)).toContain("models");
    expect(searchSettings("hierarchy").map((e) => e.id)).toContain("models");
  });

  test("node escalation needs a remote; Terminal input hides while pairing is on hold unless paired is saved", () => {
    const esc = ENTRIES.find((e) => e.id === "nodes.escalateAfterMin")!;
    expect([entryShown(esc, false), entryShown(esc, true), entryShown(esc, undefined)]).toEqual([false, true, true]);
    const term = ENTRIES.find((e) => e.id === "terminalInput")!;
    expect([entryShown(term, true, "loopback"), entryShown(term, true, "paired")]).toEqual([false, true]);
    expect(entryShown(ENTRIES.find((e) => e.id === "drive")!, false, true)).toBe(true);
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

  test("a section is still found by the Indonesian name it had", () => {
    const old = { umum: "general", notifikasi: "notifications", pesan: "messages", suara: "voice", perlindungan: "protection", anggaran: "budget", pasar: "market", masukan: "feedback", sistem: "system" } as const;
    for (const [name, section] of Object.entries(old)) expect({ name, found: searchSettings(name).map((e) => e.section).includes(section) }).toEqual({ name, found: true });
    expect(searchSettings("tampilan").map((e) => e.id)).toContain("theme");
    expect(searchSettings("ingatan").map((e) => e.id)).toContain("brainMirrorToAutoMemory");
  });

  test("search leaves out entries hidden right now, so a result never links to a missing row", () => {
    const ids = (q: string, rows?: { key: string; summary: string; value?: unknown }[], remotes?: boolean) => searchSettings(q, rows, remotes).map((e) => e.id);
    expect(ids("escalate node", [], false)).toEqual([]);
    expect(ids("escalate node", [], true)).toContain("nodes.escalateAfterMin");
    expect(ids("escalate node")).toContain("nodes.escalateAfterMin"); // unknown counts as present
    expect(ids("terminal input")).toEqual([]); // pairing off, nothing saved
    expect(ids("terminal input", [{ key: "terminalInput", summary: "", value: "paired" }])).toContain("terminalInput");
    expect(ids("keep going")).toContain("drive");
    expect(ids("keep going", [{ key: "autopilot", summary: "", value: false }])).not.toContain("drive");
    expect(ids("keep going", [{ key: "autopilot", summary: "", value: true }])).toContain("drive");
    expect(ids("autopilot", [{ key: "autopilot", summary: "", value: false }])).toContain("autopilot");
  });

  test("Other devices is in plain view under System, found by its old name and by what it is for", () => {
    expect(ENTRIES.find((e) => e.id === "devices")).toMatchObject({ label: "Other devices", section: "system" });
    for (const q of ["phone", "pair", "paired devices", "add a device", "tailscale"]) expect(searchSettings(q).map((e) => e.id)).toEqual(["devices"]);
  });

  test("typing from paired devices stays on hold: the flag is off and Terminal input does not offer paired", () => {
    expect(PHONE_UI_ENABLED).toBe(false);
    expect(visibleValues("terminalInput", ["loopback", "paired"], "loopback")).toEqual(["loopback"]);
    expect(visibleValues("terminalInput", ["loopback", "paired"], "paired")).toEqual(["loopback", "paired"]); // the saved value stays visible
    expect(visibleValues("other", ["a", "paired"], "a")).toEqual(["a", "paired"]);
  });

  test("Feedback has its own section: the server address moved there, and search finds it without exposing a token", () => {
    expect(ENTRIES.find((e) => e.configKey === "feedbackUrl")?.section).toBe("feedback");
    expect(ENTRIES.filter((e) => e.section === "managers").map((e) => e.id)).not.toContain("feedbackUrl");
    expect(searchSettings("feedback token").map((e) => e.id)).toEqual(expect.arrayContaining(["feedback-reader"]));
    expect(ENTRIES.map((e) => e.id)).not.toContain("feedback-inbox"); // the inbox lives in Inbox › Feedback now
    expect(ENTRIES.find((e) => e.id === "feedback-reader")?.help).toContain("Inbox › Feedback");
    expect(searchSettings("send now").map((e) => e.id)).toEqual(["feedback-queue"]);
    for (const q of ["ads", "trackers", "iklan", "pelacak"]) expect(searchSettings(q).map((e) => e.id)).toContain("browserBlockAds");
    for (const q of ["answer at once", "jawab seketika"]) expect(searchSettings(q).map((e) => e.id)).toContain("answerAtOnce");
    // Keywords are plain words: nothing token-shaped (long runs of letters and digits) or an env line with a value.
    for (const e of ENTRIES.filter((x) => x.section === "feedback")) {
      const hay = [e.label, e.help, ...(e.keywords ?? [])].join(" ");
      expect({ id: e.id, tokenLike: /[A-Za-z0-9_-]{24,}|=\S/.test(hay) }).toEqual({ id: e.id, tokenLike: false });
    }
  });
});
