import { expect, test } from "bun:test";
import tailwind from "bun-plugin-tailwind";
import { XTERM_PATH, XTERM_VERSION } from "../src/server/xterm.asset.ts";

test("dashboard bundles with Tailwind utilities, theme tokens, and production React", async () => {
  const result = await Bun.build({
    entrypoints: ["src/web/index.html"],
    plugins: [tailwind],
    define: { "process.env.NODE_ENV": JSON.stringify("production") }, // same as scripts/build.ts
  });
  expect(result.success).toBe(true);
  const css = (await Promise.all(result.outputs.filter((o) => o.path.endsWith(".css")).map((o) => o.text()))).join("");
  const js = (await Promise.all(result.outputs.filter((o) => o.path.endsWith(".js")).map((o) => o.text()))).join("");
  // Utilities used only in .tsx files prove the plugin scanned the UI sources.
  for (const cls of [".bg-background", ".text-muted-foreground", ".whitespace-pre-wrap", ".animate-spin"]) expect(css).toContain(cls);
  expect(css).toContain("prefers-color-scheme");
  // The cost legend wraps the header around it on phones, so the card title keeps its own line.
  expect(css).toMatch(/:has\(\s*>\s*\.max-sm\\:/);
  expect(js).not.toContain('unique "key" prop'); // React dev-build warning text
}, 60_000);

/** A string only xterm.js's own code carries. */
const XTERM_MARK = "xterm-helper-textarea";

test("no xterm.js code in the bundle: the terminal view loads it at runtime from the host's asset route", async () => {
  // Same options as the served bundle (no splitting): a bundled import() would land in the entry, so it is a runtime URL.
  const result = await Bun.build({ entrypoints: ["src/web/index.html"], plugins: [tailwind], define: { "process.env.NODE_ENV": JSON.stringify("production") } });
  expect(result.success).toBe(true);
  const js = await Promise.all(result.outputs.filter((o) => o.path.endsWith(".js")).map(async (o) => ({ kind: o.kind, text: await o.text() })));
  const entry = js.filter((o) => o.kind === "entry-point");
  expect(entry.length).toBe(1);
  expect(js.some((o) => o.text.includes(XTERM_MARK))).toBe(false);
  // The shared constant is computed (`${XTERM_PATH}?v=${version}`), so the entry carries its parts, not the joined string.
  expect(entry[0]!.text).toContain(XTERM_PATH);
  expect(entry[0]!.text).toContain("?v=");
  expect(entry[0]!.text).toContain(XTERM_VERSION);
  // Its stylesheet is still bundled from the view's CSS import.
  const css = (await Promise.all(result.outputs.filter((o) => o.path.endsWith(".css")).map((o) => o.text()))).join("");
  expect(css).toContain(".xterm-helper-textarea");
}, 60_000);

test("UI source never renders raw HTML (prompt text must stay plain text)", async () => {
  for await (const f of new Bun.Glob("src/web/**/*.tsx").scan()) {
    expect({ f, raw: (await Bun.file(f).text()).includes("dangerouslySetInnerHTML=") }).toEqual({ f, raw: false });
  }
});
