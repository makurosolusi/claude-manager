import { afterEach, describe, expect, test } from "bun:test";
import { SETTING_SPECS } from "../src/claude/settings.schema.ts";
import { setCurrentLang } from "../src/lang/lang.ts";
import { catalogEntry, groupOf, hostNote, optionLabel, SETTING_GROUPS, settingLabel, SETTINGS_CATALOG, unsetText } from "../src/web/lib/claude.settings.catalog.ts";
import { CATALOG_ID, HOST_NOTE_ID, SETTINGS_SAY } from "../src/web/lib/claude.settings.words.ts";

afterEach(() => setCurrentLang("en"));

describe("Settings › Claude Code in Indonesian", () => {
  test("every catalog entry has its own Indonesian label and explanation", () => {
    expect(Object.keys(CATALOG_ID).sort()).toEqual(Object.keys(SETTINGS_CATALOG).sort());
    setCurrentLang("id");
    for (const [key, en] of Object.entries(SETTINGS_CATALOG)) {
      const id = catalogEntry(key)!;
      expect([key, settingLabel(key), id.description]).toEqual([key, CATALOG_ID[key]!.label, CATALOG_ID[key]!.description]);
      expect(id.label).not.toBe(en.label);
      expect(id.description).not.toBe(en.description);
      // Claude Code's own key, type and values are not words to translate.
      expect({ type: id.type, options: id.options, suggestions: id.suggestions, default: id.default, group: groupOf(key) })
        .toEqual({ type: en.type, options: en.options, suggestions: en.suggestions, default: en.default, group: en.group });
    }
  });

  test("every group, enum value and default note is said in Indonesian", () => {
    setCurrentLang("id");
    for (const group of SETTING_GROUPS) expect(SETTINGS_SAY().groups[group]).toBeTruthy();
    for (const [key, spec] of Object.entries(SETTING_SPECS)) {
      for (const value of spec.options ?? []) expect([key, value, optionLabel(key, value) !== null]).toEqual([key, value, true]);
      for (const note of [spec.defaultNote, spec.readOnly]) if (note) expect(hostNote(note)).toBe(HOST_NOTE_ID[note]!);
      expect(unsetText(key, spec)).not.toMatch(/by default|\(default\)|Claude Code's default/);
    }
  });

  test("an unknown note stays as the host sent it", () => {
    setCurrentLang("id");
    expect(hostNote("something new")).toBe("something new");
  });
});
