import { expect, test } from "bun:test";
import { join } from "node:path";

// QC T-400 (qc-11): the dashboard went blank (empty #root) in a real browser.
// Cause (guess): src/web/components/browser.history.filters.tsx:3 imports the VALUE
// HISTORY_OUTCOMES from src/browser/browser.history.ts, a server module that pulls in
// node:fs, node:os (via config.managers.limits.ts:1). The web bundle then contains
// `import ... from "node:os"`, which a browser cannot load, so the whole app fails to start.
// Fix: move HISTORY_OUTCOMES (and the HistoryOutcome type) to a browser-safe file.
const ROOT = join(import.meta.dir, "..");

/** The node: modules a browser bundle of `entry` still imports (static, side-effect or dynamic). */
async function nodeImportsOf(entry: string): Promise<string[]> {
  const out = await Bun.build({ entrypoints: [join(ROOT, entry)], target: "browser", external: ["node:*"], minify: false });
  expect(out.success).toBe(true);
  const text = (await Promise.all(out.outputs.map((o) => o.text()))).join("\n");
  return [...new Set([...text.matchAll(/(?:from|import|require)\s*\(?\s*"(node:[a-z/_]+)"/g)].map((m) => m[1]!))];
}

test("the Browser page's web code bundles for a browser without node: imports", async () => {
  expect(await nodeImportsOf("src/web/pages/browser.page.tsx")).toEqual([]);
});

// Guard for the whole class: any value import from a server module anywhere in the dashboard blanks the page.
test("the whole dashboard bundles for a browser without node: imports", async () => {
  expect(await nodeImportsOf("src/web/main.tsx")).toEqual([]);
});
