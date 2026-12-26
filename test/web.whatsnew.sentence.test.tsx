import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { WhatsnewItem } from "../src/web/components/whatsnew.item.tsx";
import { formatRelease } from "../src/whatsnew/whatsnew.format.ts";
import { parseItem } from "../src/whatsnew/whatsnew.parse.ts";

// test-only fixtures
const LINES = [
  "A deleted profile can be restored for 7 days from [Open Machine](#/machine).",
  "The [Browser page](#/browser) now opens a page from one field, shows where your browsers stopped with pictures, and clears leftovers.",
  "**Board.** Drag cards. See `jobs` on the [Tasks page](#/tasks). <!-- highlight -->",
];
const WHOLE = [
  "A deleted profile can be restored for 7 days from Machine",
  "The Browser page now opens a page from one field, shows where your browsers stopped with pictures, and clears leftovers",
  "Board Drag cards. See jobs on the Tasks page",
];
const words = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").replace(/ \./g, ".").trim();

test("a jump link stays inside its sentence, as a link, on the page", () => {
  LINES.forEach((line, n) => {
    const html = renderToStaticMarkup(<WhatsnewItem item={parseItem(line, "improved")!} />);
    expect(words(html)).toContain(WHOLE[n]!);
    expect(html).toMatch(/<a href="#\/(machine|browser|tasks)" class="[^"]*underline[^"]*focus-ring/);
    expect(html.match(/<a /g)).toHaveLength(1); // no separate button repeats it
  });
});

test("the terminal prints the whole sentence in plain words, the address after it", () => {
  const text = formatRelease({ version: "1.0.0", date: null, items: [parseItem(LINES[0]!, "improved")!] });
  expect(text).toContain("  * A deleted profile can be restored for 7 days from Machine. (#/machine)");
  expect(text).not.toMatch(/\]\(|\[Open/);
});

test("Open stays only on a closing link; inside a sentence the page name stands alone", () => {
  const labels = (line: string) => parseItem(line, "improved")!.links.map((l) => l.label);
  expect(labels("[Open Live sessions](#/live) says plainly when memory is nearly full.")).toEqual(["Live sessions"]);
  expect(labels("Labels now say what is there ([Open Managers](#/managers)).")).toEqual(["Managers"]);
  expect(labels("Notes opens at once. [Open Notes](#/notes)")).toEqual(["Open Notes"]);
});

test("a highlight card drops the closing link that Try it already covers", () => {
  const item = parseItem("**Tasks board.** Drag cards to change their status. [Open Tasks](#/tasks) <!-- highlight -->", "new")!;
  const card = renderToStaticMarkup(<WhatsnewItem item={item} pinned />);
  expect(card.match(/<a /g)).toHaveLength(1);
  expect(words(card)).toContain("Drag cards to change their status. Try it");
  expect(words(renderToStaticMarkup(<WhatsnewItem item={item} />))).toContain("Open Tasks");
});
