import { describe, expect, test } from "bun:test";
import { createElement, isValidElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { MdEntry, PluginRow, PluginsView } from "../src/server/claude.types.ts";
import { ClaudeList } from "../src/web/components/claude.list.tsx";
import { filterMd, mdItem, NO_MATCHES, OUTSIDE_REASON } from "../src/web/components/claude.md.rows.tsx";
import { emptyText } from "../src/web/components/claude.md.tab.tsx";
import { BrowseMarketplaces } from "../src/web/components/claude.marketplaces.tsx";
import { groupByMarket, pluginItem, pluginMenu, splitId, updateKnown } from "../src/web/components/claude.plugins.row.tsx";
import { CLI_MISSING, NO_PLUGINS, PluginsPanel, RELOAD_HINT } from "../src/web/components/claude.plugins.tsx";

// Skills, Commands and Plugins tabs (wave 2 of the Claude page redesign).

const html = (el: ReactElement) => renderToStaticMarkup(el);
const count = (s: string, needle: string) => s.split(needle).length - 1;
const noop = () => {};

const md = (name: string, over: Partial<MdEntry> = {}): MdEntry => ({ id: name, kind: "skill", name, scope: "user", path_display: `~/.claude/skills/${name}`, bytes: 10, lines: 1, description: null, flags: [], editable: true, ...over });
const rows = (entries: MdEntry[], readOnly = false, onToggle: typeof noop | undefined = noop) =>
  html(createElement(ClaudeList, { label: "skills", items: entries.map((e) => mdItem(e, { readOnly, busy: false, onOpen: noop, onToggle })) }));

describe("skills and commands list", () => {
  test("a flag renders as a plain-language badge, never the raw token", () => {
    const out = rows([md("linked", { flags: ["outside-project", "some-new-flag"], editable: false })]);
    expect(out).toContain(OUTSIDE_REASON);
    expect(out).toContain("Some new flag");
    expect(out).not.toContain("outside-project");
  });

  test("actions per source: Edit for user and project files, View for plugin, managed and linked rows, none for unreadable ones", () => {
    const out = rows([md("mine"), md("proj", { scope: "project" }), md("plug", { scope: "plugin", plugin: "pk", editable: false }), md("managed", { scope: "managed", editable: false }), md("gone", { flags: ["outside-project"], editable: false })]);
    expect(count(out, ">Edit<")).toBe(2);
    expect(count(out, ">View<")).toBe(2);
    expect(out).not.toContain('aria-label="View gone"');
  });

  test("the skill switch is labelled Enabled or Disabled; plugin rows have no switch (their group names the plugin)", () => {
    const out = rows([md("on"), md("off", { override: "off" }), md("plug", { scope: "plugin", plugin: "pk", editable: false })]);
    expect(count(out, 'role="switch"')).toBe(2);
    expect(out).toContain("Enabled");
    expect(out).toContain("Disabled");
  });

  test("commands get no switch", () => {
    expect(rows([md("c", { kind: "command" })], false)).not.toContain('role="switch"');
  });

  test("read-only mode hides switches and turns Edit into View", () => {
    const out = rows([md("on"), md("off", { override: "off" })], true);
    expect(out).not.toContain('role="switch"');
    expect(out).not.toContain(">Edit<");
    expect(count(out, ">View<")).toBe(2);
  });

  test("search words and the source chip filter the rows", () => {
    const all = [md("review", { description: "Reviews diffs" }), md("deploy", { scope: "project" }), md("pk-lint", { scope: "plugin", plugin: "pk" })];
    expect(filterMd(all, "", null)).toHaveLength(3);
    expect(filterMd(all, "diffs review", null).map((e) => e.name)).toEqual(["review"]);
    expect(filterMd(all, "", "project").map((e) => e.name)).toEqual(["deploy"]);
    expect(filterMd(all, "zzz", null)).toEqual([]);
    expect(html(createElement(ClaudeList, { label: "skills", items: [], empty: NO_MATCHES }))).toContain(NO_MATCHES);
  });

  test("empty states say what is missing and the next step", () => {
    expect(emptyText("skill", false)).toBe("No skills yet. Use New skill to create one.");
    expect(emptyText("command", true)).toContain("~/.claude/commands");
  });
});

const row = (id: string, version: string, over: Partial<PluginRow> = {}): PluginRow => ({ id, version, scope: "user", enabled: true, errors: [], notes: [], mcp: [], projectPath: null, ...over });
const pv = (over: Partial<PluginsView> = {}): PluginsView => ({
  cli: "ok", marketplaces: [{ name: "mkt", source: {} }], cachedAt: null,
  installed: [row("a@mkt", "1.0.0"), row("c@other", "abcdef1234567")],
  available: [{ id: "a@mkt", marketplace: "mkt", description: "does a", version: "1.1.0" }, { id: "b@mkt", marketplace: "mkt", description: "does b", version: "2.0.0" }],
  ...over,
});
const ctx = (over: Record<string, unknown> = {}) => ({ available: pv().available, project: undefined, readOnly: false, locked: false, pending: null, onAction: noop, onAskUninstall: noop, ...over });
const panel = (props: Record<string, unknown> = {}) => html(createElement(PluginsPanel, { view: pv(), readOnly: false, pending: null, onAction: noop, onAskUninstall: noop, ...props } as never));

describe("plugins", () => {
  test("ids split on @ and group by marketplace", () => {
    expect(splitId("a@mkt")).toEqual({ name: "a", market: "mkt" });
    expect(splitId("bare")).toEqual({ name: "bare", market: "" });
    expect(groupByMarket(pv().installed).map(([m, r]) => [m, r.length])).toEqual([["mkt", 1], ["other", 1]]);
    const out = panel();
    expect(out).toContain("Installed from mkt");
    expect(out).toContain("Installed from other");
  });

  test("update available only when both versions are semver and differ", () => {
    expect(updateKnown("1.0.0", "1.1.0")).toBe(true);
    expect(updateKnown("1.0.0", "1.0.0")).toBe(false);
    expect(updateKnown("abcdef1234567", "1.0.0")).toBe(false); // installed is a git hash
    expect(updateKnown("1.0.0", "abcdef1")).toBe(false);
    expect(updateKnown("1.0.0", null)).toBe(false);
    expect(updateKnown("unknown", "1.0.0")).toBe(false);
    const out = panel();
    expect(count(out, ">Update available<")).toBe(1);
  });

  test("a row shows the name with the marketplace as secondary text, the description from available, and a short hash", () => {
    const out = panel();
    expect(out).toContain(">a<");
    expect(out).toContain("mkt · user");
    expect(out).toContain("does a");
    expect(out).toContain(">abcdef1<"); // cut to 7 chars; the full value is only in the tooltip
    expect(html(createElement(PluginsPanel, { view: pv({ installed: [row("a@mkt", "unknown")] }), readOnly: false, pending: null, onAction: noop, onAskUninstall: noop }))).toContain("—");
  });

  test("Update is the primary button only when an update is known; otherwise it is in the menu; Uninstall is always in the menu", () => {
    const asked: string[] = [];
    const c = ctx({ onAskUninstall: (id: string) => asked.push(id) });
    const known = pluginItem(row("a@mkt", "1.0.0"), c as never);
    expect(html(createElement("div", null, known.actions))).toContain('data-variant="default"');
    expect(pluginMenu(row("a@mkt", "1.0.0"), c as never, true).map((i) => i.id)).toEqual(["uninstall"]);
    const menu = pluginMenu(row("b@mkt", "2.0.0"), c as never, false);
    expect(menu.map((i) => i.id)).toEqual(["update", "uninstall"]);
    menu[1]!.onSelect();
    expect(asked).toEqual(["b@mkt"]); // the tab opens its confirm dialog from here
    const none = pluginItem(row("b@mkt", "2.0.0"), c as never);
    expect(html(createElement("div", null, none.actions))).not.toContain('data-variant="default"'); // no primary button
    expect(isValidElement(none.actions)).toBe(true);
  });

  test("the enable switch has a label; error and note badges show", () => {
    const out = panel({ view: pv({ installed: [row("a@mkt", "1.0.0", { enabled: false, errors: ["load failed"], notes: ["needs reload"] })] }) });
    expect(out).toContain('aria-label="a disabled"');
    expect(out).toContain("Disabled");
    expect(out).toContain("load failed");
    expect(out).toContain("needs reload");
  });

  test("search filters installed and available by id, description and marketplace", () => {
    expect(panel({ q: "does a" })).toContain("Installed from mkt");
    expect(panel({ q: "does a" })).not.toContain("Installed from other");
    expect(panel({ q: "zzz" })).toContain("No matches");
  });

  test("browse is collapsed, has Install with a scope select, and the marketplace Update button", () => {
    const out = panel();
    expect(out).toContain("<details");
    expect(out).not.toContain("<details open");
    expect(out).toContain("Browse marketplaces");
    expect(out).toContain('aria-label="Scope for b@mkt"');
    expect(out).toContain(">Install<");
    expect(out).toContain("Update marketplace");
    expect(out).toContain(RELOAD_HINT);
  });

  test("a pending install shows a working state and disables buttons", () => {
    const out = panel({ pending: "install:b@mkt" });
    expect(out).toContain("Installing…");
    expect(out).toContain("this can take a few seconds");
    expect(out).toContain("disabled");
  });

  test("read-only mode hides switches, menus, buttons and selects", () => {
    const out = panel({ readOnly: true });
    expect(out).not.toContain('role="switch"');
    expect(out).not.toContain("More actions");
    expect(out).not.toContain(">Install<");
    expect(out).not.toContain("<select");
    expect(out).not.toContain("Update marketplace");
    expect(out).toContain("Enabled");
  });

  test("a missing CLI and an empty install list show an empty state with the next step", () => {
    expect(panel({ view: pv({ cli: "missing", installed: [], available: [] }) })).toContain(CLI_MISSING);
    expect(panel({ view: pv({ installed: [] }) })).toContain(NO_PLUGINS);
    expect(NO_PLUGINS).toContain("Browse marketplaces");
  });

  test("a failed plugin list is a load error with an icon and Retry", () => {
    const out = panel({ view: { ...pv({ cli: "failed",installed: [], available: [] }), message: "boom" }, onRetry: noop });
    expect(out).toContain('role="alert"');
    expect(out).toContain("lucide-triangle-alert");
    expect(out).toContain("Couldn&#x27;t list plugins. Boom. Try again.");
    expect(out).toContain(">Retry</button>");
  });

  test("a project row of another project is read-only with a hint under All projects", () => {
    const out = panel({ view: pv({ installed: [row("a@mkt", "1.0.0", { scope: "project", projectPath: "/work/other" })] }) });
    expect(out).toContain("open that project to change it");
    expect(out).not.toContain('role="switch"');
  });

  test("BrowseMarketplaces says when nothing is available", () => {
    expect(html(createElement(BrowseMarketplaces, { available: [], marketplaces: [], readOnly: false, locked: false, pending: null, onInstall: noop, onUpdate: noop }))).toContain("No marketplace plugins available");
  });
});
