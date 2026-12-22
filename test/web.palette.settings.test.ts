import { expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { VoiceRows } from "../src/web/components/voice.settings.tsx";
import { editDistance, wordHit } from "../src/web/lib/palette.match.ts";
import { settingItems } from "../src/web/lib/palette.settings.ts";
import { mergeItems } from "../src/web/lib/palette.sources.ts";
import { ENTRIES, entryOnDashboard, focusSection } from "../src/web/lib/settings.registry.ts";

const ids = (q: string) => settingItems(q).map((i) => i.id);

test("every setting on this dashboard is found by its own label, linked to its section with ?focus=", () => {
  for (const e of ENTRIES.filter(entryOnDashboard)) {
    const row = settingItems(e.label).find((i) => i.id === `set:${e.id}`);
    expect(row).toMatchObject({ group: "Settings", label: e.label, href: `#/settings/${e.section}?focus=${encodeURIComponent(e.id)}` });
    expect(row?.hint).toMatch(/^Settings › /);
  }
  for (const q of ["Other devices", "Paired devices", "add a device"]) expect(ids(q)).toContain("set:devices");
});

test("the voice entry reads Settings › Voice and its spots are rows of their own", () => {
  expect(settingItems("Spoken updates")[0]).toMatchObject({ label: "Spoken updates", hint: "Settings › Voice", href: "#/settings/voice?focus=voice" });
  expect(settingItems("manager voice")[0]?.href).toBe("#/settings/voice?focus=voice"); // the old name still finds it
  const server = settingItems("custom server address").find((i) => i.id === "set:speech-providers:voice-server");
  expect(server).toMatchObject({ label: "Custom server address", hint: "Settings › Voice › Providers", href: "#/settings/voice?focus=voice-server" });
  expect(settingItems("speech server address").some((i) => i.href === "#/settings/voice?focus=voice-server")).toBe(true); // the old name still finds it
  for (const [q, spot] of [["whisper", "speech-"], ["tts price", "speech-"], ["voice female", "speech-speak"], ["custom server", "speech-server"]] as const) {
    expect({ q, href: settingItems(q)[0]?.href }).toEqual({ q, href: expect.stringContaining(`focus=${spot}`) });
  }
  expect(settingItems("voice female").map((i) => i.href)).toContain("#/settings/voice?focus=speech-voice");
  expect(settingItems("try listening")[0]?.href).toBe("#/settings/voice?focus=speech-try-listen");
  expect(settingItems("try speaking")[0]?.href).toBe("#/settings/voice?focus=speech-try-speak");
  for (const q of ["Test everything", "Try the mic", "Voice status", "Also speak while I'm at the screen"]) expect(settingItems(q)[0]?.label).toBe(q);
  expect(settingItems("test everything")[0]?.href).toBe("#/settings/voice?focus=voice-test");
  expect(settingItems("try the mic")[0]?.href).toBe("#/settings/voice?focus=voice-try-mic");
  for (const q of ["test everything", "try the mic"]) expect(settingItems(q)[0]?.hint).toBe("Settings › Voice › Voice status");
  expect(settingItems("Voice status")[0]?.href).toBe("#/settings/voice?focus=voice-status");
  expect(settingItems("automatic order")[0]?.href).toBe("#/settings/voice?focus=speech-auto");
  // The page says "Providers"; the old name still finds it.
  for (const q of ["Providers", "Speech providers"]) expect(settingItems(q)[0]).toMatchObject({ label: "Providers", hint: "Settings › Voice", href: "#/settings/voice?focus=speech-providers" });
  expect(settingItems("openai key")[0]?.href).toBe("#/settings/voice?focus=speech-openai");
  expect(settingItems("Send voice notes on Telegram").some((i) => i.label === "Send voice notes on Telegram")).toBe(false);
});

test("mic, microphone, talk and conversation lead to the Voice rows first among Settings", () => {
  for (const q of ["mic", "microphone", "talk", "conversation"]) expect(settingItems(q)[0]?.href).toMatch(/^#\/settings\/voice\?focus=(?:speech-|voice-try-mic$)/);
  expect(settingItems("mic")[0]?.href).toBe("#/settings/voice?focus=voice-try-mic"); // the mic is tried in place first
});

test("page keywords match word by word: scattered letters across tab names are no hit, real words still are", () => {
  for (const q of ["mic", "microphone", "talk"]) expect(mergeItems(q, [], [])[0]?.href).toMatch(/^#\/settings\/voice\?focus=(?:speech-|voice-try-mic$)/);
  expect(mergeItems("mic", [], []).some((i) => i.label === "Inbox")).toBe(false);
  expect(mergeItems("inbox", [], [])[0]).toMatchObject({ group: "Pages", label: "Inbox" });
  expect(mergeItems("contacts", [], []).map((i) => i.label)).toEqual(expect.arrayContaining(["Inbox", "Contacts"])); // a tab name keyword
  expect(mergeItems("percakapan", [], [])[0]?.label).toBe("Inbox"); // an old name keyword
  expect(mergeItems("settings", [], [])[0]).toMatchObject({ group: "Pages", label: "Settings" });
  expect(mergeItems("voice", [], [])[0]?.label).toBe("Spoken updates");
});

test("typos find their targets: spech, speach, telgram", () => {
  expect(ids("spech")).toContain("set:voice");
  expect(ids("spech")).toContain("set:speech-providers:speech-server");
  expect(ids("speach")).toContain("set:voice");
  expect(ids("telgram")[0]).toBe("set:telegram");
  expect(mergeItems("spech", [], []).some((i) => i.id === "set:voice")).toBe(true);
});

test("help, group and section words match whole words only; nonsense matches nothing", () => {
  expect(ids("afplay")).toContain("set:sounds"); // a keyword
  expect(ids("quiet")).toContain("set:telegram");
  expect(ids("zzqx")).toEqual([]);
  expect(settingItems("  ")).toEqual([]);
});

test("exact and fuzzy hits rank above typo hits", () => {
  for (const q of ["code", "voice", "spech", "copy", "telgram"]) {
    const real = settingItems(q, false).map((i) => i.id);
    expect(settingItems(q).map((i) => i.id).slice(0, real.length)).toEqual(real);
  }
  expect(settingItems("cody", false)).toEqual([]); // "copy" and "code" are typos of it, not hits
  expect(settingItems("cody").length).toBeGreaterThan(0);
});

test("the whole palette shows typo hits only when nothing matched for real", () => {
  const team = { pool: [{ name: "coder", kind: "preset", description: "Builds" }], items: [] } as never;
  expect(mergeItems("cody", [], [], team)[0]).toMatchObject({ group: "Agents", label: "Cody" });
  for (const [q, id] of [["spech", "set:voice"], ["speach", "set:voice"], ["telgram", "set:telegram"]]) expect(mergeItems(q!, [], []).map((i) => i.id)).toContain(id!);
});

test("Settings rows sit between Pages and Managers and only for a query", () => {
  expect(mergeItems("", [], []).some((i) => i.group === "Settings")).toBe(false);
  const groups = mergeItems("telegram", [], []).map((i) => i.group);
  expect(groups.lastIndexOf("Pages")).toBeLessThan(groups.indexOf("Settings"));
});

test("editDistance and wordHit: one edit for 4 to 6 letters, two for longer, none under 4", () => {
  expect(editDistance("spech", "speech", 1)).toBe(1);
  expect(editDistance("speach", "speech", 1)).toBe(1);
  expect(editDistance("telgram", "telegram", 2)).toBe(1);
  expect(editDistance("abcd", "wxyz", 1)).toBe(2);
  expect(wordHit("spe", ["speech"])).toBe(2);
  expect(wordHit("spech", ["speech"])).toBe(1);
  expect(wordHit("spx", ["spa"])).toBe(-1); // 3 letters: no typo allowed
  expect(wordHit("speexx", ["speech"])).toBe(-1); // 2 edits on 6 letters
  expect(wordHit("telegrxx", ["telegram"])).toBe(1); // 2 edits on 8 letters
});

test("every Spoken updates spot in the registry has a data-spot on its card (the status ones on Voice status), and focusSection finds it", () => {
  const html = renderToStaticMarkup(createElement(VoiceRows, {
    view: { settings: { enabled: true, where: "auto", awayMin: 5, maxPerHour: 6, whenPresent: false, baseUrl: "https://tts.example/v1", model: "m", voice: "F1", lang: null }, status: null } as never,
    now: 0, disabled: false, browser: { on: false, blocked: false, set: () => {} }, onSet: () => {},
  }));
  const spots = ENTRIES.find((e) => e.id === "voice")?.spots ?? [];
  expect(spots.map((s) => s.id)).toEqual(["voice-present"]);
  for (const s of spots) {
    expect(html).toContain(`data-spot="${s.id}"`);
    expect(focusSection(s.id)).toBe("voice");
  }
  // VoiceStatus (voice.status.tsx) carries the status entry and its spots.
  expect(ENTRIES.find((e) => e.id === "voice-status")?.spots?.map((s) => s.id)).toEqual(["voice-test", "voice-try-mic"]);
  for (const id of ["voice-status", "voice-test", "voice-try-mic"]) expect(focusSection(id)).toBe("voice");
  for (const id of ["voice-enabled", "voice-browser"]) expect(html).toContain(`data-spot="${id}"`); // old links still land
  expect(html).not.toContain('data-spot="voice-key"'); // the one voice-key spot is the Speech providers server row
  expect(settingItems("Custom server key").filter((i) => i.label === "Custom server key")).toHaveLength(1);
  expect(settingItems("speech server key")[0]?.href).toBe("#/settings/voice?focus=speech-server"); // the old name still lands
  expect(focusSection("telegram")).toBe("notifications");
  expect(focusSection("nope")).toBeUndefined();
});
