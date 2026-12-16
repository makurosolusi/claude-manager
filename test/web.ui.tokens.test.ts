import { describe, expect, test } from "bun:test";
import { compile } from "tailwindcss";

const TOKENS = await Bun.file(new URL("../src/web/ui.tokens.css", import.meta.url)).text();
const INDEX = await Bun.file(new URL("../src/web/index.css", import.meta.url)).text();

/** Builds the CSS Tailwind emits for `classes`, with the tokens file as the only theme. */
async function build(classes: string[]): Promise<string> {
  const { build: run } = await compile(`@tailwind utilities;\n${TOKENS}`);
  return run(classes);
}

describe("ui tokens", () => {
  test("index.css imports the tokens file and stays under the size limit", () => {
    expect(INDEX).toContain('@import "./ui.tokens.css";');
    expect(INDEX.split("\n").length).toBeLessThan(500);
  });

  test("type, size and space tokens generate the utilities pages will use", async () => {
    const css = await build(["text-ui", "text-meta", "text-title", "h-hit", "size-hit", "min-h-touch", "h-bar", "p-gutter", "px-gutter-sm", "gap-gap"]);
    expect(css).toMatch(/\.text-ui\s*{[^}]*font-size:\s*var\(--text-ui\)/);
    expect(css).toContain("--text-ui: 0.8125rem");
    expect(css).toContain("--text-title--line-height: 1.75rem");
    expect(css).toMatch(/\.h-hit\s*{[^}]*height:\s*var\(--spacing-hit\)/);
    expect(css).toContain("--spacing-hit: 2rem");
    expect(css).toContain("--spacing-touch: 2.75rem");
    expect(css).toContain("--spacing-bar: 2.75rem");
    expect(css).toMatch(/\.p-gutter\s*{[^}]*padding:\s*var\(--spacing-gutter\)/);
    expect(css).toMatch(/\.gap-gap\s*{[^}]*gap:\s*var\(--spacing-gap\)/);
  });

  test("focus-ring is 2px at offset 2; focus-ring-inset draws inside", async () => {
    const css = await build(["focus-ring", "focus-ring-inset"]);
    const ring = css.slice(css.indexOf(".focus-ring {"), css.indexOf(".focus-ring-inset {"));
    expect(ring).toContain("outline-width: 2px");
    expect(ring).toContain("outline-offset: 2px");
    const inset = css.slice(css.indexOf(".focus-ring-inset {"));
    expect(inset).toContain("outline-offset: -2px");
    expect(inset).toContain("var(--ring)");
  });
});
