import tailwind from "bun-plugin-tailwind";
import type { BunPlugin } from "bun";

/** A selector whose `&` ends in a pseudo-element (`&::backdrop`, `&:before`, ...). */
const PSEUDO_ELEMENT_SELECTOR = /^&.*(::|:(before|after|first-line|first-letter)(?![\w-]))/;

type Item = { head: string; body: Item[] } | { decl: string };

/** Index of the last char of the string, comment or `\x` escape starting at `i`, or `i` when none starts there. */
function skipOpaque(css: string, i: number): number {
  const ch = css[i];
  if (ch === "\\") return i + 1;
  if (ch === "/" && css[i + 1] === "*") {
    const end = css.indexOf("*/", i + 2);
    return end === -1 ? css.length : end + 1;
  }
  if (ch !== '"' && ch !== "'") return i;
  let j = i + 1;
  while (j < css.length && css[j] !== ch) j += css[j] === "\\" ? 2 : 1;
  return j;
}

/** Splits a CSS block body into declarations (`a:b`) and nested rules (`head{body}`), skipping strings, comments and parens. */
function parseItems(css: string): Item[] {
  const items: Item[] = [];
  // `/*! … */` comments (the Tailwind MIT licence banner) are kept; plain comments are dropped.
  const clean = (t: string) => t.replace(/\/\*(?!!)[\s\S]*?\*\//g, "").trim();
  let start = 0;
  let paren = 0;
  for (let i = 0; i < css.length; i++) {
    const next = skipOpaque(css, i);
    if (next !== i) {
      i = next;
      continue;
    }
    const ch = css[i];
    if (ch === "(") paren++;
    else if (ch === ")") paren--;
    else if (ch === ";" && paren <= 0) {
      const decl = clean(css.slice(start, i));
      if (decl) items.push({ decl });
      start = i + 1;
    } else if (ch === "{") {
      let depth = 1;
      let j = i + 1;
      for (; j < css.length && depth > 0; j++) {
        const skipped = skipOpaque(css, j);
        if (skipped !== j) j = skipped;
        else if (css[j] === "{") depth++;
        else if (css[j] === "}") depth--;
      }
      items.push({ head: clean(css.slice(start, i)), body: parseItems(css.slice(i + 1, j - 1)) });
      i = j - 1;
      start = j;
    }
  }
  const rest = clean(css.slice(start));
  if (rest) items.push({ decl: rest });
  return items;
}

function print(items: Item[]): string {
  return items.map((it) => ("decl" in it ? `${it.decl};` : `${it.head}{${print(it.body)}}`)).join("");
}

const isRule = (it: Item): it is { head: string; body: Item[] } => "head" in it;

/** `@supports(C){&{B}}` seen inside `&::P{}` becomes `@supports(C){&::P{B}}`, so `&::P` never has to sit under a bare `&`. */
function hoistAtRule(at: { head: string; body: Item[] }, pseudo: string): Item {
  const inner: Item[] = [];
  const nested: Item[] = [];
  for (const it of at.body) {
    if (isRule(it) && it.head === "&") inner.push(...it.body);
    else if (isRule(it) && it.head.startsWith("@")) nested.push(hoistAtRule(it, pseudo));
    else inner.push(it);
  }
  return { head: at.head, body: [...(inner.length ? [{ head: pseudo, body: inner }] : []), ...nested] };
}

function fixItems(items: Item[]): Item[] {
  return items.flatMap((it): Item[] => {
    if (!isRule(it)) return [it];
    if (!PSEUDO_ELEMENT_SELECTOR.test(it.head)) return [{ head: it.head, body: fixItems(it.body) }];
    const own: Item[] = [];
    const hoisted: Item[] = [];
    for (const child of it.body) {
      if (isRule(child) && child.head === "&") own.push(...child.body);
      else if (isRule(child) && child.head.startsWith("@")) hoisted.push(hoistAtRule(child, it.head));
      else own.push(child);
    }
    return [{ head: it.head, body: own }, ...hoisted];
  });
}

/**
 * Hoists at-rules (and bare `&{}`) out of a `&::pseudo{}` block: `.x{&::P{A;@supports(C){&{B}}}}` becomes
 * `.x{&::P{A}@supports(C){&::P{B}}}`. Tailwind v4 emits the first form for opacity colours on pseudo-elements. Per CSS
 * Nesting `&` cannot stand for a pseudo-element, so WebKit applied that inner `&{}` to the element itself (a dialog
 * turned 50% black). Bun 1.4.2 keeps nesting for `target: "bun"` builds (no CSS targets option) and lowers it for browser
 * targets; the hoisted form is valid for both, and never yields a double pseudo-element like `::backdrop::backdrop`.
 */
export function fixPseudoNesting(css: string): string {
  return css.includes("&") ? print(fixItems(parseItems(css))) : css;
}

/** bun-plugin-tailwind with its generated CSS passed through {@link fixPseudoNesting} before Bun's CSS bundler sees it. */
const plugin: BunPlugin = {
  name: "tailwind-pseudo-nesting-fix",
  setup(build) {
    const wrapped = new Proxy(build, {
      get(target, prop) {
        if (prop !== "onLoad") {
          const value = Reflect.get(target, prop);
          return typeof value === "function" ? value.bind(target) : value;
        }
        return (opts: Parameters<typeof build.onLoad>[0], cb: Parameters<typeof build.onLoad>[1]) =>
          target.onLoad(opts, async (args) => {
            const result = await cb(args);
            if (!result || !("contents" in result)) return result;
            const text = typeof result.contents === "string" ? result.contents : new TextDecoder().decode(result.contents as BufferSource);
            return { ...result, contents: fixPseudoNesting(text) };
          });
      },
    });
    return tailwind.setup(wrapped);
  },
};

export default plugin;
