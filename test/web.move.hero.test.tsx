// Hero motion (T-1526): only from a place that can be seen, and only for what is really new.
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { sentHero } from "../src/web/components/workspace.active.foot.tsx";
import { ideaAdded } from "../src/web/components/workspace.ideas.tsx";
import { shownRect } from "../src/web/lib/move.ts";

const KEYS = ["getComputedStyle", "matchMedia", "document", "innerHeight", "innerWidth", "requestAnimationFrame"] as const;
const saved = KEYS.map((k) => [k, (globalThis as any)[k]] as const);
const root = {};
let reduced = false;
let composer: unknown = null;
let frames: (() => void)[] = [];
Object.assign(globalThis, {
  innerHeight: 800,
  innerWidth: 400,
  document: { documentElement: root, getElementById: () => composer },
  getComputedStyle: (el: any) => ({ overflowY: el.overflowY ?? "visible", getPropertyValue: (n: string) => (n.startsWith("--motion") ? "200ms" : "") }),
  matchMedia: () => ({ matches: reduced }),
  requestAnimationFrame: (f: () => void) => frames.push(f),
});
afterAll(() => { for (const [k, v] of saved) (globalThis as any)[k] = v; });
beforeEach(() => { reduced = false; composer = null; frames = []; });

const rect = (left: number, top: number, width = 300, height = 40) => ({ left, top, width, height, right: left + width, bottom: top + height });
const el = (r: ReturnType<typeof rect>, parentElement: unknown = root, overflowY?: string) =>
  ({ parentElement, overflowY, getBoundingClientRect: () => r }) as unknown as HTMLElement;

describe("where a hero may start", () => {
  test("an element in sight gives its place; none, undrawn or off screen gives nothing", () => {
    expect(shownRect(el(rect(10, 700)))?.top).toBe(700);
    expect(shownRect(null)).toBeNull();
    expect(shownRect(el(rect(10, 700, 0, 0)))).toBeNull();
    expect(shownRect(el(rect(10, 900)))).toBeNull();
  });
  test("an element scrolled out of its box is not in sight", () => {
    const box = el(rect(0, 100, 400, 500), root, "auto");
    expect(shownRect(el(rect(10, 40), box))).toBeNull();
    expect(shownRect(el(rect(10, 200), box))).not.toBeNull();
  });
});

describe("a sent message", () => {
  const bubble = (flights: Keyframe[][]) => ({ getBoundingClientRect: () => rect(0, 500), animate: (f: Keyframe[]) => flights.push(f) });
  const send = () => {
    const flights: Keyframe[][] = [];
    const rows: unknown[] = [bubble(flights)];
    sentHero(() => ({ querySelectorAll: () => rows }) as unknown as HTMLElement);
    return { flights, rows };
  };

  test("only the new bubble flies, from the message box", () => {
    composer = el(rect(20, 700));
    const s = send();
    s.rows.push(bubble(s.flights));
    frames.forEach((f) => f());
    expect(s.flights.length).toBe(1);
    expect(s.flights[0]![0]!.transform).toBe("translate(20px, 200px)");
  });
  test("no new bubble, no box, or reduced motion: nothing flies", () => {
    composer = el(rect(20, 700));
    const none = send();
    frames.forEach((f) => f());
    composer = null;
    const boxless = send();
    boxless.rows.push(bubble(boxless.flights));
    composer = el(rect(20, 700));
    reduced = true;
    frames = [];
    const still = send();
    still.rows.push(bubble(still.flights));
    frames.forEach((f) => f());
    expect([...none.flights, ...boxless.flights, ...still.flights]).toEqual([]);
  });
});

describe("a new idea", () => {
  const list = (open: string[], deleted: string[] = []) => ({ open: open.map((id) => ({ id })), discussed: [], deleted: deleted.map((id) => ({ id })) }) as never;

  test("is one added to the same project after the first list", () => {
    const first = ideaAdded(null, "p", list(["a"], ["b"]));
    expect(first.added).toBe(false);
    expect(ideaAdded(first.next, "p", list(["c", "a"], ["b"])).added).toBe(true);
    expect(ideaAdded(first.next, "p", list(["a", "b"])).added).toBe(false);
    expect(ideaAdded(first.next, "q", list(["z"])).added).toBe(false);
  });
});
