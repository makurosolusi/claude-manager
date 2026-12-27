import { expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AgentAvatar } from "../src/web/components/agent.avatar.tsx";
import { personOf } from "../src/web/bots/person.own.ts";
import { avatarKind, avatarSeed, avatarTrade } from "../src/web/lib/agent.avatar.ts";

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

const tile = (out: string) => /<rect [^>]*?fill="([^"]+)"/.exec(out)![1]!;
/** What the eye tells apart: everything but the name and the letter. */
const look = (role: string) => html({ role, size: 56, decorative: true }).replace(/<text[^>]*>[^<]*<\/text>/g, "");

test("tile colour: as drawn for a preset, main and subagent", () => {
  expect(tile(html({ role: "coder" }))).toBe("#b6f0c8");
  for (const role of ["main", "subagent", "default", ""]) expect(tile(html({ role }))).toBe("#f1ede2");
});

test.each([
  ["internet-data-researcher", "researcher"], ["penulis-blog", "writer"], ["Plugin:QA", "tester"], ["test_data", "researcher"], ["data.test", "tester"],
  ["web/frontend builder", "coder"], ["tool-reviewer", "reviewer"], ["pemasaran", "seo"],
])("a trade word in the name %p gives the %s, the last one winning", (name, trade) => expect(avatarTrade(name, "default")).toBe(trade as never));

test("no trade: a word inside a word, built-ins, main, presets, prototype words", () => {
  for (const name of ["contest-runner", "Explore", "Plan", "general-purpose", "main", "subagent", "constructor", "__proto__", "", "!!!"]) expect(avatarTrade(name, "default")).toBeUndefined();
  expect(avatarTrade("coder", "coder")).toBeUndefined();
});

test("a trade's person on another background, its emblem and no letter; the label stays the agent's", () => {
  for (const [name, preset] of [["internet-data-researcher", "researcher"], ["api-dev", "coder"], ["blog", "writer"], ["qa", "tester"]] as const) {
    const out = html({ role: name, size: 56 });
    const own = html({ role: preset, size: 56 });
    expect(out).toContain(`data-bot="${preset}"`);
    expect(out).toContain('data-avatar="default"');
    expect(out).toContain(`aria-label="${name} agent"`);
    expect(out).not.toContain("<text x=\"64\"");
    expect(tile(out)).not.toBe(tile(own));
    const bare = (h: string) => h.replace(`fill="${tile(h)}"`, "").replace(/(aria-label|data-avatar)="[^"]*"/g, "");
    expect(bare(out)).toBe(bare(own));
  }
});

test("two names without a trade are two people; the same name in any case is one", () => {
  const [a, b] = ["laporan-keuangan-cabang-bulanan", "penjaga-stok-gudang"].map(look);
  expect(a).not.toBe(b);
  expect(look("Penjaga-Stok-Gudang")).toBe(b!);
  expect(look("penjaga-stok-gudang")).toBe(b!);
  const [x, y] = ["laporan-keuangan-cabang-bulanan", "penjaga-stok-gudang"].map((n) => personOf("default", avatarSeed(n, "default")));
  expect(x!.skin !== y!.skin || x!.head !== y!.head).toBe(true);
  expect(x!.tile !== y!.tile || x!.body !== y!.body).toBe(true);
});

test("200 names without a trade give at least 60 looks", () => {
  expect(new Set(Array.from({ length: 200 }, (_, i) => look(`agen-nomor-${i}`))).size).toBeGreaterThanOrEqual(60);
});

test("odd names still draw, with a whole letter and nothing of the name in the markup", () => {
  for (const role of ["", "!!!", "🚀 roket", "x".repeat(2000), '"><script>']) expect(html({ role, size: 56 })).toContain("data-eyes");
  expect(html({ role: "🚀 roket" })).toContain(">🚀</text>");
  expect(html({ role: '"><script>', size: 56 })).not.toContain("<script");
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
