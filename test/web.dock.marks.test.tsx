// The pictures of the workspace's cards: closed cards' states, the empty line and project names.
import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { NothingNow } from "../src/web/components/workspace.dock.cards.tsx";
import { factMarks } from "../src/web/components/workspace.dock.marks.tsx";
import { SinceLines } from "../src/web/components/workspace.dock.since.tsx";

const html = (node: React.ReactNode) => renderToStaticMarkup(<>{node}</>);
const text = (markup: string) => markup.replace(/<[^>]*>/g, "");

test("a closed card marks each state it counts and keeps its words", () => {
  const out = html(factMarks("2 working · 1 waits for you"));
  expect(text(out)).toBe("2 working · 1 waits for you");
  expect(out.indexOf('data-act="think"')).toBeGreaterThan(-1);
  expect(out.indexOf('data-act="you"')).toBeGreaterThan(out.indexOf("2 working"));
});

test("a plain fact has no picture; a day's counts and an unchecked card have theirs", () => {
  expect(html(factMarks("Nothing new"))).not.toContain("<svg");
  expect(html(factMarks("2 need checking"))).toContain("lucide-clipboard-check");
  expect(html(factMarks("Not checked yet"))).toContain("lucide-circle-question-mark");
  expect(html(factMarks("Couldn't check"))).toContain("lucide-triangle-alert");
});

test("an empty card's line starts with the inbox", () => {
  expect(html(<NothingNow>Nothing here</NothingNow>)).toContain("lucide-inbox");
});

test("a project in a card is named with its picture, the name cut and not the picture", () => {
  const name = "a-project-name-of-forty-characters-long!";
  const view = { seen: true, span: { from: 0, to: 1 }, newNeeds: 0, finished: { count: 0, items: [] }, stuck: { count: 0, items: [] }, cost: { usd: 1, about: false, items: [{ project: name, usd: 1 }] } };
  const out = html(<SinceLines view={view as never} now={1} onOpen={() => {}} />);
  expect(out).toContain("lucide-folder-git");
  expect(out).toContain(`truncate">${name}</span>`);
});
