import { expect, test } from "bun:test";
import tailwind, { fixPseudoNesting } from "../scripts/tailwind.plugin.ts";
/** A bare `&{` inside a `&::pseudo{` / `&:before{` block (WebKit then styles the element itself, not the pseudo-element). */
const BARE_AMP_IN_PSEUDO = /&(::|:before|:after)[^{}]*\{[^{}]*@supports[^{}]*\{&\{/;

test("fixPseudoNesting keeps the pseudo-element in the @supports branch", () => {
  const css = ".a{&::backdrop{background-color:#00000080;@supports (color: color-mix(in lab, red, red)){&{background-color:color-mix(in oklab,var(--c) 50%,transparent)}}}}";
  const out = fixPseudoNesting(css);
  expect(out).toContain("@supports (color: color-mix(in lab, red, red)){&::backdrop{background-color:color-mix");
  expect(out).not.toMatch(BARE_AMP_IN_PSEUDO);
});

test("fixPseudoNesting leaves a bare `&{` under a normal selector or a media query alone", () => {
  const css = ".a{&:hover{@media (hover:hover){&{color:red}}}}.b{@supports (x:y){&{color:blue}}}";
  expect(fixPseudoNesting(css)).toBe(css);
});

test("the compiled-binary CSS build (target bun) never nests a bare `&{` in a pseudo-element block", async () => {
  // Same options as scripts/build.ts: target bun keeps nesting, which is how the dialog backdrop colour hit the panel.
  const result = await Bun.build({
    entrypoints: ["src/cli.ts"],
    target: "bun",
    plugins: [tailwind],
    minify: true,
    splitting: true,
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
  });
  expect(result.success).toBe(true);
  const css = (await Promise.all(result.outputs.filter((o) => o.path.endsWith(".css")).map((o) => o.text()))).join("");
  expect(css).toContain("backdrop\\:bg-black\\/50"); // the utility is really in the output
  expect(css).not.toMatch(BARE_AMP_IN_PSEUDO);
}, 120_000);
