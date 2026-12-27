import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { ClaudeStatus } from "../src/host/claude.version.host.ts";
import { VersionBody } from "../src/web/components/claude.version.card.tsx";
import { CLAUDE_HOST_DOWN_TEXT, claudeVersionView, type ClaudeVersionReply } from "../src/web/lib/claude.version.client.ts";

// test-only fixtures
const status: ClaudeStatus = {
  path: "/usr/local/bin/claude", version: "2.1.0", method: "native", checkedAt: null, error: null, rule: null, floor: "2.0.0",
  installs: [
    { path: "/usr/local/bin/claude", method: "native", version: "2.1.0", wins: true },
    { path: "/opt/homebrew/bin/claude", method: "brew", version: "2.0.5", wins: false },
  ],
};
// What hostDownOk sends for a GET while the host is down (api.routes.ts).
const hostDown = { hostDown: true, error: "host is not running", action: "start-host" } as ClaudeVersionReply;
const body = (reply: ClaudeVersionReply) =>
  renderToStaticMarkup(createElement(VersionBody, { view: claudeVersionView(reply), busy: false, readOnly: false, error: null, onRecheck: () => {} }));

describe("Claude Code version card", () => {
  test("a host-down reply maps to host-down, not a status", () => {
    expect(claudeVersionView(hostDown)).toEqual({ kind: "host-down" });
    expect(claudeVersionView(status)).toEqual({ kind: "status", status });
  });

  test("renders the host-down note without throwing", () => {
    let out = "";
    expect(() => { out = body(hostDown); }).not.toThrow();
    expect(out).toContain(CLAUDE_HOST_DOWN_TEXT);
    expect(out).not.toContain("Re-check");
  });

  test("version, auto-update and last check share one line; updating is the quiet button", () => {
    const out = renderToStaticMarkup(createElement(VersionBody, { view: claudeVersionView(status), busy: false, readOnly: false, error: null, onRecheck: () => {}, auto: { state: "on", text: "Auto-updates: on" }, onUpdateNow: () => {} }));
    expect(out.match(/<p[^>]*>.*?<\/p>/)?.[0]).toMatch(/2\.1\.0.*Auto-updates: on.*Not checked yet/);
    expect(out).toMatch(/data-variant="ghost"[^>]*>Update if newer|hover:bg-[^"]*"[^>]*>Update if newer/);
  });

  test("the normal status still renders the binary, Re-check and every install", () => {
    const out = body(status);
    expect(out).toContain("/usr/local/bin/claude");
    expect(out).toContain("2.1.0");
    expect(out).toContain("Re-check");
    expect(out).toContain("Every Claude Code on this computer (2)");
    expect(out).not.toContain(CLAUDE_HOST_DOWN_TEXT);
  });

  test("checking and updating show their moving mark; at rest nothing moves", () => {
    const at = (over: { busy?: boolean; updating?: boolean }) =>
      renderToStaticMarkup(createElement(VersionBody, { view: claudeVersionView(status), busy: false, readOnly: false, error: null, onRecheck: () => {}, onUpdateNow: () => {}, ...over }));
    expect(at({ busy: true })).toContain('data-act="look"');
    expect(at({ updating: true })).toContain('data-act="tool"');
    expect(at({})).not.toContain("data-act=");
  });
});
