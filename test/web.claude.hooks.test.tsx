import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { HookRow, McpServer } from "../src/server/claude.types.ts";
import { eventText, groupByOwner, hookCount, hookOwner, HooksList, hookItem, MANAGED_TITLE, OWN_HOOKS } from "../src/web/components/claude.hooks.group.tsx";
import { hooksIn } from "../src/web/components/claude.settings.group.tsx";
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
  test("groups by who the hook is from, one heading each, in first-seen order", () => {
    expect(groupByOwner(hooks.filter((h) => !h.ours)).map(([p, r]) => [p, r.length])).toEqual([[OWN_HOOKS, 3]]);
    expect(list(false).match(/lucide-webhook.*?<\/svg><span class="min-w-0">Your own hooks /g)).toHaveLength(1);
  });

  test("group names: an app's own folder or bundle, a plugin, else your own hooks; never a shell word", () => {
    const script = 'if [ -n "$ORCA_URL" ]; then ~/.orca/bin/notify.sh; fi';
    expect(hookOwner(hook({ summary: script, detail: script }))).toBe("From Orca");
    expect(hookOwner(hook({ detail: "/Applications/Warp.app/Contents/MacOS/hook --x" }))).toBe("From Warp");
    expect(hookOwner(hook({ plugin: "lint-kit@acme" }))).toBe("From the lint-kit plugin");
    expect(hookOwner(hook({ summary: "if true; then :; fi", detail: "if true; then :; fi" }))).toBe(OWN_HOOKS);
    expect(hookOwner(hook({ summary: "~/.local/bin/jcode hook", detail: "~/.local/bin/jcode hook" }))).toBe("From jcode");
    expect(hookOwner(ours)).toBe(MANAGED_TITLE);
    const out = list(false, [hook({ summary: script, detail: script }), hook({ summary: script, detail: script, event: "Stop", matcher: null, index: 1 })]);
    expect(out).toContain("From Orca");
    expect(out).toContain("Runs at 2 moments, such as before each tool: shell commands only and when Claude finishes a reply.");
    expect(out).not.toMatch(/Runs if|Runs \w+ \(/);
  });

  test("a row names when it fires in plain words; a matcher becomes plain words, never a regex", () => {
    expect(eventText({ event: "Stop", matcher: null })).toBe("when Claude finishes a reply");
    expect(eventText({ event: "PreToolUse", matcher: "*" })).toBe("before each tool");
    expect(eventText({ event: "PreToolUse", matcher: "Bash" })).toBe("before each tool: shell commands only");
    expect(eventText({ event: "PreToolUse", matcher: "^(Read|Grep|Glob)$" })).toBe("before each tool: file reading only");
    expect(eventText({ event: "PreToolUse", matcher: "Edit|Write|Bash|WebFetch|Task" })).toBe("before each tool: file editing, shell commands, web and others only");
    expect(eventText({ event: "SessionStart", matcher: "startup|resume" })).toBe("when a session starts: first starts, resumed sessions only");
    expect(eventText({ event: "PostCompact", matcher: null })).toBe("after the chat is compacted");
    expect(eventText({ event: "Elicitation", matcher: null })).toBe("when Claude asks you for input");
    for (const m of ["^(Read|Grep)$", "mcp__.*", "startup|resume|clear|compact"]) expect(eventText({ event: "PreToolUse", matcher: m })).not.toMatch(/[\^$|()*\\]|mcp__/);
    expect(list(false)).not.toContain("All tools");
  });

  test("managed rows with the same title merge into one, with how many", () => {
    const same = [0, 1, 2].map((i) => ({ ...ours, event: "PreToolUse", matcher: "^(Read|Grep)$", index: i }));
    const out = list(false, same);
    expect(out).toContain(`${MANAGED_TITLE} (3)`);
    expect(out).toContain("Safety check before each tool: file reading only (3)");
    expect(out.match(/<li/g)).toHaveLength(1);
    expect(out).not.toContain("^(");
  });

  test("the Settings line counts hooks the way the Hooks tab does", () => {
    const merged = [{ value: { matcher: "x", hooks: [{}, {}] }, source: "user" }, { value: { hooks: [{}] }, source: "project" }];
    expect(hooksIn(merged)).toBe(3);
    expect(hooksIn([{ hooks: [{}] }])).toBe(1);
    expect(hooksIn("x")).toBe(0);
    expect(hookCount(1)).toBe("1 hook");
    expect(hookCount(17)).toBe("17 hooks");
  });

  test("the full masked command sits behind Show command", () => {
    expect(hookItem(hook(), { readOnly: false, busy: false, onAskRemove: noop }).name).toBe("Before each tool: shell commands only");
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
    expect(out).toContain('aria-label="Remove hook: Your script before each tool: shell commands only"');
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
