import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { HookRow, McpServer } from "../src/server/claude.types.ts";
import { SHARED_WARNING } from "../src/web/components/claude.settings.control.tsx";
import { EnvAdd } from "../src/web/components/claude.env.tsx";
import { filterHooks, NO_MATCHES } from "../src/web/components/claude.hooks.group.tsx";
import { filterServers } from "../src/web/components/claude.mcp.tsx";

// test-only fixtures
const hook = (o: Partial<HookRow>): HookRow => ({ event: "PreToolUse", matcher: "Bash", type: "command", summary: "echo hi", detail: "echo hi", scope: "user", group: 0, index: 0, ours: false, removable: true, ...o });
const hooks = [hook({}), hook({ event: "Stop", matcher: null, summary: "say done", scope: "project" }), hook({ event: "Notify", matcher: "Write", summary: "ping", scope: "plugin", plugin: "acme" })];
const server = (o: Partial<McpServer>): McpServer => ({ name: "files", scope: "user", transport: "stdio", target: "node server.js", env: {}, headers: {}, status: "configured", toggle: false, ...o });
const servers = [server({}), server({ name: "web", transport: "http", target: "https://x.test/mcp", scope: "project" })];

describe("hooks search", () => {
  test("matches event, matcher, summary and source; every word must match", () => {
    expect(filterHooks(hooks, "stop")).toHaveLength(1);
    expect(filterHooks(hooks, "bash")).toHaveLength(1);
    expect(filterHooks(hooks, "say")).toHaveLength(1);
    expect(filterHooks(hooks, "acme")).toHaveLength(1);
    expect(filterHooks(hooks, "project")).toHaveLength(1);
    expect(filterHooks(hooks, "bash user")).toHaveLength(1);
    expect(filterHooks(hooks, "stop user")).toHaveLength(0);
    expect(filterHooks(hooks, "")).toHaveLength(3);
  });
  test("an empty result reads No matches. Clear the search.", () => {
    expect(filterHooks(hooks, "zzz")).toHaveLength(0);
    expect(NO_MATCHES).toBe("No matches. Clear the search.");
  });
});

describe("MCP search", () => {
  test("matches name, transport, target and scope", () => {
    expect(filterServers(servers, "web").map((s) => s.name)).toEqual(["web"]);
    expect(filterServers(servers, "stdio").map((s) => s.name)).toEqual(["files"]);
    expect(filterServers(servers, "x.test").map((s) => s.name)).toEqual(["web"]);
    expect(filterServers(servers, "project").map((s) => s.name)).toEqual(["web"]);
    expect(filterServers(servers, "nope")).toHaveLength(0);
  });
});

describe("Add env variable Save to", () => {
  const out = (hasProject: boolean) => renderToStaticMarkup(createElement(EnvAdd, { hasProject, busy: false, onSave: () => {} }));
  test("defaults to Local with a project and offers Local, Project and User", () => {
    const html = out(true);
    expect(html).toMatch(/type="radio"[^>]*checked=""[^>]*value="local"/);
    expect(html.match(/checked=""/g)).toHaveLength(1);
    expect(html).toContain("Project");
    expect(html).not.toContain(SHARED_WARNING);
  });
  test("without a project only User is offered, and it is checked", () => {
    const html = out(false);
    expect(html).toMatch(/checked=""[^>]*value="user"/);
    expect(html).not.toContain('value="local"');
  });
});
