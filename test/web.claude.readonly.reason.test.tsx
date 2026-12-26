import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { ClaudeStatus } from "../src/host/claude.version.host.ts";
import { mcpWhyReadOnly, type McpServer } from "../src/server/claude.types.ts";
import { mcpItems } from "../src/web/components/claude.mcp.tsx";
import { autoUpdateInfo, VersionBody } from "../src/web/components/claude.version.card.tsx";
import { claudeVersionView } from "../src/web/lib/claude.version.client.ts";

// test-only fixture
const srv = (scope: McpServer["scope"], over: Partial<McpServer> = {}): McpServer => ({ name: "files", scope, transport: "stdio", target: "x", env: {}, headers: {}, status: "configured", toggle: false, ...over });

describe("MCP rows say why they have no switch", () => {
  test("user, plugin and shadowed rows get a reason; a project row gets none", () => {
    expect(mcpWhyReadOnly(srv("user"))).toContain("claude mcp remove files");
    expect(mcpWhyReadOnly(srv("plugin"))).toContain("Plugins tab");
    expect(mcpWhyReadOnly(srv("project"))).toBeNull();
    expect(mcpWhyReadOnly(srv("local", { name: "a;rm" }))).toContain("claude mcp remove arm");
    const items = mcpItems([srv("user")], { readOnly: false, pending: null, onToggle: () => {} });
    expect(renderToStaticMarkup(createElement("div", null, items[0]!.actions))).toContain("Read-only: Remove it with");
  });
});

describe("auto-update status", () => {
  test("native and npm are on, env turns it off, brew is manual until opted in", () => {
    const none = new Set<string>();
    expect(autoUpdateInfo("native", none)?.state).toBe("on");
    expect(autoUpdateInfo("npm", new Set(["DISABLE_AUTOUPDATER"]))?.state).toBe("off");
    expect(autoUpdateInfo("native", new Set(["DISABLE_UPDATES"]))?.state).toBe("off");
    expect(autoUpdateInfo("brew", none)?.state).toBe("manual");
    expect(autoUpdateInfo("brew", new Set(["CLAUDE_CODE_PACKAGE_MANAGER_AUTO_UPDATE"]))?.state).toBe("on");
    expect(autoUpdateInfo(null, none)).toBeNull();
  });

  test("the card shows Update now, the status line and a Turn on button for brew", () => {
    const status: ClaudeStatus = { path: "/opt/homebrew/bin/claude", version: "2.1.0", method: "brew", checkedAt: null, error: null, rule: null, floor: "2.0.0", installs: [] };
    const out = renderToStaticMarkup(createElement(VersionBody, { view: claudeVersionView(status), busy: false, readOnly: false, error: null, onRecheck: () => {}, auto: autoUpdateInfo("brew", new Set()), onTurnOn: () => {}, onUpdateNow: () => {} }));
    expect(out).toContain("Update if newer");
    expect(out).toContain("Auto-updates: manual");
    expect(out).toContain("Turn on");
  });
});
