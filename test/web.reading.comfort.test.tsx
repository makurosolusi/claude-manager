// C2, C9, C10, H7: line length, wide code and tables, and the request card he can keep on one line while he reads.
import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { Journey } from "../src/board/journey.types.ts";
import { Markdown } from "../src/web/components/claude.md.preview.tsx";
import { MessageText } from "../src/web/components/manager.chat.text.tsx";
import { JourneyCard } from "../src/web/components/workspace.journey.tsx";
import { Prose } from "../src/web/components/workspace.message.tsx";
import { readWrap, WRAP_KEY, writeWrap } from "../src/web/lib/code.wrap.ts";
import { CHAT_COLUMN, READING_LINES } from "../src/web/lib/workspace.layout.ts";

const journey: Journey = {
  requestId: 1, title: "Add a login page", asked: "Please add login", askedAt: 0, state: "working", steps: [{ title: "Build the form", state: "now" }],
  done: 0, total: 1, eta: null, waiting: [], events: [], updatedAt: 1,
};
const card = (over: Partial<Parameters<typeof JourneyCard>[0]> = {}) => renderToStaticMarkup(<JourneyCard journeys={[journey]} hidePaths={false} chatId="c1" {...over} />);

describe("text lines", () => {
  test("words stop near 75 letters while the column, and so code and cards, keeps its width", () => {
    expect(CHAT_COLUMN).toContain("max-w-[760px]");
    expect(READING_LINES).toContain("max-w-[34rem]");
    expect(READING_LINES).not.toContain("pre");
  });
  test("the rule still finds an answer's text", () => {
    const hook = /div\.([^>]+)>/.exec(READING_LINES)![1]!.replaceAll("\\", "");
    expect(renderToStaticMarkup(<Prose text="hi" />).match(/^<div [^>]*?class="([^"]*)"/)![1]!.split(" ")).toContain(hook);
  });
});

describe("wide code and tables", () => {
  const code = "```ts\nconst x = 1;\n```";
  test("code scrolls inside a box that can fade, both in answers and in messages", () => {
    expect(renderToStaticMarkup(<Markdown text={code} />)).toContain("data-code-scroll");
    expect(renderToStaticMarkup(<MessageText text={code} />)).toContain("data-code-scroll");
  });
  test("a table sits in the fading scroll box", () => {
    expect(renderToStaticMarkup(<Markdown text={"| a | b |\n|---|---|\n| 1 | 2 |"} />)).toMatch(/overflow-x-auto[^>]*><table/);
  });
  test("Wrap lines is remembered; blocked storage means no wrap", () => {
    const m = new Map<string, string>();
    const store = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
    expect(readWrap(store)).toBe(false);
    writeWrap(true, store);
    expect(m.get(WRAP_KEY)).toBe("1");
    expect(readWrap(store)).toBe(true);
    writeWrap(false, store);
    expect(readWrap(store)).toBe(false);
    expect(readWrap({ getItem: () => { throw new Error("blocked"); } })).toBe(false);
  });
});

describe("the request card", () => {
  /** The card as it draws once he has minimised it. */
  const minimised = () => {
    const real = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
    Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: (k: string) => (k === "cm-journey-folded" ? "1" : null) } });
    try { return card({ defaultOpen: true }); } finally {
      if (real) Object.defineProperty(globalThis, "localStorage", real); else delete (globalThis as { localStorage?: unknown }).localStorage;
    }
  };
  test("minimised it is one thin line: the title stays, badge, steps and x step aside", () => {
    const html = minimised();
    expect(html).toContain("Add a login page");
    expect(html).toContain("min-h-6");
    expect(html).not.toContain("Hide for this chat");
    expect(html).not.toContain("tabular-nums"); // the step count
    expect(card()).toContain("tabular-nums");
  });
  test("minimised on a phone it takes a 44 px touch (24 px line, 10 px more above and below) without growing", () => {
    const html = minimised();
    for (const c of ["min-h-6", "max-sm:after:absolute", "max-sm:after:-inset-y-2.5"]) expect(html).toContain(c);
    expect(html).not.toMatch(/<section[^>]*overflow-hidden/); // which would cut the touch area off
    expect(card()).not.toContain("max-sm:after:");
  });
  test("on a phone it says how many work, and its body holds the team", () => {
    const html = card({ team: { word: "2 working", node: <p>the team</p> }, defaultOpen: true });
    expect(html).toContain("2 working");
    expect(html).toContain("the team");
    expect(card({ team: { word: "2 working", node: null }, journeys: [{ ...journey, waiting: ["Pick a colour"] }] })).toContain("Waiting for you");
  });
});
