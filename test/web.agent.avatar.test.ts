import { expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AgentAvatar } from "../src/web/components/agent.avatar.tsx";
import { avatarKind } from "../src/web/lib/agent.avatar.ts";

const html = (props: Parameters<typeof AgentAvatar>[0]) => renderToStaticMarkup(createElement(AgentAvatar, props));

test("avatarKind maps the seven roles, case-insensitively", () => {
  for (const r of ["manager", "architect", "coder", "reviewer", "researcher", "writer", "steward", "releaser"]) {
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

test("renders an img with an aria-label, or aria-hidden when decorative", () => {
  const a = html({ role: "coder" });
  expect(a).toContain('role="img"');
  expect(a).toContain('aria-label="Coder avatar"');
  expect(html({ role: "zzz" })).toContain('aria-label="Agent avatar"');
  const d = html({ role: "coder", decorative: true });
  expect(d).toContain('aria-hidden="true"');
  expect(d).not.toContain("aria-label");
  expect(d).not.toContain('role="img"');
});

test("badge per role: manager tie, architect hat, corner badge, none for default", () => {
  const m = html({ role: "manager" });
  expect(m).toContain('data-badge="tie"');
  expect(m).toContain('data-badge="corner"');
  expect(m).not.toContain('data-badge="hardhat"');
  expect(html({ role: "architect" })).toContain('data-badge="hardhat"');
  for (const r of ["coder", "reviewer", "researcher", "writer", "steward", "releaser"]) {
    const h = html({ role: r });
    expect(h).toContain('data-badge="corner"');
    expect(h).not.toContain('data-badge="tie"');
  }
  expect(html({ role: "Explore" })).not.toContain("data-badge");
  expect(html({ role: "main", manager: true })).toContain('data-badge="tie"');
});

test("size applies to width and height; default is 32", () => {
  expect(html({ role: "coder", size: 48 })).toContain('width="48" height="48"');
  expect(html({ role: "coder" })).toContain('width="32" height="32"');
  expect(html({ role: "coder", className: "x" })).toContain("x");
});
