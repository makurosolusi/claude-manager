import { describe, expect, test } from "bun:test";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MASKED, type EditableKind, type EffectiveKey, type SettingsView } from "../src/server/claude.types.ts";
import { FlagBadge, ShortHash } from "../src/web/components/claude.flag.badge.tsx";
import { CLAMP_CHARS, ClaudeList } from "../src/web/components/claude.list.tsx";
import { ClaudeListToolbar } from "../src/web/components/claude.list.toolbar.tsx";
import { ClaudeRowMenu } from "../src/web/components/claude.row.menu.tsx";
import { draftOf, valueOf } from "../src/web/components/claude.settings.control.tsx";
import { SettingsGroups } from "../src/web/components/claude.settings.group.tsx";
import { filterView } from "../src/web/components/claude.settings.tsx";
import { LayerChips } from "../src/web/components/claude.tabs.tsx";
import { summarizeValue, ValueView } from "../src/web/components/claude.value.view.tsx";
import { claudeHref, matchesQuery, parseQuery } from "../src/web/lib/claude.params.ts";
import { catalogEntry, groupOf, groupSettings, SETTINGS_CATALOG } from "../src/web/lib/claude.settings.catalog.ts";
import { basenameArgs, flagLabel, flagTip, shortHash } from "../src/web/lib/claude.text.ts";

// test-only fixtures
const html = (el: ReactElement) => renderToStaticMarkup(el);
const noop = () => {};
const key = (k: string, value: unknown, over: Partial<EffectiveKey> = {}): EffectiveKey => ({ key: k, value, source: "user", overridden: [], editable: null, lockedBy: null, ...over });
const view = (effective: EffectiveKey[]): SettingsView => ({ project: "/p", warnings: [], sources: [], effective });

describe("claude text", () => {
  test("flagLabel never returns a raw token", () => {
    for (const f of ["outside-project", "too-large", "secret", "missing", "manual-only", "weird_new-flag", "camelCaseFlag", ""]) {
      const label = flagLabel(f);
      expect({ f, raw: label === f || /[-_]/.test(label) || label === "" }).toEqual({ f, raw: false });
    }
    expect(flagLabel("outside-project")).toBe("Linked from outside ~/.claude");
    expect(flagTip("outside-project")).toBe("Not read here; open it in your editor");
    expect(flagLabel("weird_new-flag")).toBe("Weird new flag");
    expect(html(createElement(FlagBadge, { flag: "too-large" }))).toContain("Too large to show");
  });

  test("shortHash and basenameArgs", () => {
    expect(shortHash("0123456789abcdef")).toBe("0123456");
    expect(shortHash("unknown")).toBe("—");
    expect(shortHash(null)).toBe("—");
    expect(html(createElement(ShortHash, { value: "0123456789abcdef" }))).toContain("0123456789abcdef");
    expect(basenameArgs("/usr/local/bin/node ~/x/run.js -v ./a/b.ts rel/c.ts")).toBe("node run.js -v b.ts rel/c.ts");
    expect(basenameArgs('"/opt/my app/bin" x')).toBe('"/opt/my app/bin" x');
  });

  test("q param: trimmed, dropped when empty; matchesQuery needs every word", () => {
    expect(parseQuery("  ab ")).toBe("ab");
    expect(claudeHref("skills", undefined, " ")).toBe("#/settings/claude-code?tab=skills");
    expect(claudeHref("skills", "/p", "x y")).toBe("#/settings/claude-code?tab=skills&project=%2Fp&q=x+y");
    expect(matchesQuery("", "a")).toBe(true);
    expect(matchesQuery("Foo bar", "foo", "the BAR")).toBe(true);
    expect(matchesQuery("foo baz", "foo", "bar")).toBe(false);
  });
});

describe("shared components", () => {
  test("ClaudeList: list semantics, a heading per row, Show more only for long text", () => {
    const out = html(createElement(ClaudeList, { label: "Skills", items: [
      { id: "a", name: "alpha", description: "x".repeat(CLAMP_CHARS + 1), actions: "ACT" },
      { id: "b", name: "beta", description: "short" },
    ] }));
    expect(out).toContain('<ul aria-label="Skills"');
    expect(out.split("<h3").length - 1).toBe(2);
    expect(out.split("Show more").length - 1).toBe(1);
    expect(out).toContain('role="tooltip"');
    expect(html(createElement(ClaudeList, { label: "x", items: [], empty: "None yet" }))).toContain("None yet");
  });

  test("row menu: labelled trigger, destructive section; nothing for no items", () => {
    const out = html(createElement(ClaudeRowMenu, { name: "s1", items: [{ id: "e", label: "Edit", onSelect: noop }, { id: "r", label: "Remove", destructive: true, onSelect: noop }] }));
    expect(out).toContain('aria-label="More actions for s1"');
    expect(out).toContain("max-sm:size-11");
    expect(out).toMatch(/role="group"[^>]*>.*Remove/);
    expect(html(createElement(ClaudeRowMenu, { name: "s1", items: [] }))).toBe("");
  });

  test("toolbar: search box with the q value and source chips with All", () => {
    const out = html(createElement(ClaudeListToolbar, { tab: "skills", project: undefined, q: "abc", chips: [{ id: "user", label: "User" }], source: "user", onSource: noop }));
    expect(out).toContain('value="abc"');
    expect(out).toContain(">All<");
    expect(out).toMatch(/aria-pressed="true"[^>]*>User</);
  });

  test("ValueView summaries", () => {
    expect(summarizeValue(Array.from({ length: 12 }, (_, i) => i))).toMatchObject({ text: "12 items", full: false });
    expect(summarizeValue(["a"]).text).toBe("1 item");
    expect(summarizeValue({ a: 1, b: 2, c: 3, d: 4 })).toMatchObject({ text: "4 keys", full: false });
    expect(summarizeValue("opus")).toMatchObject({ text: "opus", full: true });
    expect(summarizeValue("y".repeat(61))).toMatchObject({ text: `${"y".repeat(59)}…`, full: false });
    expect(summarizeValue(true).text).toBe("On");
    expect(summarizeValue(7).text).toBe("7");
    expect(summarizeValue(MASKED)).toMatchObject({ masked: true });
    expect(html(createElement(ValueView, { name: "k", value: { a: 1 } }))).toContain('aria-label="Show k"');
    expect(html(createElement(ValueView, { name: "k", value: MASKED }))).toContain("Hidden");
  });

  test("layer chips: Managed · User alone, four layers plus the name with a project", () => {
    expect(html(createElement(LayerChips, { project: undefined }))).toContain("Managed · User<");
    expect(html(createElement(LayerChips, { project: { name: "proj", path_display: "~/proj" } }))).toMatch(/Managed · User · Project · Local.*proj/);
  });
});

describe("settings catalog", () => {
  test("about 35 keys; parents carry their group; unknown keys land in Other", () => {
    expect(Object.keys(SETTINGS_CATALOG).length).toBeGreaterThanOrEqual(33);
    expect(groupOf("model")).toBe("Model and output");
    expect(groupOf("hooks.PreToolUse")).toBe("Hooks and automation");
    expect(groupOf("env.FOO")).toBe("Environment");
    expect(groupOf("autoMode.environment")).toBe("Permissions");
    expect(groupOf("someNewKey")).toBe("Other");
    expect(catalogEntry("permissions.allow")).toMatchObject({ label: "Allowed tools", exact: true });
    expect(catalogEntry("hooks.Stop")).toMatchObject({ exact: false });
    const groups = groupSettings([{ key: "zzz" }, { key: "model" }, { key: "enabledPlugins" }]);
    expect(groups.map((g) => g.group).at(-1)).toBe("Other");
    expect(groups.find((g) => g.group === "Other")!.items).toEqual([{ key: "zzz" }]);
  });
});

describe("settings rendering", () => {
  const big = { environment: Array.from({ length: 40 }, (_, i) => `rule number ${i} with some text`) };
  const v = view([
    key("autoMode.environment", big.environment),
    key("apiKeyHelper", MASKED),
    key("spinnerTipsEnabled", true, { editable: { type: "bool" }, overridden: [{ scope: "user", value: false }, { scope: "project", value: false }], source: "local" }),
    key("model", "opus", { editable: { type: "string", max: 100 }, lockedBy: "managed", source: "managed" }),
    key("mystery", 1),
  ]);

  test("a big JSON value stays collapsed, a masked value shows the lock, groups and overrides show", () => {
    const out = html(createElement(SettingsGroups, { view: v, readOnly: false, pending: null, onSave: noop }));
    expect(out).toContain("40 items");
    expect(out).not.toContain("rule number 3");
    expect(out).toContain("Hidden");
    expect(out).not.toContain(MASKED);
    expect(out).toContain("Overrides user, project");
    expect(out).toContain("Set by managed settings");
    expect(out).toContain(">Other<");
    expect(out.indexOf(">Model and output<")).toBeLessThan(out.indexOf(">Other<"));
    expect(out).toContain("On");
  });

  test("read-only mode has no switches or edit buttons", () => {
    const out = html(createElement(SettingsGroups, { view: v, readOnly: true, pending: null, onSave: noop }));
    expect(out).not.toContain('role="switch"');
    expect(out).not.toContain("Edit ");
    expect(out).not.toContain("Set by managed settings");
  });

  test("search filters on key, label and description", () => {
    expect(filterView(v, "tips").effective.map((k) => k.key)).toEqual(["spinnerTipsEnabled"]);
    expect(filterView(v, "").effective).toHaveLength(5);
  });

  test("edit round-trip: the dialog's draft saves back the value it was opened with", () => {
    const cases: [EditableKind, unknown][] = [[{ type: "bool" }, true], [{ type: "bool" }, false], [{ type: "int", min: 1, max: 9 }, 7], [{ type: "string", max: 9 }, "opus"], [{ type: "enum", values: ["high"] }, "high"]];
    for (const [kind, value] of cases) {
      expect(valueOf(kind, draftOf(kind, value))).toEqual(value);
    }
    expect(valueOf({ type: "string", max: 9 }, "")).toBeNull();
  });
});
