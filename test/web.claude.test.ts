import { describe, expect, test } from "bun:test";
import { createElement, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { ClaudeProject, EffectiveKey, FileView, HookRow, McpServer, MdEntry, PluginsView, SettingsView } from "../src/server/claude.types.ts";
import { ConfirmDialog } from "../src/web/components/confirm.dialog.tsx";
import { FileBody, KEPT_DRAFT_TEXT } from "../src/web/components/claude.file.panel.tsx";
import { HooksTable, SCOPE_NOTE } from "../src/web/components/claude.hooks.tsx";
import { McpTable, MCP_HINT, SESSION_OFF_HINT } from "../src/web/components/claude.mcp.tsx";
import { MemoryList, indentOf, sizeText } from "../src/web/components/claude.memory.tsx";
import { CLI_MISSING, PluginsPanel, RELOAD_HINT, UNINSTALL_BODY } from "../src/web/components/claude.plugins.tsx";
import { NOT_SET, SettingsTable } from "../src/web/components/claude.settings.tsx";
import { SaveTo, SHARED_WARNING } from "../src/web/components/claude.settings.control.tsx";
import { SkillState, PLUGIN_MANAGED } from "../src/web/components/claude.skills.tsx";
import { ClaudeTabs, ProjectPicker } from "../src/web/components/claude.tabs.tsx";
import { ClaudeNotice } from "../src/web/components/claude.ui.tsx";
import { ApiWriteError } from "../src/web/lib/api.write.ts";
import { claudeError, etagForScope, noOpText, normHooks, NO_CLI_TEXT, STALE_TEXT } from "../src/web/lib/claude.api.ts";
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
    expect(CLAUDE_TABS.map((t) => t.label)).toEqual(["Settings", "Skills", "Plugins", "Commands", "MCP", "Hooks", "CLAUDE.md"]);
    expect(parseTab("hooks")).toBe("hooks");
    expect(parseTab("nope")).toBe("settings");
    expect(parseTab(null)).toBe("settings");
    expect(parseProject("")).toBeUndefined();
    expect(parseProject("/a b")).toBe("/a b");
  });

  test("hrefs keep the project, drop the default tab", () => {
    expect(claudeHref("settings")).toBe("#/claude");
    expect(claudeHref("mcp", "/a b")).toBe("#/claude?tab=mcp&project=%2Fa+b");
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
    expect(pick.indexOf("All projects (user)")).toBeLessThan(pick.indexOf("mgr (manager)"));
    expect(pick.indexOf("mgr (manager)")).toBeLessThan(pick.indexOf("recent"));
    expect(pick).toContain('<option value="/m" selected');
  });
});

describe("claude settings", () => {
  test("rows show source badges and what they override", () => {
    const out = html(table(false));
    for (const b of ["Local", "Project", "Managed", "claude-manager"]) expect(out).toContain(b);
    expect(out).toContain("overrides user");
  });

  test("editable rows get a switch or select; locked rows show a lock and the reason", () => {
    const out = html(table(false));
    expect(out).toContain('role="switch"');
    expect(out).toContain('aria-label="effortLevel"');
    expect(out).toContain("Set by managed settings");
    expect(out).toContain("Set by claude-manager; change it on the Agents or Policy page");
    expect(count(out, 'role="switch"')).toBe(1);
  });

  test("read-only mode hides every control", () => {
    const out = html(table(true));
    expect(out).not.toContain("<select");
    expect(out).not.toContain("<input");
    expect(out).not.toContain('role="switch"');
    expect(out).not.toContain("Set by managed settings");
  });

  test("choosing Project shows the shared warning; Local and User do not", () => {
    expect(html(createElement(SaveTo, { scope: "project", hasProject: true, onChange: noop }))).toContain(SHARED_WARNING);
    expect(html(createElement(SaveTo, { scope: "local", hasProject: true, onChange: noop }))).not.toContain(SHARED_WARNING);
    const user = html(createElement(SaveTo, { scope: "user", hasProject: false, onChange: noop }));
    expect(user).not.toContain('value="project"');
  });

  test("an unset allowlisted key says not set and still gets its control", () => {
    const v = { ...view(), effective: [{ key: "language", value: undefined, source: null, overridden: [], editable: { type: "string", max: 40 }, lockedBy: null } satisfies EffectiveKey] };
    const out = html(createElement(SettingsTable, { view: v, readOnly: false, pending: null, onSave: noop }));
    expect(out).toContain(NOT_SET);
    expect(out).toContain('aria-label="language"');
  });

  test("any pending write disables every control in the table", () => {
    const out = html(createElement(SettingsTable, { view: view(), readOnly: false, pending: "effortLevel", onSave: noop }));
    expect(out).toMatch(/role="switch"[^>]*disabled/);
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

describe("claude skills", () => {
  const skill = (over: Partial<MdEntry> = {}): MdEntry => ({ id: "s1", kind: "skill", name: "review", scope: "user", path_display: "~/.claude/skills/review", bytes: 10, lines: 1, description: null, flags: [], editable: false, ...over });

  test("user skills get a switch; plugin skills say who manages them; read-only shows plain text", () => {
    expect(html(createElement(SkillState, { e: skill(), readOnly: false, busy: false, onToggle: noop }))).toContain('role="switch"');
    expect(html(createElement(SkillState, { e: skill({ scope: "plugin" }), readOnly: false, busy: false, onToggle: noop }))).toContain(PLUGIN_MANAGED);
    const ro = html(createElement(SkillState, { e: skill({ override: "off" }), readOnly: true, busy: false, onToggle: noop }));
    expect(ro).not.toContain("switch");
    expect(ro).toContain("off");
  });
});

describe("claude plugins", () => {
  const pv = (over: Partial<PluginsView> = {}): PluginsView => ({
    cli: "ok", marketplaces: [], cachedAt: null,
    installed: [{ id: "a@mkt", version: "1.0.0", scope: "user", enabled: true, errors: ["load failed"], notes: ["needs reload"], mcp: [], projectPath: null }],
    available: [{ id: "b@mkt", marketplace: "mkt", description: "does b", version: "2.0" }],
    ...over,
  });
  const panel = (view: PluginsView, readOnly = false, pending: string | null = null, extra: Record<string, unknown> = {}) =>
    ({ view, readOnly, pending, onAction: noop, onAskUninstall: noop, ...extra }) as never;

  test("a missing CLI shows the empty state and nothing else", () => {
    const out = html(createElement(PluginsPanel, panel(pv({ cli: "missing", installed: [], available: [] }))));
    expect(out).toContain(CLI_MISSING);
    expect(CLI_MISSING).toBe("Claude Code CLI not found on PATH");
    expect(out).not.toContain("Install");
  });

  test("installed rows: switch, error and note badges, Uninstall; browse has Install, a scope select and the reload hint", () => {
    const out = html(createElement(PluginsPanel, panel(pv())));
    expect(out).toContain("load failed");
    expect(out).toContain("needs reload");
    expect(out).toContain(">Uninstall<");
    expect(out).toContain(">Install<");
    expect(out).toContain('aria-label="Scope for b@mkt"');
    expect(out).toContain(RELOAD_HINT);
  });

  test("Uninstall asks first: the click opens the confirm and the dialog says data is kept", () => {
    const asked: string[] = [];
    const tree = PluginsPanel(panel(pv(), false, null, { onAskUninstall: (id: string) => asked.push(id) }) as never);
    const uninstall = clickables(tree).find((c) => c.props.children === "Uninstall" || (Array.isArray(c.props.children) && c.props.children.includes("Uninstall")));
    expect(uninstall).toBeDefined();
    uninstall!.props.onClick?.({});
    expect(asked).toEqual(["a@mkt"]);
    const dlg = html(createElement(ConfirmDialog, { open: true, title: "Uninstall a@mkt?", body: UNINSTALL_BODY, confirmLabel: "Uninstall", destructive: true, onConfirm: noop, onCancel: noop }));
    expect(dlg).toContain("data is kept");
  });

  test("a pending install or uninstall shows a working state and disables the buttons", () => {
    const out = html(createElement(PluginsPanel, panel(pv(), false, "install:b@mkt")));
    expect(out).toContain("Installing…");
    expect(out).toContain("this can take a few seconds");
    expect(out).toContain("disabled");
    expect(html(createElement(PluginsPanel, panel(pv(), false, "uninstall:a@mkt")))).toContain("Uninstalling…");
  });

  test("read-only mode hides switches and every button", () => {
    const out = html(createElement(PluginsPanel, panel(pv(), true)));
    expect(out).not.toContain("<button");
    expect(out).not.toContain("<select");
    expect(out).toContain("Enabled");
  });
});

describe("claude mcp", () => {
  const srv = (name: string, over: Partial<McpServer> = {}): McpServer => ({ name, scope: "user", transport: "stdio", target: "npx srv", env: { KEY: "[masked]" }, headers: {}, status: "configured", toggle: false, ...over });
  const servers = [srv("proj", { scope: "project", toggle: true }), srv("usr"), srv("loc", { scope: "local" })];
  const mcp = (readOnly: boolean) => html(createElement(McpTable, { servers, readOnly, pending: null, onToggle: noop }));

  test("only toggle rows get a switch; the rest show the /mcp hint; env values stay masked", () => {
    const out = mcp(false);
    expect(count(out, 'role="switch"')).toBe(1);
    expect(count(out, MCP_HINT)).toBe(2);
    expect(out).toContain("KEY=[masked]");
  });

  test("a project server turned off with /mcp shows its approval switch on plus the session hint; pending disables it", () => {
    const off = [srv("proj", { scope: "project", toggle: true, status: "disabled" })];
    const out = html(createElement(McpTable, { servers: off, readOnly: false, pending: "other", onToggle: noop }));
    expect(out).toContain('aria-checked="true"');
    expect(out).toContain(SESSION_OFF_HINT);
    expect(out).toMatch(/role="switch"[^>]*disabled/);
  });

  test("read-only hides the switch", () => {
    const out = mcp(true);
    expect(out).not.toContain('role="switch"');
    expect(out).toContain(">On<");
  });
});

describe("claude hooks", () => {
  const hook = (over: Partial<HookRow> = {}): HookRow => ({ event: "PreToolUse", matcher: "Bash", type: "command", summary: "echo hi", scope: "user", group: 0, index: 0, ours: false, removable: true, ...over });
  const hooks = [hook(), hook({ ours: true, removable: false, summary: "claude-manager hook", group: 1 })];

  test("our hooks carry the badge and a Policy link and have no Remove; others can be removed", () => {
    const out = html(createElement(HooksTable, { hooks, readOnly: false, onAskRemove: noop }));
    expect(out).toContain("claude-manager");
    expect(out).toContain('href="#/policy"');
    expect(count(out, "<button")).toBe(1);
  });

  test("Remove hands the row to the confirm; read-only hides the column", () => {
    const asked: HookRow[] = [];
    const tree = HooksTable({ hooks, readOnly: false, onAskRemove: (h) => asked.push(h) });
    clickables(tree).forEach((c) => c.props.onClick?.({}));
    expect(asked).toHaveLength(1);
    expect(asked[0]!.summary).toBe("echo hi");
    expect(html(createElement(HooksTable, { hooks, readOnly: true, onAskRemove: noop }))).not.toContain("<button");
    expect(html(createElement(HooksTable, { hooks, readOnly: false, busy: true, onAskRemove: noop }))).toMatch(/<button[^>]*disabled/);
  });

  test("the scope note says plugin and frontmatter hooks are not listed", () => {
    expect(SCOPE_NOTE).toBe("Hooks from plugins and from skill or agent frontmatter are not listed yet.");
  });

  test("normHooks takes rows plus etags, or a bare array", () => {
    expect(normHooks({ hooks: [hook()], etags: { user: "e" } }).etags.user).toBe("e");
    expect(normHooks([hook()]).hooks).toHaveLength(1);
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

  test("an editable file shows a textarea and Save; read-only shows plain text only", () => {
    const edit = html(createElement(FileBody, { file: file(), canEdit: true, busy: false, onSave: noop }));
    expect(edit).toContain("<textarea");
    expect(edit).toContain(">Save file<");
    const ro = html(createElement(FileBody, { file: file(), canEdit: false, busy: false, onSave: noop }));
    expect(ro).not.toContain("<textarea");
    expect(ro).toContain("<pre");
  });

  test("a draft kept across a 412 Reload seeds the textarea and says it was based on an older version", () => {
    const out = html(createElement(FileBody, { file: file({ etag: "new" }), canEdit: true, busy: false, draft: "# my edit", kept: true, onSave: noop }));
    expect(out).toContain("# my edit");
    expect(out).toContain(KEPT_DRAFT_TEXT);
    expect(html(createElement(FileBody, { file: file(), canEdit: true, busy: false, onSave: noop }))).not.toContain(KEPT_DRAFT_TEXT);
  });

  test("a masked file shows its reason, never a textarea, and renders text as escaped plain text", () => {
    const reason = "looks like it holds a secret; edit it in your editor";
    const out = html(createElement(FileBody, { file: file({ editable: false, masked: true, reason, text: "<img src=x onerror=alert(1)> [masked]" }), canEdit: true, busy: false, onSave: noop }));
    expect(out).toContain(reason);
    expect(out).not.toContain("<textarea");
    expect(out).not.toContain("<img");
    expect(out).toContain("&lt;img");
  });
});
