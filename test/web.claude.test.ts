import { describe, expect, test } from "bun:test";
import { createElement, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { ClaudeProject, EffectiveKey, FileView, MdEntry, PluginsView, SettingsView } from "../src/server/claude.types.ts";
import { MemoryList, indentOf, sizeText } from "../src/web/components/claude.memory.tsx";
import { SettingsGroups as SettingsTable } from "../src/web/components/claude.settings.group.tsx";
import { CLAUDE_DEFAULT as NOT_SET } from "../src/web/lib/claude.settings.catalog.ts";
import { SaveTo, SHARED_WARNING } from "../src/web/components/claude.settings.control.tsx";
import { ClaudeTabs, ProjectPicker } from "../src/web/components/claude.tabs.tsx";
import { ClaudeNotice } from "../src/web/components/claude.ui.tsx";
import { ApiWriteError } from "../src/web/lib/api.write.ts";
import { claudeError, etagForScope, noOpText, NO_CLI_TEXT, STALE_TEXT } from "../src/web/lib/claude.api.ts";
import { CLAUDE_TABS, claudeHref, parseProject, parseTab } from "../src/web/lib/claude.params.ts";

// test-only fixtures
const html = (el: ReactElement) => renderToStaticMarkup(el);
const count = (s: string, needle: string) => s.split(needle).length - 1;
const noop = () => {};

/** Every element in a not-yet-rendered tree that has an `onClick` (hook-free components only). */
function clickables(node: ReactNode, out: ReactElement<{ onClick?: (e: unknown) => void; children?: ReactNode }>[] = []): ReactElement<{ onClick?: (e: unknown) => void; children?: ReactNode }>[] {
  if (Array.isArray(node)) node.forEach((n) => clickables(n, out));
  else if (isValidElement<{ children?: ReactNode; onClick?: (e: unknown) => void }>(node)) {
    if (node.props.onClick) out.push(node as never);
    clickables(node.props.children, out);
  }
  return out;
}

const view = (): SettingsView => ({
  project: "/p", warnings: [],
  sources: [{ scope: "user", path: "/h/.claude/settings.json", exists: true, etag: "e1", error: null, readOnly: false, raw: {} }],
  effective: [
    { key: "spinnerTipsEnabled", value: false, source: "local", overridden: [{ scope: "user", value: true }], editable: { type: "bool" }, lockedBy: null },
    { key: "effortLevel", value: "high", source: "project", overridden: [], editable: { type: "enum", values: ["low", "high"] }, lockedBy: null },
    { key: "model", value: "opus", source: "managed", overridden: [], editable: { type: "string", max: 100 }, lockedBy: "managed" },
    { key: "hooks.PreToolUse", value: "[masked]", source: "user", overridden: [], editable: null, lockedBy: "claude-manager" },
  ],
});
const table = (readOnly: boolean) => createElement(SettingsTable, { view: view(), readOnly, pending: null, onSave: noop });

describe("claude params", () => {
  test("seven tabs; unknown or missing tab falls back to settings", () => {
    expect(CLAUDE_TABS.map((t) => t.label)).toEqual(["Settings", "CLAUDE.md", "Skills", "Commands", "Plugins", "MCP", "Hooks"]);
    expect(parseTab("hooks")).toBe("hooks");
    expect(parseTab("nope")).toBe("settings");
    expect(parseTab(null)).toBe("settings");
    expect(parseProject("")).toBeUndefined();
    expect(parseProject("/a b")).toBe("/a b");
  });

  test("hrefs keep the project, drop the default tab", () => {
    expect(claudeHref("settings")).toBe("#/settings/claude-code");
    expect(claudeHref("mcp", "/a b")).toBe("#/settings/claude-code?tab=mcp&project=%2Fa+b");
  });

  test("tab links mark the current one; the picker lists All projects then managers first", () => {
    const out = html(createElement(ClaudeTabs, { tab: "plugins", project: "/p" }));
    expect(count(out, "<a ")).toBe(7);
    expect(out).toContain('aria-current="page"');
    expect(out).toContain("tab=plugins");
    const ps: ClaudeProject[] = [
      { cwd: "/r", path_display: "~/r", name: "recent", manager: false, root: "/r" },
      { cwd: "/m", path_display: "~/m", name: "mgr", manager: true, root: "/m" },
    ];
    const pick = html(createElement(ProjectPicker, { projects: ps, value: "/m", tab: "settings" }));
    expect(pick).toContain('aria-label="Scope"');
    expect(pick.indexOf("User (all projects)")).toBeLessThan(pick.indexOf("mgr (manager)"));
    expect(pick.indexOf("mgr (manager)")).toBeLessThan(pick.indexOf("recent"));
    expect(pick).toContain('<option value="/m" selected');
  });
});

describe("claude settings", () => {
  test("rows show source badges and what they override", () => {
    const out = html(table(false));
    for (const b of ["Local", "Project", "Managed"]) expect(out).toContain(b);
    expect(out).toContain("Overrides user");
  });

  test("a boolean row is an inline switch; other editable rows get an Edit button (the control lives in its dialog); locked rows show a lock and the reason", () => {
    const out = html(table(false));
    expect(out).toContain('role="switch"');
    expect(out).toContain('aria-label="spinnerTipsEnabled"');
    expect(out).not.toContain('aria-label="Edit spinnerTipsEnabled"');
    expect(out).toContain('aria-label="Edit effortLevel"');
    expect(out).not.toContain("Default:");
    expect(out).toContain('aria-label="Reset effortLevel to default"');
    expect(out).not.toContain('aria-label="Edit model"');
    expect(out).toContain("Set by managed settings");
    expect(out).toContain("Hooks on 1 event"); // a masked value can't be counted
    expect(count(out, 'role="switch"')).toBe(1);
  });

  test("read-only mode hides every control", () => {
    const out = html(table(true));
    expect(out).not.toContain("<select");
    expect(out).not.toContain("<input");
    expect(out).not.toContain('role="switch"');
    expect(out).not.toContain("Edit ");
    expect(out).not.toContain("Set by managed settings");
  });

  test("choosing Project shows the shared warning; Local and User do not", () => {
    expect(html(createElement(SaveTo, { scope: "project", hasProject: true, onChange: noop }))).toContain(SHARED_WARNING);
    expect(html(createElement(SaveTo, { scope: "local", hasProject: true, onChange: noop }))).not.toContain(SHARED_WARNING);
    const user = html(createElement(SaveTo, { scope: "user", hasProject: false, onChange: noop }));
    expect(user).not.toContain('value="project"');
  });

  test("an unset allowlisted key with no documented default says Claude Code's default and still gets its control", () => {
    const v = { ...view(), effective: [{ key: "language", value: undefined, source: null, overridden: [], editable: { type: "string", max: 40 }, lockedBy: null } satisfies EffectiveKey] };
    const out = html(createElement(SettingsTable, { view: v, readOnly: false, pending: null, onSave: noop }));
    expect(out).toContain(NOT_SET.replace("'", "&#x27;"));
    expect(out).not.toContain("Not set");
    expect(out).toContain('aria-label="Edit language"');
  });

  test("any pending write disables every control in the table", () => {
    const out = html(createElement(SettingsTable, { view: view(), readOnly: false, pending: "effortLevel", onSave: noop }));
    expect(count(out, 'aria-label="Edit ')).toBe(1);
    const controls = out.match(/<button[^>]*aria-label="(Edit [^"]*|Reset [^"]*|spinnerTipsEnabled)"[^>]*>/g)!;
    expect(controls.length).toBe(4); // Edit effortLevel, the two Resets, and the spinner-tips switch
    expect(controls.every((b) => b.includes("disabled"))).toBe(true);
  });

  test("the etag comes from writableEtags, never a read-only legacy row listed first; a kept etag means nothing changed", () => {
    const legacy = { scope: "local" as const, path: "/p/sub/.claude/settings.local.json", exists: true, etag: "legacy", error: null, readOnly: true, raw: {} };
    const before: SettingsView = { ...view(), sources: [legacy, ...view().sources], writableEtags: { local: "root", user: "e1" } };
    expect(etagForScope(before, "local")).toBe("root");
    expect(etagForScope({ ...view(), writableEtags: {} }, "local")).toBe("none");
    expect(noOpText(before, before, "local", "spinnerTipsEnabled")).toBe("Nothing changed — the value comes from local");
    expect(noOpText(before, { ...before, writableEtags: { local: "new" } }, "local", "spinnerTipsEnabled")).toBeNull();
  });

  test("a 412 maps to the Reload message and the notice offers Reload", () => {
    const err = claudeError(new ApiWriteError("PATCH", "/api/claude/settings", 412, "stale etag"));
    expect(err).toEqual({ text: STALE_TEXT, reload: true });
    expect(STALE_TEXT).toBe("Changed on disk. Reload");
    const out = html(createElement(ClaudeNotice, { notice: { tone: "danger", ...err }, onClose: noop, onReload: noop }));
    expect(out).toContain("Changed on disk. Reload");
    expect(out).toContain(">Reload<");
    expect(claudeError(new ApiWriteError("POST", "/x", 503, "install-claude")).text).toBe(NO_CLI_TEXT);
    expect(claudeError(new ApiWriteError("PATCH", "/x", 409, "set by claude-manager")).text).toBe("set by claude-manager");
  });
});

describe("claude CLAUDE.md", () => {
  const md = (name: string, over: Partial<MdEntry> = {}): MdEntry => ({ id: name, kind: "claude-md", name, scope: "user", path_display: `~/${name}`, bytes: 2048, lines: 42, description: null, flags: [], editable: false, ...over });
  const file = (over: Partial<FileView> = {}): FileView => ({ id: "x", text: "# hi", etag: "e", editable: true, masked: false, reason: null, ...over });

  test("imports indent by depth; Edit only on editable rows", () => {
    expect(indentOf(undefined)).toBe("pl-0");
    expect(indentOf(2)).toBe("pl-8");
    expect(indentOf(99)).toBe("pl-16");
    const out = html(createElement(MemoryList, { entries: [md("CLAUDE.md", { editable: true }), md("a.md", { kind: "import", depth: 2 })], readOnly: false, selected: null, onOpen: noop }));
    expect(out).toContain("pl-8");
    expect(out).toContain("42 lines · 2.0 KB");
    expect(sizeText({ lines: 1, bytes: 5 })).toBe("1 line · 5 B");
    expect(sizeText({ lines: 0, bytes: 5 })).toBe("5 B"); // missing or too large: no line count
    expect(count(out, ">Edit<")).toBe(1);
    expect(count(out, ">View<")).toBe(1);
    expect(html(createElement(MemoryList, { entries: [md("CLAUDE.md", { editable: true })], readOnly: true, selected: null, onOpen: noop }))).not.toContain(">Edit<");
  });
});
