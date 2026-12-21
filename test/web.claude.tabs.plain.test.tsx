import { describe, expect, test } from "bun:test";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { mdDescription } from "../src/claude/md.catalog.ts";
import type { HookRow, MdEntry, PluginRow, PluginsView } from "../src/server/claude.types.ts";
import { hookPurpose, hookSummary, HooksList, programOf } from "../src/web/components/claude.hooks.group.tsx";
import { MCP_EMPTY } from "../src/web/components/claude.mcp.tsx";
import { groupMd, OUTSIDE_REASON, usageText } from "../src/web/components/claude.md.rows.tsx";
import { MdGroups } from "../src/web/components/claude.md.tab.tsx";
import { builtinTitle, isBuiltin } from "../src/web/components/claude.plugins.row.tsx";
import { PluginsPanel } from "../src/web/components/claude.plugins.tsx";
import { VERSION_TITLE } from "../src/web/components/claude.version.card.tsx";

// Settings > Claude Code tabs in plain words (T-684): skills, commands, plugins, MCP, hooks and the version card.

const html = (el: ReactElement) => renderToStaticMarkup(el);
const noop = () => {};
const count = (s: string, needle: string) => s.split(needle).length - 1;

describe("skill and command descriptions", () => {
  test("a folded > or | block becomes one line, never a raw marker", () => {
    expect(mdDescription("---\nname: a\ndescription: >\n  Build custom\n  dropdowns.\nmodel: x\n---\nbody")).toBe("Build custom dropdowns.");
    expect(mdDescription("---\ndescription: |-\n  Line one\n\n  line two\n---\n")).toBe("Line one line two");
  });

  test("an empty block falls back to the first body line that is not a heading", () => {
    expect(mdDescription("---\ndescription: >\nname: a\n---\n# Title\nDoes the thing.\n")).toBe("Does the thing.");
  });

  test("a plain description is kept as written", () => {
    expect(mdDescription("---\ndescription: Reviews diffs\n---\nbody")).toBe("Reviews diffs");
    expect(mdDescription("no frontmatter")).toBe("no frontmatter");
  });
});

const md = (name: string, over: Partial<MdEntry> = {}): MdEntry => ({ id: name, kind: "command", name, scope: "user", path_display: `~/.claude/commands/${name}.md`, bytes: 1, lines: 1, description: null, flags: [], editable: true, ...over });
const ctx = { readOnly: false, busy: false, onOpen: noop };

describe("skills and commands rows", () => {
  test("usage is plain words; Model only is never shown", () => {
    expect(usageText(md("deploy"))).toBe("Runs when you type /deploy");
    expect(usageText(md("s", { kind: "skill", flags: ["model-only"] }))).toBe("Used by Claude when relevant");
    expect(usageText(md("s", { kind: "skill" }))).toBe("Used by Claude when relevant, or type /s");
    const out = html(createElement(MdGroups, { label: "skills", entries: [md("s", { kind: "skill", flags: ["model-only"] })], ctx }));
    expect(out).not.toContain("Model only");
  });

  test("a row with no View or Edit says why", () => {
    const out = html(createElement(MdGroups, { label: "skills", entries: [md("ego", { kind: "skill", flags: ["outside-project"], editable: false })], ctx }));
    expect(out).toContain(OUTSIDE_REASON);
    expect(out).not.toContain(">View<");
  });

  test("plugin commands group under their plugin, folded, with the prefix dropped from the name", () => {
    const entries = [md("mine"), md("pk:lint", { scope: "plugin", plugin: "pk", editable: false }), md("pk:fmt", { scope: "plugin", plugin: "pk", editable: false })];
    expect(groupMd(entries).plugins.map(([p, r]) => [p, r.length])).toEqual([["pk", 2]]);
    const out = html(createElement(MdGroups, { label: "commands", entries, ctx }));
    expect(out).toContain("From the pk plugin (2)");
    expect(out).toMatch(/<details(?![^>]*\bopen\b)/);
    expect(out).toContain(">lint<");
    expect(out).not.toContain(">pk:lint<");
    expect(count(out, "~/.claude/commands/mine.md")).toBe(1); // once, inside the usage line's tooltip, not on the row
    expect(out).toMatch(/role="tooltip"[^>]*><span class="break-all">~\/\.claude\/commands\/mine\.md/);
  });
});

const hook = (over: Partial<HookRow> = {}): HookRow => ({ event: "PreToolUse", matcher: null, type: "command", summary: "ORCA_URL=x bun ~/orca/report.ts", detail: "ORCA_URL=x bun ~/orca/report.ts --all", scope: "user", group: 0, index: 0, ours: false, removable: true, ...over });

describe("hooks in plain words", () => {
  test("the summary says whose script runs and when; claude-manager's check is named", () => {
    expect(programOf("ORCA_URL=x bun ~/orca/report.ts")).toBe("report.ts");
    expect(hookSummary(hook())).toBe("Script from report.ts before each tool");
    expect(hookPurpose(hook({ ours: true, detail: "/opt/cm/claude-manager hook pre-tool-use" }))).toBe("Safety check");
    expect(hookSummary(hook({ ours: true, detail: "claude-manager hook pre-tool-use" }))).toBe("Safety check before each tool");
  });

  test("one group for the same script on many events; no raw command, All tools or User badge on the row", () => {
    const out = html(createElement(HooksList, { hooks: [hook(), hook({ event: "Stop", index: 1 }), hook({ event: "SessionStart", index: 2 })], readOnly: false, onAskRemove: noop }));
    expect(count(out, "<h3")).toBe(1);
    expect(out).toContain("From report.ts");
    expect(out).toContain("Runs at 3 moments, such as before each tool and when Claude finishes a reply.");
    expect(out).toContain("When Claude finishes a reply");
    expect(out).not.toContain("ORCA_URL");
    expect(out).not.toContain("All tools");
    expect(out).not.toContain(">User<");
    expect(out).toContain("Show command");
  });
});

const prow = (id: string, over: Partial<PluginRow> = {}): PluginRow => ({ id, version: "", scope: "user", enabled: true, errors: [], notes: [], mcp: [], projectPath: null, ...over });

describe("plugins, MCP and the version card", () => {
  test("built-in plugins fold into one quiet line and never show a bare version dash", () => {
    const view: PluginsView = { cli: "ok", installed: [prow("a@mkt", { version: "1.0.0" }), prow("cc-plugin-x@builtin"), prow("cc-plugin-y@builtin")], available: [], marketplaces: [], cachedAt: null };
    expect(isBuiltin("cc-plugin-x@builtin")).toBe(true);
    expect(isBuiltin("a@mkt")).toBe(false);
    const out = html(createElement(PluginsPanel, { view, readOnly: false, pending: null, onAction: noop, onAskUninstall: noop }));
    expect(out).toContain(builtinTitle(2));
    expect(out).toContain("2 built-in plugins");
    expect(out).not.toContain(">—<");
    expect(out).not.toMatch(/<h3[^>]*>builtin<\/h3>/);
  });

  test("MCP empty state and version card speak plainly", () => {
    expect(MCP_EMPTY).not.toContain("claude mcp add");
    expect(MCP_EMPTY).toContain("extra tools");
    expect(VERSION_TITLE).toBe("Claude Code updates");
  });
});
