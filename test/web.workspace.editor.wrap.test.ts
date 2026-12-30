import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
// Monaco's own computer and its own default break characters: what `wrapLine` must agree with.
// @ts-expect-error Monaco ships no types for its internal modules.
import { MonospaceLineBreaksComputerFactory } from "../node_modules/monaco-editor/esm/vs/editor/common/viewModel/monospaceLineBreaksComputer.js";
// @ts-expect-error Monaco ships no types for its internal modules.
import { EditorOptions } from "../node_modules/monaco-editor/esm/vs/editor/common/config/editorOptions.js";
import { wrapColumns, wrapLine, type Wrapped } from "../src/web/lib/workspace.editor.wrap.ts";

const HALF = 7.828125; // Menlo 13 px
const factory = new MonospaceLineBreaksComputerFactory(EditorOptions.wordWrapBreakBeforeCharacters.defaultValue, EditorOptions.wordWrapBreakAfterCharacters.defaultValue);

/** The rows Monaco makes of each line, wrappingIndent Same (1), tab size 2. */
function monaco(lines: string[], columns: number, fullWidth: number): Wrapped[] {
  const font = { typicalHalfwidthCharacterWidth: HALF, typicalFullwidthCharacterWidth: HALF * fullWidth, fontSize: 13 };
  const computer = factory.createLineBreaksComputer({ getLineContent: (n: number) => lines[n]!, getLineInjectedText: () => null }, font, 2, columns, EditorOptions.wrappingIndent.defaultValue, "normal", false, false);
  lines.forEach((_, i) => computer.addRequest(i, null));
  return computer.finalize().map((data: { breakOffsets: number[]; wrappedTextIndentLength: number } | null, i: number) => (data
    ? { rows: data.breakOffsets.map((to, n) => lines[i]!.slice(data.breakOffsets[n - 1] ?? 0, to)), indent: data.wrappedTextIndentLength }
    : { rows: [lines[i]!], indent: 0 }));
}

const read = (path: string) => readFileSync(join(import.meta.dir, "..", path), "utf8").split("\n");
const CASES = [
  "Line 1: the demo tool reads a folder, sorts what it finds and writes a report.",
  "see src/web/components/workspace.editor.plain.tsx/and/a/much/longer/path/without/any/space/at/all.ts?x=1&y=2",
  "  - item one of a list that goes on and on until it has to wrap (twice) at [least] on a narrow screen",
  "\tindented by a tab, then words words words words words words words words words words words words",
  "\t \t  mixed indent\twith\ttabs inside the line\tand\tmore\ttabs\tafter\tthat\tto\twrap\tthe\tline",
  "日本語の文章は単語の間に空白がありません。だからどこでも折り返せます（たぶん）。「かぎ括弧」もあります。",
  "emoji 🎉🎉🎉🎉🎉🎉🎉🎉🎉🎉🎉🎉🎉🎉🎉🎉🎉🎉🎉🎉🎉🎉🎉🎉 and 𝔘𝔫𝔦𝔠𝔬𝔡𝔢 ｆｕｌｌｗｉｄｔｈ ｔｅｘｔ ｈｅｒｅ too",
  "🎉 starts with a pair",
  "                                                            deeper than the width itself, then words",
  "control\u0001characters\u0002in the middle of a rather long line that has to wrap somewhere along the way",
  "a".repeat(200),
  "word      many      spaces                                                      after                  words",
  "“quoted” +plus £5 ¥6 ＄7 and {braces} (parens) ending.....!!!???///|||&&&;;;,,,",
  "",
  "x",
];
const changelog = read("CHANGELOG.md");
const part = changelog.slice(0, changelog.findIndex((l, i) => i > 8 && l.startsWith("## [")));
const TEXT = [...CASES, ...read("README.md"), ...read("docs/whatsnew.md"), ...part];

for (const columns of [1, 2, 20, 43, 80]) {
  for (const fullWidth of [13 / HALF, 2]) {
    test(`breaks and indents equal Monaco's at ${columns} columns, full width ${fullWidth.toFixed(2)}`, () => {
      expect(TEXT.map((l) => wrapLine(l, columns, { tabSize: 2, fullWidth }))).toEqual(monaco(TEXT, columns, fullWidth));
    });
  }
}

const wrap = (line: string, columns: number) => wrapLine(line, columns, { tabSize: 2, fullWidth: 2 });

test("a word that ends past the width moves down whole, and wrapped rows repeat the line's indent", () => {
  expect(wrap("Line 1: the demo tool reads a folder, sorts what", 43).rows).toEqual(["Line 1: the demo tool reads a folder, ", "sorts what"]);
  expect(wrap("  - item that is too long for one row", 20).indent).toBe(2);
  expect(wrap("", 43)).toEqual({ rows: [""], indent: 0 });
});

test("no width means no wrapping, and a very long line stays quick", () => {
  expect(wrapColumns(0, HALF)).toBe(0);
  expect(wrapColumns(300, 0)).toBe(0);
  expect(wrapColumns(5, HALF)).toBe(1);
  expect(wrapColumns(43 * HALF + 12, HALF)).toBe(43);
  expect(wrap("some words here", 0).rows).toEqual(["some words here"]);
  const began = performance.now();
  expect(wrap("ab ".repeat(70_000), 43).rows.join("")).toHaveLength(210_000);
  expect(wrap("y".repeat(200_000), 1).rows).toHaveLength(200_000);
  expect(performance.now() - began).toBeLessThan(1000);
});
