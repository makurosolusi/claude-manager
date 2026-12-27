import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
const botCss = read("../src/web/bot.tokens.css");
const indexCss = read("../src/web/index.css");
const kitCss = read("../src/web/bots/bots.css");

const lum = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => { const v = parseInt(hex.slice(i, i + 2), 16) / 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (a: string, b: string) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p) as [number, number]; return (x + 0.05) / (y + 0.05); };
const block = (marker: string) => { const s = botCss.indexOf(marker); return botCss.slice(s, botCss.indexOf("\n}", s)); };
const hex = (b: string, name: string) => new RegExp(`--${name}: (#[0-9a-f]{6});`).exec(b)![1]!;
const BOTS = ["manager", "architect", "researcher", "coder", "reviewer", "writer", "steward", "releaser", "tester", "debugger", "seo", "toolsmith", "critic", "default"];
const LIGHT = ":root {", OS_DARK = ':root:not([data-theme="light"]) {', DARK = ':root[data-theme="dark"] {';

test("bot tokens: eye 7:1 on the screen; head 3:1 on the page and outline ink 2.5:1 on the head, light and dark", () => {
  const fixed = block(LIGHT);
  expect(ratio(hex(fixed, "bot-eye"), hex(fixed, "bot-screen"))).toBeGreaterThanOrEqual(7);
  for (const [marker, page] of [[LIGHT, "#f7f7f7"],[DARK, "#0a0a0a"]] as const) {
    for (const n of BOTS) {
      const head = hex(block(marker), `bot-${n}`);
      expect(ratio(head, page)).toBeGreaterThanOrEqual(3);
      expect(ratio(hex(fixed, "bot-ink"), head)).toBeGreaterThanOrEqual(2.5);
    }
  }
});

test("role slots 7-13 have fg on bg >= 4.5:1, light and dark", () => {
  for (const marker of [LIGHT, DARK])
    for (const n of [7, 8, 9, 10, 11, 12, 13]) expect(ratio(hex(block(marker), `role-${n}-fg`), hex(block(marker), `role-${n}-bg`))).toBeGreaterThanOrEqual(4.5);
});

test("tokens exist in all three theme places; blink is guarded; index.css imports the file", () => {
  for (const marker of [LIGHT, OS_DARK, DARK]) for (const n of BOTS) expect(block(marker)).toContain(`--bot-${n}:`);
  expect(kitCss).toMatch(/prefers-reduced-motion: no-preference\) \{\s*\[data-blink\]/);
  expect(indexCss).toContain('@import "./bot.tokens.css"');
  expect(indexCss).toContain('@import "./bots/bots.css"');
});

test("every avatar animation is applied only under prefers-reduced-motion: no-preference", () => {
  const names = [...kitCss.matchAll(/@keyframes ([\w-]+)/g)].map((m) => m[1]!);
  expect(names.length).toBeGreaterThan(0);
  const guard = /@media \(prefers-reduced-motion: no-preference\) \{([\s\S]*?)\n\}/g;
  const guarded = [...kitCss.matchAll(guard)].map((m) => m[1]!).join("\n");
  const outside = kitCss.replace(guard, "");
  for (const n of names) {
    expect(guarded).toMatch(new RegExp(`animation(: ${n} |-name: ${n};)`));
    expect(outside).not.toMatch(new RegExp(`animation(-name)?:[^;]*\\b${n}\\b`));
  }
});

const PALETTE = ["slate", "red", "orange", "amber", "lime", "green", "teal", "cyan", "blue", "indigo", "violet", "pink"];
const kitBlock = (marker: string) => { const s = kitCss.indexOf(marker); return kitCss.slice(s, kitCss.indexOf("\n}", s)); };

test("bot kit palette: every colour in all three theme places, head 3:1 on the page and ink 2.5:1 on the head", () => {
  const ink = hex(block(LIGHT), "bot-ink");
  const places = [[":root,", "#f7f7f7"],[OS_DARK, "#0a0a0a"], [':root[data-theme="dark"],', "#0a0a0a"]] as const;
  for (const [marker, page] of places)
    for (const c of PALETTE) {
      const head = hex(kitBlock(marker), `bot-${c}`);
      expect(ratio(head, page)).toBeGreaterThanOrEqual(3);
      expect(ratio(ink, head)).toBeGreaterThanOrEqual(2.5);
    }
});
