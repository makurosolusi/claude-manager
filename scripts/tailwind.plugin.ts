import tailwind from "bun-plugin-tailwind";
import type { BunPlugin } from "bun";

/** A selector whose `&` ends in a pseudo-element (`&::backdrop`, `&:before`, ...). */
const PSEUDO_ELEMENT_SELECTOR = /^&.*(::|:(before|after|first-line|first-letter)(?![\w-]))/;

/**
 * Rewrites a bare `&{` nested inside a `&::pseudo{...}` block into the pseudo selector itself.
 * Tailwind v4 emits `.x{&::backdrop{a:b;@supports (...){&{a:color-mix(...)}}}}` for opacity colours. Per CSS Nesting `&`
 * cannot stand for a pseudo-element, so WebKit applies that inner `&{}` to the element itself (a dialog turned 50% black).
 * Bun 1.4.2 keeps nesting for `target: "bun"` builds and has no CSS targets option, so it never flattens this by itself.
 */
export function fixPseudoNesting(css: string): string {
  let out = "";
  let headAt = 0; // index in `out` where the current rule head (text before `{`) starts
  let quote = "";
  const stack: { resolved: string; atRule: boolean }[] = [];
  for (const ch of css) {
    if (quote) {
      if (ch === quote) quote = "";
    } else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === "{") {
      let head = out.slice(headAt).trim();
      const atRule = head.startsWith("@");
      if (head === "&") {
        const parent = [...stack].reverse().find((s) => !s.atRule);
        if (parent && PSEUDO_ELEMENT_SELECTOR.test(parent.resolved)) {
          out = out.slice(0, headAt) + out.slice(headAt).replace("&", parent.resolved);
          head = parent.resolved;
        }
      }
      stack.push({ resolved: head, atRule });
      out += ch;
      headAt = out.length;
      continue;
    } else if (ch === "}" || ch === ";") {
      if (ch === "}") stack.pop();
      out += ch;
      headAt = out.length;
      continue;
    }
    out += ch;
  }
  return out;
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
            if (!result || !("contents" in result) || typeof result.contents !== "string") return result;
            return { ...result, contents: fixPseudoNesting(result.contents) };
          });
      },
    });
    return tailwind.setup(wrapped);
  },
};

export default plugin;
