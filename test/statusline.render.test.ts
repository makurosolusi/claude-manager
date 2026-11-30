import { expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { StatusLineView } from "../src/statusline/statusline.status.ts";
import { clean, type Facts, FALLBACK, previewStatusLine, renderStatusLine, type StatusLineStyle } from "../src/statusline/statusline.render.ts";
import { StatusLineBody } from "../src/web/components/claude.statusline.tsx";

// test-only fixtures
const NOW = new Date(2026, 10, 30, 20, 0);
const UNTIL = new Date(2026, 10, 30, 23, 43).toISOString();
const INPUT = {
  agent: { name: "manager" }, model: { id: "claude-opus-5-5", display_name: "Opus" }, workspace: { current_dir: "/w/shop/src", project_dir: "/w/shop" },
  worktree: { branch: "feature/pay" }, cost: { total_cost_usd: 1.234 }, context_window: { used_percentage: 71.4 },
  rate_limits: { five_hour: { used_percentage: 34 }, seven_day: { used_percentage: 92 } },
};
const FACTS: Facts = { sleepUntil: UNTIL, workers: 1, needYou: 2, dashboard: "http://127.0.0.1:5757", brainSaved: true };
const plain = (input: unknown, facts: Facts = {}, columns = 160, style: StatusLineStyle = "standard") => renderStatusLine(input, facts, { style, columns }, NOW);

test("standard: everything there is, on two lines, with words and not only colours", () => {
  expect(plain(INPUT, FACTS)).toEqual([
    "manager · Opus · shop · feature/pay · Sleep until 23:43",
    "Context 71% ███████░░░ high · 5h 34% · 7d 92% very high · est. $1.23 · 1 worker · 2 need you · Notes saved",
  ]);
  expect(plain(INPUT, { workers: 3, stalled: 1, needYou: 1 })[1]).toContain("3 workers, 1 stalled · 1 needs you");
});

test("minimal: model, context, sleep, need you", () => {
  expect(plain(INPUT, FACTS, 160, "minimal")).toEqual(["Opus · Context 71% high · Sleep until 23:43 · 2 need you"]);
});

test("missing, null and odd fields are left out, never guessed", () => {
  expect(plain({ model: { display_name: "Opus" } })).toEqual(["Opus"]);
  expect(plain({ model: { id: "claude-opus-5-5" }, context_window: { used_percentage: null }, rate_limits: { five_hour: null }, cost: null, agent: null, worktree: {} })).toEqual(["claude-opus-5-5"]);
  expect(plain({ context_window: { used_percentage: 0 } })).toEqual(["Context 0% ░░░░░░░░░░"]);
  for (const odd of ["70", -1, NaN, Infinity, 1e9, {}, []]) expect(plain({ context_window: { used_percentage: odd }, cost: { total_cost_usd: odd === 1e9 ? "x" : odd } })).toEqual([FALLBACK]);
  for (const bad of [null, undefined, "x", 3, [], {}]) expect(plain(bad)).toEqual([FALLBACK]);
  expect(plain({ model: { display_name: "Opus" } }, { workers: 0, needYou: 0, brainSaved: false, sleepUntil: "junk" })).toEqual(["Opus"]);
});

test("sleep shows only while it runs", () => {
  expect(plain({}, { sleepUntil: new Date(NOW.getTime() - 1).toISOString() })).toEqual([FALLBACK]);
  expect(plain({}, { sleepUntil: UNTIL })).toEqual(["Sleep until 23:43"]);
});

test("hostile strings lose every escape, control and invisible character", () => {
  const evil = "\x1b[31mred\x1b[0m\x1b]8;;http://evil\x07x\x1b]8;;\x1b\\\x1b]52;c;cm0=\x07\x1bP1;2q\x1b\\\x9b2J\r\n\t\x00" + String.fromCodePoint(0x202e, 0x200b, 0x2028) + "b\x7f";
  expect(clean(evil)).toBe("redxb");
  const out = plain({ model: { display_name: evil }, agent: { name: evil }, workspace: { project_dir: `/w/${evil.replaceAll("/", "")}` }, worktree: { branch: evil } });
  expect(out.join("")).not.toMatch(/[\p{Cc}\p{Cf}\p{Zl}]/u);
  for (const unfinished of ["\x1b", "a\x1b[", "a\x1b]8;;", "\x9d0;t", "\x1b]0;\x1b[31m"]) expect(clean(unfinished) ?? "").not.toMatch(/[\p{Cc}\p{Cf}]/u);
  expect([...clean("x".repeat(10_000))!]).toHaveLength(40);
  expect(clean(["x"])).toBeUndefined();
  expect(clean(" \t ")).toBeUndefined();
});

test("never wider than COLUMNS, at any width; narrow is one line", () => {
  const wide = { ...INPUT, agent: { name: "管理者エージェント".repeat(5) }, model: { display_name: "モデル👩‍💻🎉".repeat(9) } };
  for (let columns = 1; columns <= 200; columns++) {
    for (const style of ["standard", "minimal"] as const) {
      const lines = renderStatusLine(wide, FACTS, { style, columns, color: true, links: true }, NOW);
      for (const l of lines) expect(Bun.stringWidth(Bun.stripANSI(l))).toBeLessThanOrEqual(Math.max(1, columns - 4));
      if (columns < 64) expect(lines).toHaveLength(1);
      expect(lines.join("")).not.toBe("");
    }
  }
  expect(plain(INPUT, FACTS, 40)).toEqual(["Sleep until 23:43 · 2 need you"]);
  expect(plain(INPUT, {}, 0)).toHaveLength(2); // no usable COLUMNS: 80
});

test("colour and links only when asked for", () => {
  const lines = renderStatusLine(INPUT, FACTS, { style: "standard", columns: 160, color: true, links: true }, NOW);
  expect(lines[1]).toContain("\x1b]8;;http://127.0.0.1:5757/#/managers/needs-you\x07\x1b[31m2 need you\x1b[0m\x1b]8;;\x07");
  expect(lines[1]).toContain("\x1b[33mContext 71%");
  expect(plain(INPUT, FACTS).join("")).not.toContain("\x1b");
  expect(renderStatusLine(INPUT, { needYou: 2 }, { style: "standard", columns: 160, links: true }, NOW).join("")).not.toContain("\x1b"); // no dashboard, no link
});

test("privacy hides the project and the branch", () => {
  expect(plain(INPUT, { privacy: true })[0]).toBe("manager · Opus");
  expect(previewStatusLine("standard", true).join("")).not.toContain("shop");
});

test("the card: three radios, the renderer's preview, the kept line, and nothing to press when read-only", () => {
  const view: StatusLineView = { mode: "standard", state: "ours", installed: true, etag: "e", notes: ["Hidden: x"], preview: { standard: previewStatusLine("standard"), minimal: previewStatusLine("minimal") } };
  const html = (v: StatusLineView, readOnly = false) => renderToStaticMarkup(createElement(StatusLineBody, { view: v, readOnly, busy: false, onPick: () => {} }));
  const out = html(view);
  expect(out.match(/type="radio"/g)).toHaveLength(3);
  expect(out.match(/<label[^>]*min-h-11/g)).toHaveLength(3);
  expect(out).toContain(view.preview.standard[1]!);
  expect(out).toContain("Hidden: x");
  const yours = html({ ...view, mode: "off", state: "yours" });
  expect(yours).toContain("Your own status line is kept.");
  expect(yours).toMatch(/<button[^>]*min-h-11[^>]*>Use ours instead/);
  expect(html({ ...view, mode: "off", state: "yours" }, true)).not.toContain("<button");
});
