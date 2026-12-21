import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { EffectiveKey, SettingsView } from "../src/server/claude.types.ts";
import { STATUS_LINE_LOCK } from "../src/web/components/claude.settings.edit.tsx";
import { foldLine, SettingsGroups, splitGroup } from "../src/web/components/claude.settings.group.tsx";
import { settingLabel } from "../src/web/lib/claude.settings.catalog.ts";

// test-only fixtures
const noop = () => {};
const key = (k: string, value: unknown, over: Partial<EffectiveKey> = {}): EffectiveKey => ({ key: k, value, source: "user", overridden: [], editable: null, lockedBy: null, ...over });
const view = (effective: EffectiveKey[]): SettingsView => ({ project: null, warnings: [], sources: [], effective });
const html = (v: SettingsView, readOnly = false) => renderToStaticMarkup(createElement(SettingsGroups, { view: v, readOnly, pending: null, onSave: noop }));
/** The markup before the first fold, i.e. what the group shows without opening anything. */
const mainOf = (out: string) => out.split("<details class=\"group/fold\"").map((part, i) => (i === 0 ? part : part.slice(part.indexOf("</details>")))).join("");

const COMMAND = "/usr/bin/env -u BUN_BE_BUN /opt/tool statusline --very-long-argument-list that goes on and on";
const mixed = view([
  key("spinnerTipsEnabled", true, { editable: { type: "bool" } }),
  key("statusLine.command", COMMAND, { lockedBy: "claude-manager" }),
  key("statusLine.refreshInterval", 5, { lockedBy: "claude-manager" }),
  key("statusLine.type", "command", { lockedBy: "claude-manager" }),
  key("model", "opus", { editable: { type: "string", max: 100 }, lockedBy: "managed", source: "managed" }),
  key("env.ANTHROPIC_DEFAULT_OPUS_MODEL", "[masked]", { editable: { type: "env" }, lockedBy: "claude-manager" }),
  key("env.LD_PRELOAD", "[masked]", { why: "not allowed here; edit the settings file" }),
  key("hooks.PreToolUse", [{ value: { hooks: [{}, {}] }, source: "user" }], { lockedBy: "claude-manager" }),
  key("hooks.Stop", [{ value: { hooks: [{}] }, source: "user" }]),
  key("enabledPlugins.tool@market", true, { editable: { type: "bool" } }),
  key("extraKnownMarketplaces.market.source.repo", "o/r"),
  key("extraKnownMarketplaces.market.source.source", "github"),
  key("apiKeyHelper", "[masked]", { why: "runs a command, so it is edited in the JSON file, not here" }),
]);

describe("settings groups list only what the owner can change", () => {
  test("locked and read-only rows never show in the main view, across every group", () => {
    const main = mainOf(html(mixed));
    expect(main).toContain("Spinner tips");
    for (const hidden of ["Status line command", "Model for Opus", "LD_PRELOAD", "API key helper", ">Model<", "Set by managed settings", STATUS_LINE_LOCK, "tool@market", "PreToolUse"]) {
      expect({ hidden, shown: main.includes(hidden) }).toEqual({ hidden, shown: false });
    }
  });

  test("the fold line counts the locked rows and names who sets them", () => {
    const out = html(mixed);
    expect(out).toContain("3 more set by claude-manager (status line)");
    expect(out).toContain("1 set by managed settings (model)");
    expect(out).toContain("3 can&#x27;t be changed here (model for Opus, LD_PRELOAD, API key helper)");
    expect(foldLine([key("statusLine.type", "command", { lockedBy: "claude-manager" })], false)).toBe("1 set by claude-manager (status line)");
  });

  test("a group with only locked rows shows just its line; the details carry labels and short, truthful reasons", () => {
    const out = html(view([key("statusLine.command", COMMAND, { lockedBy: "claude-manager" }), key("statusLine.type", "command", { lockedBy: "claude-manager" })]));
    expect(mainOf(out)).not.toContain("<ul aria-label=");
    expect(out).toContain("2 set by claude-manager (status line)");
    expect(out).toContain(STATUS_LINE_LOCK);
    expect(out).toContain('href="#/settings/claude-code?focus=statusline"');
    expect(out).not.toContain("Agents or Protection");
    expect(out).toContain('title="statusLine.command"');
    expect(out).not.toContain(COMMAND);
    expect(out).toContain('aria-label="Show Status line command"');
  });

  test("hooks and plugin keys become one line linking their tab; empty groups disappear", () => {
    const out = html(mixed);
    expect(out).toContain("3 hooks"); // the same count the Hooks tab shows, not the number of events
    expect(out).toContain("1 plugin turned on or off");
    expect(out).toContain("1 plugin source");
    expect(out).toContain('href="#/settings/claude-code?tab=hooks"');
    expect(out).toContain('href="#/settings/claude-code?tab=plugins"');
    expect(splitGroup([key("hooks.Stop", [])]).shown).toEqual([]);
    expect(html(view([key("spinnerTipsEnabled", true, { editable: { type: "bool" } })]))).not.toContain(">Permissions<");
  });

  test("a read-only dashboard folds the same rows without lock reasons", () => {
    const out = html(mixed, true);
    expect(out).toContain("3 more set by claude-manager (status line)");
    expect(out).not.toContain(STATUS_LINE_LOCK);
  });
});

describe("labels are human", () => {
  test("catalog labels, status line leaves, tier models, env names and humanized unknown keys", () => {
    expect(settingLabel("spinnerTipsEnabled")).toBe("Spinner tips");
    expect(settingLabel("statusLine.command")).toBe("Status line command");
    expect(settingLabel("statusLine.refreshInterval")).toBe("Status line refresh (seconds)");
    expect(settingLabel("statusLine.type")).toBe("Status line type");
    expect(settingLabel("statusLine.padding")).toBe("Status line · padding");
    expect(settingLabel("env.ANTHROPIC_DEFAULT_HAIKU_MODEL")).toBe("Model for Haiku");
    expect(settingLabel("env.MY_VAR")).toBe("MY_VAR");
    expect(settingLabel("someNewKey.innerValue")).toBe("Some new key · inner value");
  });
});
