import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { HookRow, McpServer } from "../src/server/claude.types.ts";
import { eventText, groupByPurpose, HooksList, hookItem, MANAGED_TITLE } from "../src/web/components/claude.hooks.group.tsx";
import { SCOPE_NOTE } from "../src/web/components/claude.hooks.tsx";
import { mcpItems, SESSION_OFF_HINT } from "../src/web/components/claude.mcp.tsx";
import { ClaudeList } from "../src/web/components/claude.list.tsx";
import { normHooks } from "../src/web/lib/claude.api.ts";

// test-only fixtures
const html = (el: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(el);
const noop = () => {};
const hook = (over: Partial<HookRow> = {}): HookRow => ({ event: "PreToolUse", matcher: "Bash", type: "command", summary: "/usr/bin/echo hi", detail: "~/bin/echo hi --long", scope: "user", group: 0, index: 0, ours: false, removable: true, ...over });
const ours = hook({ ours: true, removable: false, summary: "claude-manager hook pre-tool-use", detail: "claude-manager hook pre-tool-use", event: "Stop" });
const hooks = [hook(), hook({ event: "Stop", matcher: null, index: 1 }), hook({ matcher: "*", index: 2 }), ours];
const list = (readOnly: boolean, rows = hooks) => html(createElement(HooksList, { hooks: rows, readOnly, onAskRemove: noop }));

describe("hooks tab list", () => {
  test("groups by what the hook runs, one heading each, in first-seen order", () => {
    expect(groupByPurpose(hooks.filter((h) => !h.ours)).map(([p, r]) => [p, r.length])).toEqual([["Runs echo", 3]]);
    expect(list(false).match(/<h3[^>]*>Runs echo /g)).toHaveLength(1);
  });

  test("a row names when it fires in plain words; a real matcher is kept, no matcher or * adds nothing", () => {
    expect(eventText({ event: "Stop", matcher: null })).toBe("when Claude finishes a reply");
    expect(eventText({ event: "PreToolUse", matcher: "*" })).toBe("before each tool");
    expect(eventText({ event: "PreToolUse", matcher: "Bash" })).toBe("before each tool (only Bash)");
    expect(list(false)).not.toContain("All tools");
  });

  test("the full masked command sits behind Show command", () => {
    expect(hookItem(hook(), { readOnly: false, busy: false, onAskRemove: noop }).name).toBe("Before each tool (only Bash)");
    const out = list(false);
    expect(out).toContain("Show command");
    expect(out).not.toContain("--long"); // collapsed until opened
  });

  test("managed hooks are in a collapsed group with the Policy link and no menu", () => {
    const out = list(false);
    expect(out).toContain(`${MANAGED_TITLE} (1)`);
    expect(out).toMatch(/<details(?![^>]*\bopen\b)/);
    expect(out).toContain("Change in Protection settings");
    expect(out).toContain('href="#/settings/protection"');
    const managedOnly = list(false, [ours]);
    expect(managedOnly).not.toContain("Remove hook");
    expect(managedOnly).not.toContain("<h3");
  });

  test("Remove is a visible button that names the hook in plain words; read-only and unremovable rows have none", () => {
    const item = hookItem(hook(), { readOnly: false, busy: false, onAskRemove: noop });
    const out = html(createElement(ClaudeList, { items: [item], label: "x" }));
    expect(out).toContain('aria-label="Remove hook: Runs echo before each tool (only Bash)"');
    expect(out).not.toContain("More actions for");
    expect(hookItem(hook({ removable: false }), { readOnly: false, busy: false, onAskRemove: noop }).actions).toBeUndefined();
    expect(hookItem(hook(), { readOnly: true, busy: false, onAskRemove: noop }).actions).toBeUndefined();
    expect(list(true)).not.toContain("Remove hook");
  });

  test("no absolute home path reaches the page", () => {
    expect(list(false, [hook({ summary: "~/bin/run.sh", detail: "~/bin/run.sh" })])).not.toContain("/Users/");
  });

  test("scope note and normHooks", () => {
    expect(SCOPE_NOTE).toBe("Hooks that come with plugins, skills or agents are not listed here yet.");
    expect(normHooks({ hooks: [hook()], etags: { user: "e" } }).etags.user).toBe("e");
    expect(normHooks([hook()]).hooks).toHaveLength(1);
  });
});

describe("mcp tab list", () => {
  const srv = (name: string, over: Partial<McpServer> = {}): McpServer => ({ name, scope: "user", transport: "stdio", target: "npx srv", env: { KEY: "[masked]" }, headers: { Authorization: "[masked]" }, status: "configured", toggle: false, ...over });
  const render = (servers: McpServer[], readOnly = false, pending: string | null = null) =>
    html(createElement(ClaudeList, { label: "MCP", items: mcpItems(servers, { readOnly, pending, onToggle: noop }) }));

  test("status badges are plain text, and a shadowed row names the scope that wins", () => {
    const out = render([
      srv("a", { scope: "project", toggle: true, status: "pending-approval" }),
      srv("b", { scope: "project", toggle: true, status: "rejected" }),
      srv("dup", { scope: "local" }),
      srv("dup", { scope: "user", status: "shadowed" }),
    ]);
    for (const text of ["Needs approval", "Rejected", "Shadowed by local"]) expect(out).toContain(text);
    expect(out).not.toContain("pending-approval");
  });

  test("env and header names show, values never", () => {
    const out = render([srv("a", { env: { KEY: "secret-value" }, headers: { Authorization: "secret-header" } })]);
    expect(out).toContain("Env: KEY");
    expect(out).toContain("Headers: Authorization");
    expect(out).not.toContain("secret-value");
    expect(out).not.toContain("secret-header");
  });

  test("only .mcp.json rows get a switch; read-only hides it; a busy write disables it", () => {
    const rows = [srv("proj", { scope: "project", toggle: true }), srv("usr")];
    expect(render(rows).split('role="switch"')).toHaveLength(2);
    expect(render(rows, true)).not.toContain('role="switch"');
    expect(render(rows, false, "other")).toMatch(/role="switch"[^>]*disabled/);
  });

  test("a server turned off with /mcp keeps its switch on and shows the hint", () => {
    const out = render([srv("proj", { scope: "project", toggle: true, status: "disabled" })]);
    expect(out).toContain('aria-checked="true"');
    expect(out).toContain(SESSION_OFF_HINT);
  });

  test("transport chip and target render; no absolute home path", () => {
    const out = render([srv("a", { transport: "http", target: "~/bin/srv" })]);
    expect(out).toContain(">http<");
    expect(out).toContain("~/bin/srv");
    expect(out).not.toContain("/Users/");
  });
});
