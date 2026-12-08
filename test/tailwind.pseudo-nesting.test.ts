import { expect, test } from "bun:test";
import tailwind, { fixPseudoNesting } from "../scripts/tailwind.plugin.ts";

/** A bare `&{` inside a `&::pseudo{` / `&:before{` block (WebKit then styles the element itself, not the pseudo-element). */
const BARE_AMP_IN_PSEUDO = /&(::|:before|:after)[^{}]*\{[^{}]*@supports[^{}]*\{&\{/;
/** Two pseudo-elements chained in one selector, e.g. `.x::backdrop::backdrop`. */
const DOUBLE_PSEUDO = /::[\w-]+(\([^)]*\))?::[\w-]+/;
const DEFINE = { "process.env.NODE_ENV": JSON.stringify("production") };
const cssOf = async (r: Awaited<ReturnType<typeof Bun.build>>) =>
  (await Promise.all(r.outputs.filter((o) => o.path.endsWith(".css")).map((o) => o.text()))).join("");

test("fixPseudoNesting hoists the @supports branch next to the pseudo rule", () => {
  const css = ".a{&::backdrop{background-color:#00000080;@supports (color: color-mix(in lab, red, red)){&{background-color:color-mix(in oklab,var(--c) 50%,transparent)}}}}";
  expect(fixPseudoNesting(css)).toBe(
    ".a{&::backdrop{background-color:#00000080;}@supports (color: color-mix(in lab, red, red)){&::backdrop{background-color:color-mix(in oklab,var(--c) 50%,transparent);}}}",
  );
});

test("fixPseudoNesting unwraps a bare `&{}` in a pseudo rule and hoists nested at-rules", () => {
  expect(fixPseudoNesting(".a{&:before{&{color:red}}}")).toBe(".a{&:before{color:red;}}");
  expect(fixPseudoNesting(".a{&::after{@media (x){@supports (y){&{top:0}}}}}")).toBe(".a{&::after{}@media (x){@supports (y){&::after{top:0;}}}}");
});

test("fixPseudoNesting leaves other rules alone and tolerates comments, strings and url()", () => {
  const plain = ".a{&:hover{@media (hover:hover){&{color:red;}}}}.b{@supports (x:y){&{color:blue;}}}";
  expect(fixPseudoNesting(plain)).toBe(plain);
  const tricky = '.a{&::before{/* } { */content:"};{";background:url(data:image/png;base64,AAA);@supports (x:y){&{top:0}}}}';
  expect(fixPseudoNesting(tricky)).toBe('.a{&::before{content:"};{";background:url(data:image/png;base64,AAA);}@supports (x:y){&::before{top:0;}}}');
});

test("fixPseudoNesting keeps /*! licence */ comments and drops plain ones", () => {
  const out = fixPseudoNesting("/*! tailwindcss v4 | MIT License */.a{color:red}/* plain */.b{&::after{&{top:0}}}");
  expect(out).toContain("/*! tailwindcss v4 | MIT License */");
  expect(out).not.toContain("plain");
});

test("compiled-binary CSS build (target bun) never nests a bare `&{` in a pseudo-element block", async () => {
  // Same options as scripts/build.ts: target bun keeps nesting, which is how the dialog backdrop colour hit the panel.
  const result = await Bun.build({ entrypoints: ["src/cli.ts"], target: "bun", plugins: [tailwind], minify: true, splitting: true, define: DEFINE });
  expect(result.success).toBe(true);
  const css = await cssOf(result);
  expect(css).toContain("backdrop\\:bg-black\\/50"); // the utility is really in the output
  expect(css).not.toMatch(BARE_AMP_IN_PSEUDO);
  expect(css).not.toMatch(DOUBLE_PSEUDO);
}, 120_000);

test("browser-target dashboard CSS (dev server path) has no double pseudo-element and keeps color-mix on ::backdrop", async () => {
  const result = await Bun.build({ entrypoints: ["src/web/index.html"], plugins: [tailwind], define: DEFINE });
  expect(result.success).toBe(true);
  const css = await cssOf(result);
  expect(css).not.toMatch(DOUBLE_PSEUDO);
  expect(css).not.toMatch(BARE_AMP_IN_PSEUDO);
  expect(css).toMatch(/\.backdrop\\:bg-black\\\/50::backdrop\s*\{\s*background-color:\s*color-mix\(in oklab/);
}, 60_000);
