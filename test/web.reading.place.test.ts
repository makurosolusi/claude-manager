// T-2748: the sentence being read is lit in the message's own text: at the right place, or not at all.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readAlong, resetLight } from "../src/web/lib/reading.light.ts";
import { pageWords, placeWords, rowText } from "../src/web/lib/reading.place.ts";
import { wordTimes } from "../src/web/lib/subtitle.timing.ts";

const g = globalThis as Record<string, unknown>;
const saved = Object.fromEntries(["document", "CSS", "Highlight", "requestAnimationFrame", "cancelAnimationFrame"].map((k) => [k, g[k]]));

interface FakeNode { nodeType: number; nodeValue: string | null; textContent: string; tagName?: string; firstChild?: FakeNode | null; childNodes: FakeNode[]; matches?: (s: string) => boolean; isConnected: boolean }
/** An element of the message with its text and children. */
const h = (tag: string, ...kids: (FakeNode | string)[]): FakeNode => {
  const childNodes = kids.map((k) => (typeof k === "string" ? { nodeType: 3, nodeValue: k, textContent: k, childNodes: [], isConnected: true } : k));
  return {
    nodeType: 1, nodeValue: null, textContent: childNodes.map((c) => c.textContent).join(""), tagName: tag.toUpperCase(), isConnected: true,
    matches: (s) => s.split(", ").includes(tag), childNodes, firstChild: childNodes[0] ?? null,
  };
};
class FakeRange {
  a: FakeNode | null = null; b: FakeNode | null = null; from = 0; to = 0; collapsed = false;
  setStart(n: FakeNode, at: number) { this.a = n; this.from = at; }
  setEnd(n: FakeNode, at: number) { this.b = n; this.to = at; }
  get startContainer() { return this.a; }
  get endContainer() { return this.b; }
  get startOffset() { return this.from; }
  get endOffset() { return this.to; }
  getBoundingClientRect() { return { top: 1 }; }
}
let frames: (() => void)[] = [];
const painted = new Map<string, { ranges: FakeRange[] }>();
beforeEach(() => {
  frames = [];
  painted.clear();
  resetLight();
  Object.assign(g, {
    document: { createRange: () => new FakeRange() }, CSS: { highlights: painted }, Highlight: class { priority = 0; ranges: FakeRange[]; constructor(...r: FakeRange[]) { this.ranges = r; } },
    requestAnimationFrame: (f: () => void) => frames.push(f), cancelAnimationFrame: () => { frames = []; },
  });
});
afterEach(() => { Object.assign(g, saved); });

/** The text a tint lies over. */
const over = (row: FakeNode, name: "cm-voice-sentence" | "cm-voice-word") => {
  const got = painted.get(name)?.ranges, t = rowText(row as unknown as Node);
  if (!got) return null;
  const at = (n: FakeNode | null) => t.nodes.find((x) => x.node === (n as unknown as Node))!.from;
  return got.map((r) => t.text.slice(at(r.a) + r.from, at(r.b) + r.to)).join(" ").replace(/\s+/g, " ");
};
const line = (id: string, text: string, clock = () => 0) => ({ id, text, turn: "t1", msgId: "a", times: wordTimes(text, 10), clock });
const read = (row: FakeNode, id: string, text: string, clock?: () => number) => readAlong(row as unknown as HTMLElement, line(id, text, clock), () => undefined);

describe("the tint", () => {
  test("lies over the sentence and its word, also through a link and bold words, and goes with the reading", () => {
    const row = h("li", h("p", "Done. See ", h("a", "the log"), " for the ", h("strong", "build"), " \u{1F389} result. Next step."));
    let now = 0;
    const light = read(row, "c0", "See the log for the build result.", () => now);
    expect(over(row, "cm-voice-sentence")).toBe("See the log for the build \u{1F389} result");
    frames.at(-1)!();
    expect(over(row, "cm-voice-word")).toBe("See");
    now = 9.9;
    frames.at(-1)!();
    expect(over(row, "cm-voice-word")).toBe("result");
    light.stop();
    expect(painted.size).toBe(0);
  });
  test("code blocks and buttons are passed over, a table is read row by row", () => {
    const row = h("li", h("p", "Run this first:"), h("pre", "Run this first again"), h("button", "Copy"), h("table", h("tr", h("th", "Name"), h("th", "State")), h("tr", h("td", "Build"), h("td", "green now"))));
    read(row, "c0", "Name State, Build, green now.");
    expect(over(row, "cm-voice-sentence")).toBe("Name State Build green now");
    expect(rowText(row as unknown as Node).text).not.toContain("again");
  });
  test("a wide table: the cells are lit, although the voice says the column's name before each of them", () => {
    const tr = (cell: string, ...text: string[]) => h("tr", ...text.map((t) => h(cell, ...(t ? [t] : []))));
    const row = h("li", h("p", "Closed for two days."), h("table",
      h("thead", tr("th", "Shop", "Target this week", "Sold in the same week", "Short note")),
      h("tbody", tr("td", "Denpasar", "400", "782", "Coffee ran out"), tr("td", "Ubud", "300", "", "Busy"), tr("td", "Kuta", "90", "61", ""))), h("p", "That is all."));
    let now = 0;
    const first = read(row, "c0", "Denpasar: Target this week 400, Sold in the same week 782, Short note Coffee ran out.", () => now);
    const word = (at: number) => { now = at; frames.at(-1)!(); return over(row, "cm-voice-word"); };
    expect([over(row, "cm-voice-sentence"), word(0), word(2.2), word(9.9)]).toEqual(["Denpasar 400 782 Coffee ran out", "Denpasar", null, "out"]);
    first.stop();
    read(row, "c1", "Ubud: Target this week 300, Short note Busy. Kuta: Target this week 90, Sold in the same week 61.");
    expect(over(row, "cm-voice-sentence")).toBe("Ubud 300 Busy Kuta 90 61");
    read(row, "c2", "That is all.");
    expect(over(row, "cm-voice-sentence")).toBe("That is all");
  });
  test("a code block between two read sentences is not tinted with them", () => {
    const before = h("p", "This is the command I used:"), code = h("pre", "pmset -g"), after = h("p", "After that it ran all night.");
    read(h("li", before, code, after), "c0", "This is the command I used: After that it ran all night.");
    expect(painted.get("cm-voice-sentence")!.ranges.map((r) => [r.a, r.b])).toEqual([[before.childNodes[0]!, before.childNodes[0]!], [after.childNodes[0]!, after.childNodes[0]!]]);
  });
  test("the same sentence twice: the second time at the second place", () => {
    const row = h("li", h("p", "All tests pass now."), h("p", "Then I changed it."), h("p", "All tests pass now."));
    const second = (row.childNodes[2]!.childNodes[0]);
    read(row, "c0", "All tests pass now.").stop();
    read(row, "c1", "Then I changed it.").stop();
    read(row, "c2", "All tests pass now.");
    expect(painted.get("cm-voice-sentence")!.ranges[0]!.a).toBe(second!);
  });
  test("words the message does not have: no tint", () => {
    const row = h("li", h("p", "The build is green."));
    const light = read(row, "c0", "Something else is being said here.");
    expect([painted.size, light.at()]).toEqual([0, null]);
  });
  test("a browser without the Highlight API: nothing throws and the place is still known", () => {
    Object.assign(g, { CSS: undefined, Highlight: undefined });
    const light = read(h("li", h("p", "The build is green.")), "c0", "The build is green.");
    frames.at(-1)!();
    expect(light.at()).not.toBeNull();
    light.stop();
  });
});

describe("placeWords", () => {
  const at = (page: string, said: string, start = 0) => placeWords(pageWords(page), pageWords(said).map((w) => w.word), start);
  test("what the voice leaves out or adds does not lose the place", () => {
    expect(at("I pushed abc123f to main and it is live", "I pushed to main and it is live")).toEqual([0, 1, 3, 4, 5, 6, 7, 8]);
    expect(at("Open https www example com docs page for the rest of it", "Open the link for the rest of it")?.slice(-5).every((p) => p !== null)).toBe(true);
  });
  test("a short sentence only whole, and close to the last place", () => {
    expect(at("Is it ready? Yes, done.", "Yes, done.")).toEqual([3, 4]);
    expect(at("Is it ready? Yes.", "Yes, done.")).toBeNull();
    expect(at(`${"word ".repeat(60)} done`, "Done.")).toBeNull();
  });
  test("nothing said, nothing on the page", () => {
    expect(at("Some text", "")).toBeNull();
    expect(at("", "Some text here")).toBeNull();
  });
});
