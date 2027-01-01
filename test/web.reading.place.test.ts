// T-2748: the sentence being read is lit in the message's own text: at the right place, or not at all.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readAlong, resetLight } from "../src/web/lib/reading.light.ts";
import { pageWords, placeWords, rowText } from "../src/web/lib/reading.place.ts";
import { wordTimes } from "../src/web/lib/subtitle.timing.ts";

const g = globalThis as Record<string, unknown>;
const saved = Object.fromEntries(["document", "CSS", "Highlight", "requestAnimationFrame", "cancelAnimationFrame"].map((k) => [k, g[k]]));

interface FakeNode { nodeType: number; nodeValue: string | null; tagName?: string; childNodes: FakeNode[]; matches?: (s: string) => boolean; isConnected: boolean }
/** An element of the message with its text and children. */
const h = (tag: string, ...kids: (FakeNode | string)[]): FakeNode => ({
  nodeType: 1, nodeValue: null, tagName: tag.toUpperCase(), isConnected: true, matches: (s) => s.split(", ").includes(tag),
  childNodes: kids.map((k) => (typeof k === "string" ? { nodeType: 3, nodeValue: k, childNodes: [], isConnected: true } : k)),
});
class FakeRange {
  a: FakeNode | null = null; b: FakeNode | null = null; from = 0; to = 0; collapsed = false;
  setStart(n: FakeNode, at: number) { this.a = n; this.from = at; }
  setEnd(n: FakeNode, at: number) { this.b = n; this.to = at; }
  get startContainer() { return this.a; }
  get endContainer() { return this.b; }
  getBoundingClientRect() { return { top: 1 }; }
}
let frames: (() => void)[] = [];
const painted = new Map<string, { range: FakeRange }>();
beforeEach(() => {
  frames = [];
  painted.clear();
  resetLight();
  Object.assign(g, {
    document: { createRange: () => new FakeRange() }, CSS: { highlights: painted }, Highlight: class { priority = 0; constructor(readonly range: FakeRange) {} },
    requestAnimationFrame: (f: () => void) => frames.push(f), cancelAnimationFrame: () => { frames = []; },
  });
});
afterEach(() => { Object.assign(g, saved); });

/** The text a tint lies over. */
const over = (row: FakeNode, name: "cm-voice-sentence" | "cm-voice-word") => {
  const r = painted.get(name)?.range, t = rowText(row as unknown as Node);
  if (!r) return null;
  const at = (n: FakeNode | null) => t.nodes.find((x) => x.node === (n as unknown as Node))!.from;
  return t.text.slice(at(r.a) + r.from, at(r.b) + r.to).replace(/\s+/g, " ");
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
  test("the same sentence twice: the second time at the second place", () => {
    const row = h("li", h("p", "All tests pass now."), h("p", "Then I changed it."), h("p", "All tests pass now."));
    const second = (row.childNodes[2]!.childNodes[0]);
    read(row, "c0", "All tests pass now.").stop();
    read(row, "c1", "Then I changed it.").stop();
    read(row, "c2", "All tests pass now.");
    expect(painted.get("cm-voice-sentence")!.range.a).toBe(second!);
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
