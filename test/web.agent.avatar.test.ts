import { expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AgentAvatar } from "../src/web/components/agent.avatar.tsx";
import { avatarKind } from "../src/web/lib/agent.avatar.ts";

const html = (props: Parameters<typeof AgentAvatar>[0]) => renderToStaticMarkup(createElement(AgentAvatar, props));
const PRESETS = ["manager", "architect", "researcher", "coder", "reviewer", "writer", "steward", "releaser", "tester", "debugger", "seo", "toolsmith", "critic"];

test("avatarKind covers all 13 presets, case-insensitively", () => {
  for (const r of PRESETS) {
    expect(avatarKind(r)).toBe(r as never);
    expect(avatarKind(r.toUpperCase())).toBe(r as never);
  }
  expect(avatarKind(" Coder ")).toBe("coder");
});

test("avatarKind: unknown, custom and built-in agents are default; main follows manager", () => {
  for (const r of ["", "default", "Explore", "general-purpose", "my-custom", "subagent"]) expect(avatarKind(r)).toBe("default");
  expect(avatarKind("main")).toBe("default");
  expect(avatarKind("main", { manager: true })).toBe("manager");
});

test("each kind renders its own data-avatar and person, with eyes the page can close", () => {
  const kinds = [...PRESETS, "Explore"];
  const out = kinds.map((r) => html({ role: r }));
  expect(new Set(out.map((h) => /data-avatar="([^"]+)"/.exec(h)![1])).size).toBe(14);
  expect(new Set(out.map((h) => /data-bot="([^"]+)"/.exec(h)![1])).size).toBe(14);
  expect(out.every((h) => h.includes("data-eyes") && h.includes('data-s="idle"'))).toBe(true);
});

test("accessible name: 'Cody, the coder' for presets, '<name> agent' for custom, aria-hidden when decorative", () => {
  const a = html({ role: "coder" });
  expect(a).toContain('role="img"');
  expect(a).toContain('aria-label="Cody, the coder"');
  expect(html({ role: "main", manager: true })).toContain('aria-label="Max, the manager"');
  const c = html({ role: "ui-ux" });
  expect(c).toContain('aria-label="ui-ux agent"');
  expect(c).toContain(">U</text>");
  expect(html({ role: "" })).toContain('aria-label="Agent"');
  const d = html({ role: "coder", decorative: true });
  expect(d).toContain('aria-hidden="true"');
  expect(d).not.toContain("aria-label");
  expect(d).not.toContain('role="img"');
});

test("size applies to width and height; default is 32", () => {
  expect(html({ role: "coder", size: 48 })).toContain('width="48" height="48"');
  expect(html({ role: "coder" })).toContain('width="32" height="32"');
  expect(html({ role: "coder", className: "x" })).toContain("x");
});

test("tile colour: as drawn for a preset and main, hashed ext for custom", () => {
  expect(html({ role: "coder" })).toContain('fill="#b6f0c8"');
  expect(html({ role: "Explore" })).toMatch(/var\(--ext-\d\)/);
  expect(html({ role: "main" })).toContain('fill="#f1ede2"');
});

test("a chosen face (icon) replaces the role's bot and colour; the label stays the agent's; a bad ref falls back", () => {
  const out = html({ role: "ui-ux", icon: "bot:wizard:teal", size: 48 });
  expect(out).toContain('data-bot="wizard"');
  expect(out).toContain("var(--bot-teal)");
  expect(out).toContain('aria-label="ui-ux agent"');
  expect(out).not.toContain(">U</text>");
  expect(html({ role: "coder", icon: "bot:king:amber" })).toContain('data-bot="king"');
  expect(html({ role: "coder", icon: "nope" })).toContain('data-bot="coder"');
  expect(html({ role: "ui-ux", icon: null })).toContain('data-bot="default"');
});
