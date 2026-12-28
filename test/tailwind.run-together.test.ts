// T-2159: `gap-3sm:grid-cols-2` is two class names that lost their space; the browser silently drops both.
import { expect, test } from "bun:test";

/** A digit, letter or `]` followed directly by a variant, its colon and the start of a utility; a lone `2xl:` or `@3xl:` is a variant itself. */
const RUN_TOGETHER = /(?<=[0-9A-Za-z\]])(?<!(?:^|[\s:!"'`@]|max-)[2-7](?=xl:))(?:max-sm|max-md|max-lg|sm|md|lg|xl|2xl|hover|focus|focus-visible|disabled|dark|group-hover|motion-reduce):(?=[a-z[\-!*@&])[^\s"'`]*/g;

/**
 * The pieces of a source file that can hold a quote: comments and regex literals (skipped), then strings (group 1).
 * A template may nest one template in `${}`. A quote without its pair (an apostrophe in JSX text) matches nothing.
 * Written out because TypeScript 7 ships no parser to call.
 */
const TOKEN = /\/\/.*|\/\*[\s\S]*?\*\/|(?<=[(,=:[!&|?;{}]\s*)\/(?![/*>])(?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\\n[])+\/|("(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\[\s\S]|\$\{(?:`(?:\\[\s\S]|[^`\\])*`|\{[^{}]*\}|[^{}`])*\}|[^`\\])*`)/g;

/** Every hit inside the quoted and template strings of one source file, as `file:line found`. */
function runTogether(file: string, code: string): string[] {
  const found: string[] = [];
  for (const token of code.matchAll(TOKEN)) {
    for (const hit of (token[1] ?? "").matchAll(RUN_TOGETHER)) {
      const at = token.index + hit.index;
      const word = code.slice(0, at).match(/[^\s"'`]*$/)![0] + hit[0];
      found.push(`${file}:${code.slice(0, at).split("\n").length} ${word}`);
    }
  }
  return found;
}

const scan = (text: string) => runTogether("x.tsx", `const a = ${JSON.stringify(text)};`);

test("finds class names that ran together", () => {
  expect(scan("gap-3sm:grid-cols-2")).toEqual(["x.tsx:1 gap-3sm:grid-cols-2"]);
  expect(scan("p-2max-sm:[&_button]:h-11")).toEqual(["x.tsx:1 p-2max-sm:[&_button]:h-11"]);
  expect(scan("size-4 [&>a]hover:flex")).toHaveLength(1);
  expect(runTogether("x.tsx", "const a = `x\n ${b} p-2md:flex`;")).toEqual(["x.tsx:2 p-2md:flex"]);
});

test("reads nested templates, and past comments, regexes and apostrophes", () => {
  expect(runTogether("x.ts", "const a = `x ${b ? `gap-3sm:flex` : \"\"}`;")).toHaveLength(1);
  expect(runTogether("x.tsx", "// a `gap-3sm:x`\n/* 'p-2md:x' */\nconst r = /[`\"']/; const a = \"p-2md:flex\";\n<p>Don't <b className=\"p-2lg:flex\" /></p>")).toEqual(["x.tsx:3 p-2md:flex", "x.tsx:4 p-2lg:flex"]);
});

test("leaves variants and ordinary words alone", () => {
  for (const text of ["gap-3 sm:grid-cols-2", "max-sm:p-2", "group-hover:flex", "[&>a]:sm:flex", "2xl:flex max-2xl:hidden", "@2xl:grid @3xl:gap-3 @max-2xl:hidden", "alarm: on", "https://example.com", "items:", "cmd: run", ""])
    expect(scan(text)).toEqual([]);
  expect(runTogether("x.ts", "const a = 1;")).toEqual([]);
});

test("no class name in src/web has run together with the next one", async () => {
  const found: string[] = [];
  let files = 0;
  for await (const file of new Bun.Glob("src/web/**/*.{ts,tsx}").scan(".")) {
    files++;
    found.push(...runTogether(file, await Bun.file(file).text()));
  }
  expect(files).toBeGreaterThan(0);
  expect(found).toEqual([]);
});
