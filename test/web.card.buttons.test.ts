import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

// Buttons in the dock's cards stay small (docs/plans/smart-request-cards.md, "Buttons in every dock card").

const DIR = join(import.meta.dir, "..", "src", "web", "components");

/** Files the rule does not cover, each with why. */
const NOT_CARDS: Record<string, string> = {
  "workspace.dock.customize.tsx": "the Customize widgets panel is not a card",
};

/** Buttons that may use a normal size, each with why. */
const ALLOWED: { file: string; has: string; why: string }[] = [
  { file: "empty.state.tsx", has: 'page ? "sm" : "xs"', why: "the empty state of a whole page" },
  { file: "empty.state.tsx", has: 'page ? "px-3 py-1 max-sm:min-h-touch"', why: "the empty state of a whole page" },
  { file: "workspace.dock.cards.tsx", has: "rounded text-muted-foreground hover:bg-accent max-sm:size-11", why: "the card header's icons: no border or fill, inside a 44 px header row" },
  { file: "workspace.dock.menu.tsx", has: "rounded text-muted-foreground hover:bg-accent hover:text-foreground max-sm:size-11", why: "the card header's menu: no border or fill, inside a 44 px header row" },
];

const CARD_FILES = [
  "needs.row.tsx", "needs.list.tsx", "needs.all.tsx", "needs.ask.tsx", "card.actions.tsx", "empty.state.tsx", "reminder.line.tsx", "requests.actions.tsx",
  ...readdirSync(DIR).filter((f) => /^workspace\.dock\..*\.tsx$/.test(f) || f === "workspace.dock.tsx"),
].filter((f) => !NOT_CARDS[f]);

/** The text from `start` to the end of the opening tag or call, braces and quotes counted. */
function opening(src: string, start: number, end: ">" | ")"): string {
  let depth = 0;
  let quote = "";
  for (let i = start; i < src.length; i++) {
    const c = src[i]!;
    if (quote) { if (c === quote) quote = ""; continue; }
    if (c === '"' || c === "'" || c === "`") quote = c;
    else if (c === "{" || c === "(") depth++;
    else if (c === "}" || (c === ")" && !(depth === 1 && end === ")"))) depth--;
    else if (c === end && depth === (end === ")" ? 1 : 0) && src[i - 1] !== "=") return src.slice(start, i + 1);
  }
  return src.slice(start);
}

const tags = (src: string): string[] => [
  ...[...src.matchAll(/<(?:Button|button|PressButton)\b/g)].map((m) => opening(src, m.index, ">")),
  ...[...src.matchAll(/\bbuttonVariants\(\{/g)].map((m) => opening(src, m.index, ")")),
];

const BIG_SIZE = /\bsize(?:=|: )(?:\{[^}]*)?"(?:sm|default|lg|icon|icon-sm)"/;
const TALL = /(?<![-\w])(?:h|size)-(?:8|9|10|11)(?![-\w])/;
const TALL_ON_PHONE = /(?:max-sm|pointer-coarse):(?:h|size)-(?:9|10|11)(?![-\w])/;

function problems(file: string): string[] {
  const src = readFileSync(join(DIR, file), "utf8");
  const allowed = (text: string) => ALLOWED.some((a) => a.file === file && text.includes(a.has));
  const found = tags(src).flatMap((tag) => {
    if (allowed(tag)) return [];
    const why = BIG_SIZE.test(tag) ? "a size above xs" : /^<Button\b(?![^]*\bsize=)/.test(tag) ? "no size" : TALL.test(tag) ? "a tall button" : "";
    return why ? [`${why}: ${tag.slice(0, 120)}`] : [];
  });
  // Text fields are not buttons: their tags are left out before the classes kept in constants are read line by line.
  const rest = [...src.matchAll(/<(?:input|Input|textarea|select)\b/g)].reduce((s, m) => s.replace(opening(src, m.index, ">"), ""), src);
  return [...found, ...rest.split("\n").filter((l) => TALL_ON_PHONE.test(l) && !allowed(l)).map((l) => `tall on a phone: ${l.trim().slice(0, 120)}`)];
}

describe("buttons in the dock's cards", () => {
  for (const file of CARD_FILES) test(file, () => expect(problems(file)).toEqual([]));
});
