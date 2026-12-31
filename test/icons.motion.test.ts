// src/web/icons.motion.css points at parts of lucide-react's drawings by their place: an update of the package must not silently break a movement.
import { describe, expect, test } from "bun:test";
import { Glob } from "bun";
import * as lucide from "lucide-react";
import { createElement, type ComponentType } from "react";
import { renderToStaticMarkup } from "react-dom/server";

const WEB = new URL("../src/web/", import.meta.url).pathname;
const SHEET = await Bun.file(`${WEB}icons.motion.css`).text();
const CSS = SHEET.replace(/\/\*[\s\S]*?\*\//g, "");

/** Of the icons used most, these have no part that could move by itself: they pop, as everything not named. */
const POPS = ["AppWindow", "BookOpen", "Circle", "CircleStop", "Laptop", "Shield", "Square"];

type Drawing = { name: string; classes: string[]; parts: { tag: string; attrs: Record<string, string> }[] };

/** Every icon of the installed package as it is put on the page: its classes and its parts, in order. */
const drawings: Drawing[] = [];
for (const [name, Icon] of Object.entries(lucide.icons as Record<string, ComponentType>)) {
  const html = renderToStaticMarkup(createElement(Icon));
  const [svg = "", ...parts] = [...html.matchAll(/<(\w+)([^>]*)>/g)].map((m) => m[0]);
  const attrs = (tag: string) => Object.fromEntries([...tag.matchAll(/([\w-]+)="([^"]*)"/g)].map((m) => [m[1]!, m[2]!]));
  drawings.push({ name, classes: attrs(svg).class!.split(" "), parts: parts.map((p) => ({ tag: p.slice(1).match(/^\w+/)![0], attrs: attrs(p) })) });
}

type Rule = { selector: string; vars: Record<string, string> };

/** The sheet's plain rules in order, one per selector: a comma inside brackets does not split, ":is(.lucide-a, .lucide-b) > x" becomes one rule for each. */
function rulesOf(css: string): Rule[] {
  return [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].flatMap(([, selectors, body]) => {
    const vars = Object.fromEntries(body!.split(";").map((d) => d.trim()).filter(Boolean).map((d) => [d.slice(0, d.indexOf(":")).trim(), d.slice(d.indexOf(":") + 1).trim()]));
    return selectors!.split(/,(?![^(]*\))/).map((s) => s.trim()).flatMap((selector) => {
      const shared = /^:is\((\.lucide[^()]*)\)(.*)$/s.exec(selector);
      return shared ? shared[1]!.split(",").map((icon) => ({ selector: icon.trim() + shared[2]!, vars })) : [{ selector, vars }];
    });
  });
}

const RULES = rulesOf(CSS);
const ICON_RULES = RULES.filter((r) => r.selector.startsWith(".lucide"));

/** Whether the `at`-th part (from 1) is meant by what stands after "> ". Throws on a form it does not know, so a new one is not skipped. */
function means(tail: string, at: number): boolean {
  if (tail === "*") return true;
  const not = /^:not\((:nth-child\([^)]*\))\)$/.exec(tail);
  if (not) return !means(not[1]!, at);
  const nths = [...tail.matchAll(/:nth-child\(([^)]*)\)/g)];
  if (!nths.length || nths.map((m) => m[0]).join("") !== tail) throw new Error(`unknown part "${tail}"`);
  return nths.every(([, arg]) => {
    if (arg === "even" || arg === "odd") return at % 2 === (arg === "odd" ? 1 : 0);
    if (/^\d+$/.test(arg!)) return at === Number(arg);
    const m = /^(-?\d*)n(?:\+(\d+))?$/.exec(arg!);
    if (!m) throw new Error(`unknown part "${tail}"`);
    const step = m[1] === "" ? 1 : m[1] === "-" ? -1 : Number(m[1]);
    const n = (at - Number(m[2] ?? 0)) / step;
    return Number.isInteger(n) && n >= 0;
  });
}

const split = (selector: string) => selector.split(/\s*>\s*/) as [string, string | undefined];
const drawnBy = (cls: string) => drawings.filter((d) => cls === ".lucide" || d.classes.includes(cls.slice(1)));

/** The drawings the sheet has words for, each part with what is said about it: the svg's words are inherited, words on the part itself win. */
const said = drawings.flatMap((d) => {
  const rules = ICON_RULES.map((r) => ({ vars: r.vars, at: split(r.selector) })).filter(({ at: [cls] }) => cls === ".lucide" || d.classes.includes(cls.slice(1)));
  if (rules.length === 1) return [];
  return d.parts.map((part, i) => {
    const own: Record<string, string> = {}, inherited: Record<string, string> = {};
    for (const { vars, at: [, tail] } of rules) {
      if (tail === undefined) Object.assign(inherited, vars);
      else if (means(tail, i + 1)) Object.assign(own, vars);
    }
    return { where: `${d.name} part ${i + 1}`, classes: d.classes, part,v: { ...inherited, ...own } as Record<string, string> };
  });
});

/** Folder-plus, zoom-in and the like, not the lone Plus. */
const plusInside = (classes: string[]) => classes.some((c) => /^lucide-(.+-plus(-|$)|zoom-in$|file-diff$)/.test(c));
const xInside = (classes: string[]) => classes.some((c) => /^lucide-.+-x$/.test(c));
const isOff = (classes: string[]) => classes.some((c) => c.endsWith("-off"));

/** The length of a drawn line, never too small: straight lines are exact, a curve counts by its control points, an arc of at most half a turn by its chord. */
function lineLength({ tag, attrs }: Drawing["parts"][number]): number {
  if (tag === "line") return Math.hypot(+attrs.x2! - +attrs.x1!, +attrs.y2! - +attrs.y1!);
  if (tag !== "path") throw new Error(`a <${tag}> can't be drawn`);
  let x = 0, y = 0, sx = 0, sy = 0, sum = 0;
  for (const [, cmd, rest] of attrs.d!.matchAll(/([a-zA-Z])([^a-zA-Z]*)/g)) {
    const c = cmd!.toLowerCase(), rel = cmd === c;
    // An arc's two flags may be written without a space after them.
    const text = c === "a" ? rest!.replace(/([\d.-]+[ ,]+[\d.-]+[ ,]+[\d.-]+)[ ,]+([01])[ ,]*([01])[ ,]*/g, "$1 $2 $3 ") : rest!;
    const n = [...text.matchAll(/-?(?:\d+\.?\d*|\.\d+)/g)].map((m) => +m[0]);
    const size = ({ m: 2, l: 2, h: 1, v: 1, c: 6, s: 4, q: 4, t: 2, a: 7, z: 0 } as Record<string, number>)[c]!;
    if (c === "z") { sum += Math.hypot(sx - x, sy - y); x = sx; y = sy; continue; }
    for (let i = 0; i + size <= n.length; i += size) {
      const a = n.slice(i, i + size), bx = rel ? x : 0, by = rel ? y : 0;
      const points: [number, number][] = c === "h" ? [[bx + a[0]!, y]] : c === "v" ? [[x, by + a[0]!]] : c === "a" ? [[bx + a[5]!, by + a[6]!]]
        : Array.from({ length: size / 2 }, (_, k) => [bx + a[2 * k]!, by + a[2 * k + 1]!]);
      for (const [px, py] of points) {
        const step = Math.hypot(px - x, py - y);
        if (c === "a") sum += a[3] ? 2 * Math.PI * Math.max(a[0]!, a[1]!) : (step * Math.PI) / 2;
        else if (c !== "m" || i > 0) sum += step;
        x = px; y = py;
      }
      if (c === "m" && i === 0) { sx = x; sy = y; }
    }
  }
  return sum;
}

const num = (vars: Record<string, string>, key: string) => {
  const n = parseFloat(vars[key]!);
  if (Number.isNaN(n)) throw new Error(`${key}: "${vars[key]}" is no number`);
  return n;
};

describe("icons that move", () => {
  test("index.css imports the sheet, and it stays under 32 KB unpacked", async () => {
    expect(await Bun.file(`${WEB}index.css`).text()).toContain('@import "./icons.motion.css";');
    expect(SHEET.length).toBeLessThan(32 * 1024);
  });

  test("every icon it names is drawn by lucide-react, and has every part it points at", () => {
    const wrong: string[] = [];
    for (const { selector } of ICON_RULES) {
      const [cls, tail] = split(selector);
      if (!/^\.lucide(-[a-z0-9-]+)?$/.test(cls)) { wrong.push(`${selector}: not one icon`); continue; }
      const icons = drawnBy(cls);
      if (!icons.length) wrong.push(`${selector}: no such icon`);
      if (tail === undefined || tail === "*") continue;
      // A place given as a number must exist by itself; "n+3" and the like must mean at least one part.
      for (const d of icons) if (!d.parts.some((_, i) => means(tail, i + 1))) wrong.push(`${selector}: ${d.name} has ${d.parts.length} parts`);
    }
    expect(wrong).toEqual([]);
  });

  test("no icon goes further than 3 units, 60 degrees or 12 %, nor longer than 600 ms", () => {
    const wrong: string[] = [];
    for (const { where, classes, v } of said) {
      const say = (what: string) => wrong.push(`${where}: ${what}`);
      if (Math.hypot(num(v, "--x"), num(v, "--y")) > 3.2) say(`goes ${v["--x"]}, ${v["--y"]}`);
      if (Math.abs(num(v, "--turn")) > 60) say(`turns ${v["--turn"]}`);
      // A plus or an x inside another icon is a quarter of the drawing, the lone X half of it: they may grow more.
      const most = plusInside(classes) || xInside(classes) ? 0.35 : classes.includes("lucide-x") ? 0.2 : 0.12;
      if (Math.abs(num(v, "--swell")) > most) say(`swells ${v["--swell"]}`);
      if (num(v, "--time") + num(v, "--wait") > 600) say(`takes ${v["--time"]} after ${v["--wait"]}`);
      if (!["180deg", "360deg", "540deg"].includes(v["--wave"]!)) say(`does not end where it began: ${v["--wave"]}`);
      if (num(v, "--dim") < 0 || num(v, "--dim") > 1) say(`dims ${v["--dim"]}`);
    }
    expect(wrong).toEqual([]);
    expect(said.length).toBeGreaterThan(800);
  });

  test("a line that draws itself is whole at rest, and never starts hidden: at least 60 % of it is always there", () => {
    const wrong: string[] = [];
    let drawn = 0;
    for (const { where, part, v } of said) {
      const len = num(v, "--len"), dash = Number(v["stroke-dasharray"] ?? 0);
      if (!len !== !dash) wrong.push(`${where}: --len ${len}, dash ${dash}`);
      if (!dash) continue;
      drawn++;
      const length = lineLength(part);
      if (dash < length) wrong.push(`${where}: dash ${dash}, line ${length.toFixed(1)}`);
      // Less than 0 hides the line's beginning; more than 0 its end, after what the dash is longer than the line.
      const hidden = (len < 0 ? -len : len - (dash - length)) / length;
      if (hidden < 0.1 || hidden > 0.4) wrong.push(`${where}: starts with ${Math.round(hidden * 100)} % hidden`);
      if (num(v, "--dim")) wrong.push(`${where}: dims while it is drawn`);
    }
    expect(wrong).toEqual([]);
    expect(drawn).toBeGreaterThan(20);
    // Half an x is an arrow: it is never drawn, it grows.
    expect(said.filter((s) => (xInside(s.classes) || s.classes.includes("lucide-x")) && num(s.v, "--len")).map((s) => s.where)).toEqual([]);
  });

  test("an icon that says \"off\" moves as one, its slash always there", () => {
    const off = said.filter((s) => isOff(s.classes));
    expect(off.filter(({ v }) => num(v, "--len") || num(v, "--dim") || v["stroke-dasharray"]).map((s) => s.where)).toEqual([]);
    const byIcon = Map.groupBy(off, (s) => s.where.split(" ")[0]!);
    expect([...byIcon].filter(([, parts]) => new Set(parts.map((p) => JSON.stringify(p.v))).size > 1).map(([name]) => name)).toEqual([]);
    expect(byIcon.size).toBeGreaterThan(8);
  });

  test("a plus inside another icon never turns: halfway it would read as an x", () => {
    const plus = said.filter((s) => plusInside(s.classes));
    expect(plus.filter(({ v }) => num(v, "--turn")).map((s) => s.where)).toEqual([]);
    expect(new Set(plus.map((s) => s.where.split(" ")[0])).size).toBeGreaterThan(9);
  });

  test("everything stands inside 'no preference for reduced motion', and nothing repeats", () => {
    const inside = CSS.indexOf("@media (prefers-reduced-motion: no-preference) {");
    expect(CSS.slice(0, inside).replace(/@property --icon-[ta] \{[^}]*\}/g, "").trim()).toBe("");
    let depth = 0;
    const closes = [...CSS.slice(inside)].findIndex((c) => (c === "{" ? (depth++, false) : c === "}" ? --depth === 0 : false));
    expect(CSS.slice(inside + closes + 1).trim()).toBe("");
    expect(CSS).not.toMatch(/infinite|@keyframes|animation|will-change|filter:/);
  });

  test("only parts move, never the svg: a spinner or a turned chevron keeps its own turn", () => {
    for (const { selector, vars } of RULES) {
      if (/>/.test(selector) || selector.startsWith("@property")) continue;
      const own = Object.keys(vars).filter((k) => !k.startsWith("--"));
      expect({ selector, own }).toEqual({ selector, own: selector === "svg.lucide" ? ["overflow"] : [] });
    }
    // On an icon's part nothing but the sheet's own words, so the one shared rule stays the only thing that moves.
    const known = new Set([...Object.keys(ICON_RULES.find((r) => r.selector === ".lucide")!.vars), "stroke-dasharray", "--icon-on"]);
    expect(ICON_RULES.flatMap((r) => Object.keys(r.vars)).filter((k) => !known.has(k))).toEqual([]);
    expect(CSS).toMatch(/svg\.lucide\[class\*="animate-spin"\] > \*[^{]*\{ --icon-on: 0; \}/);
  });

  test("each control answers for itself, at rest and touched, and a disabled one keeps still", () => {
    const controls = ["button", "a[href]", "label", "summary", ...["button", "link", "menuitem", "menuitemradio", "menuitemcheckbox", "tab", "option", "switch", "checkbox", "radio", "treeitem"].map((r) => `[role="${r}"]`)];
    const lists = [...CSS.matchAll(/:is\((button, a\[href\][^)]*)\)([^{]*)/g)];
    expect(lists).toHaveLength(1);
    expect(lists[0]![1]!.split(/,\s*/)).toEqual(controls);
    const block = CSS.slice(lists[0]!.index).replace(/\s+/g, " ");
    expect(block).toMatch(/^[^{]*\{ --icon-on: 0; &:not\(:disabled, \[aria-disabled="true"\], label:has\(:disabled\)\) \{ &:is\(:active, :focus-visible\) \{ --icon-on: 1; \}/);
  });

  test("on a touch screen :hover, which stays after a tap, moves nothing", () => {
    expect(CSS.match(/:hover/g)).toHaveLength(2);
    expect(CSS.match(/@media \(hover: hover\) \{ &:hover \{ --icon-on: 1; \} \}/g)).toHaveLength(2);
    expect(CSS).toContain("@media (hover: none) {");
  });

  test("the icons used most have a movement of their own", async () => {
    const used = new Map<string, number>();
    for await (const file of new Glob("**/*.{ts,tsx}").scan(WEB)) {
      const src = await Bun.file(WEB + file).text();
      for (const [, names] of src.matchAll(/import\s*\{([^}]*)\}\s*from\s*"lucide-react"/g))
        for (const name of names!.split(",").map((n) => n.trim().split(/\s+as\s+/)[0]!)) if (name && !name.startsWith("type ")) used.set(name, (used.get(name) ?? 0) + 1);
    }
    const top = [...used].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).slice(0, 100).map(([name]) => name);
    const named = new Set(ICON_RULES.map((r) => split(r.selector)[0].slice(1)));
    const byName = lucide as unknown as Record<string, ComponentType>;
    const dull = top.filter((name) => byName[name] && !renderToStaticMarkup(createElement(byName[name]!)).match(/class="([^"]*)"/)![1]!.split(" ").some((c) => c !== "lucide" && named.has(c)));
    expect(dull.filter((name) => !POPS.includes(name)).sort()).toEqual([]);
  });
});

