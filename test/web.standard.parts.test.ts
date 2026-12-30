import { expect, test } from "bun:test";

// T-1522: the dashboard has one pagination (components/pagination.tsx). This fails when a file builds its own.

/** Files that may show a left and a right arrow together, each with why that is not a pager. */
const ARROWS: Record<string, string> = {
  "components/pagination.tsx": "the one pagination",
  "components/browser.lightbox.tsx": "lightbox: steps through screenshots",
  "components/chat.lightbox.view.tsx": "lightbox: steps through pictures",
  "components/detail.window.tsx": "detail window: walks the opened item one at a time",
  "components/gantt.frame.tsx": "timeline: moves the visible days",
  "components/journey.timeline.view.tsx": "timeline: moves through time",
  "lib/icon.map.ts": "icon registry: imports every icon by name, draws nothing",
};

const label = (word: string) => new RegExp(`["'\`>](${word})["'\`<]`, "i");
const PREVIOUS = label("previous page|prev page|halaman sebelumnya");
const NEXT = label("next page|halaman berikutnya");

/** Why `source` is a home-made pager, or nothing. */
function homeMade(file: string, source: string): string | undefined {
  if (file === "components/pagination.tsx") return;
  if (PREVIOUS.test(source) && NEXT.test(source)) return "names a previous page and a next page";
  const icons = [...source.matchAll(/import\s*\{([^}]*)\}\s*from\s*["']lucide-react["']/g)].map((m) => m[1]).join(",");
  if (/\bChevrons?Left\b/.test(icons) && /\bChevrons?Right\b/.test(icons) && !ARROWS[file]) return "has a left and a right chevron";
}

const WEB = `${import.meta.dir}/../src/web`;
const read = async () => Promise.all([...new Bun.Glob("**/*.{ts,tsx}").scanSync(WEB)].map(async (file) => [file, await Bun.file(`${WEB}/${file}`).text()] as const));

test("no file in src/web builds its own pager: use Pager or TablePagination", async () => {
  const files = await read();
  expect(files.length).toBeGreaterThan(100);
  expect(files.flatMap(([file, source]) => { const why = homeMade(file, source); return why ? [`src/web/${file} ${why}`] : []; })).toEqual([]);
});

test("the guard sees a home-made pager", () => {
  expect(homeMade("components/x.tsx", `<button aria-label="Previous page"/><button aria-label="Next page"/>`)).toBeDefined();
  expect(homeMade("components/x.tsx", `words({ a: "Halaman sebelumnya", b: "Halaman berikutnya" })`)).toBeDefined();
  expect(homeMade("components/x.tsx", `import { ChevronLeft, ChevronRight } from "lucide-react";`)).toBeDefined();
  expect(homeMade("components/x.tsx", `import { ChevronRight } from "lucide-react";`)).toBeUndefined();
});

test("every exception still has both arrows", async () => {
  const files = new Map(await read());
  for (const file of Object.keys(ARROWS)) expect([file, /ChevronLeft[\s\S]*ChevronRight/.test(files.get(file) ?? "")]).toEqual([file, true]);
});
