import { expect, test } from "bun:test";
import { join } from "node:path";

// docs/ux.md "Separating things" (T-1800): things are told apart by background and space, not by stripes and frames.

const WEB = join(import.meta.dir, "..", "src", "web");

/** A thick or coloured stripe down a side. `after:w-0.5` (a resize handle's hover) is not one: it shows only while pointed at. */
const STRIPE = /(?<![\w:-])(?:border-[lr]-(?:[1-9]|\[|(?:tone|role|primary|brand|current|ring|model|ext)\b)|w-0\.5(?![\w.])|w-\[3px\])|before:w-/;
/** The strong control border on anything that is no form control and takes no focus: a frame around content. */
const FRAME = (line: string): boolean => /(?<![\w-])border-input(?![\w/-])/.test(line) && !/focus|FOCUS|<(?:input|select|textarea)\b/.test(line);

/** file → why its line stays. It may only shrink: an entry that matches nothing fails. */
const ALLOWED: Record<string, string> = {
  "components/claude.md.preview.tsx": "Markdown blockquote: the typographic convention, one neutral thin line",
  "components/companion.balloon.tsx": "the tail of a speech balloon: two sides of a turned square",
  "components/gantt.header.tsx": "the today marker on a time axis",
  "components/ui/button.tsx": "the outline button is a control; its focus style is on the shared base line",
  "components/ui/input.tsx": "the shared text input; its focus style is on the next line",
};

async function offenders(): Promise<Map<string, string[]>> {
  const found = new Map<string, string[]>();
  for await (const file of new Bun.Glob("**/*.{ts,tsx}").scan(WEB)) {
    const lines = (await Bun.file(join(WEB, file)).text()).split("\n");
    const bad = lines.filter((line) => STRIPE.test(line) || FRAME(line)).map((line) => line.trim().slice(0, 120));
    if (bad.length) found.set(file, bad);
  }
  return found;
}

test("the patterns catch a stripe and a frame, and leave controls and hairlines alone", () => {
  for (const bad of ["border-l-4 border-l-tone-danger", "rounded border-l-2 pl-2", "before:w-0.5", "w-[3px] rounded-full", "w-0.5 self-stretch"]) expect(STRIPE.test(bad)).toBe(true);
  for (const fine of ["border-l pl-3", "min-w-0.5 rounded", "after:w-0.5", "border-r-0", "gap-0.5"]) expect(STRIPE.test(fine)).toBe(false);
  expect(FRAME("rounded-xl border border-input bg-muted")).toBe(true);
  expect(FRAME("rounded-md border border-input focus-ring")).toBe(false);
});

test("no side stripes and no control borders around content in src/web", async () => {
  const found = await offenders();
  expect([...found].filter(([file]) => !ALLOWED[file])).toEqual([]);
  expect(Object.keys(ALLOWED).filter((file) => !found.has(file))).toEqual([]);
});
