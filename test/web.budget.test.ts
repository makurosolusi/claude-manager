// The speed limit of the first open (docs/plans/fast-dashboard.md F12): what a browser must download before the landing page works.
import { beforeAll, describe, expect, test } from "bun:test";
import { APP_PAGE, APP_PREFIX, buildApp, compress } from "../src/server/app.assets.ts";

/** Measured 983,207 B (Bun 1.4.2). Raised by 2,000 for the request and dot pictures (their icons and word table); measured 1,002,240 B. */
// 1,008,000: measured 1,005,850 with the status bar (in the frame of every wide page; its sign-in sheet and the system
// details load on demand; 1,003,820 before it), rounded up to the next 1,000 plus 2,000.
// 1,011,000: measured 1,008,719 with the icons of "Needs you", Done and Not right yet (on the opening page, so not on
// demand), rounded up the same way.
// 1,012,000: measured 1,011,408 with the upload code (a failed download of it would cost the owner the file he attached, so not on
// demand), rounded up to the next 1,000.
// 1,013,000: measured 1,012,128 with Desktop's menu entry, icon and "Needs you" words (all on the opening page, so not on
// demand), rounded up to the next 1,000.
// 1,028,000: measured 1,026,071 with the conversation that survives interruptions, the voice keys (also outside the
// dashboard) and the held-request card (a voice key must answer the first press on any page, so not on demand), rounded up to
// the next 1,000 plus 1,000.
// 981,000: measured 965,785 with the right panel's cards downloaded after the page starts (1,071,927 before it), rounded up to the
// next 1,000 plus 15,000 for the work already planned for this release.
const MAX_FIRST_LOAD_GZIP_BYTES = 981_000;
/** Text only these libraries' code carries: recharts' class names and Monaco's global. */
const HEAVY = { recharts: "recharts-cartesian-axis", monaco: "MonacoEnvironment" };

/** Text only the page of a terminal's own window carries (components/terminal.window.tsx). */
const TERMINAL_WINDOW = "The terminal is back in the dashboard";

/** Text only the right panel's cards carry (components/workspace.dock.tsx). */
const DOCK_CARDS = "All widgets are hidden. Use Customize widgets";

let files: Awaited<ReturnType<typeof buildApp>>;
let first: Map<string, Uint8Array<ArrayBuffer>>;

beforeAll(async () => {
  files = await buildApp();
  const html = await files.get(APP_PAGE)!.text();
  const queue = [...html.matchAll(/<(?:script|link)\b[^>]*?(?:src|href)="([^"]+)"/g)].map((m) => m[1]!.slice(APP_PREFIX.length));
  first = new Map();
  for (const name of queue) {
    if (first.has(name)) continue;
    const bytes = new Uint8Array(await files.get(name)!.arrayBuffer());
    first.set(name, bytes);
    if (!name.endsWith(".js")) continue;
    // Static imports only: an `import()` is downloaded when its page or feature is used.
    const imports = new Bun.Transpiler({ loader: "js" }).scanImports(new TextDecoder().decode(bytes));
    for (const i of imports) if (i.kind === "import-statement") queue.push(i.path.slice(APP_PREFIX.length));
  }
}, 60_000);

describe("the first load", () => {
  const scripts = () => [...first].filter(([name]) => name.endsWith(".js")).map(([, bytes]) => new TextDecoder().decode(bytes)).join("\n");

  test("script, static imports and style stay under the limit", () => {
    const sizes = [...first].map(([name, bytes]) => ({ name, gzip: compress(bytes, "gzip").byteLength, br: compress(bytes, "br").byteLength }));
    const total = (key: "gzip" | "br") => sizes.reduce((sum, s) => sum + s[key], 0);
    console.log(`first load: gzip ${total("gzip")}, br ${total("br")}`, sizes);
    expect(total("gzip")).toBeLessThanOrEqual(MAX_FIRST_LOAD_GZIP_BYTES);
  }, 60_000);

  test("a terminal's own window is not part of it", () => {
    expect(scripts()).not.toContain(TERMINAL_WINDOW);
  });

  test("the right panel's cards are not part of it", async () => {
    expect(scripts()).not.toContain(DOCK_CARDS);
    const later = await Promise.all([...files].filter(([name]) => name.endsWith(".js") && !first.has(name)).map(([, file]) => file.text()));
    expect(later.filter((code) => code.includes(DOCK_CARDS))).toHaveLength(1); // the mark is still a real one
  });

  test("charts and the code editor are not part of it", () => {
    for (const [library, mark] of Object.entries(HEAVY)) expect({ library, loaded: scripts().includes(mark) }).toEqual({ library, loaded: false });
  });
});
