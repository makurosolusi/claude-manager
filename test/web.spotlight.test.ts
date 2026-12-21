import { afterEach, beforeEach, expect, test } from "bun:test";
import { focusFromUrl, SPOT_REVEAL_EVENT, SPOT_SHOW_MS, spotlight } from "../src/web/lib/spotlight.ts";

/** Just enough of an element for spotlight(): parents, attributes, classes, dataset, events and scrolling. */
class FakeEl extends EventTarget {
  attrs = new Map<string, string>();
  dataset: Record<string, string> = {};
  classes = new Set<string>();
  classList = { add: (...c: string[]) => c.forEach((x) => this.classes.add(x)), remove: (...c: string[]) => c.forEach((x) => this.classes.delete(x)) };
  scrolled: unknown = null;
  constructor(public tagName: string, public parentElement: FakeEl | null = null) { super(); }
  setAttribute(k: string, v: string) { this.attrs.set(k, v); }
  scrollIntoView(o: unknown) { this.scrolled = o; }
  override dispatchEvent(e: Event): boolean { super.dispatchEvent(e); if (e.bubbles) this.parentElement?.dispatchEvent(e); return true; }
}

let spots: Record<string, FakeEl> = {};
let byId: Record<string, FakeEl> = {};
let reduce = false;
const g = globalThis as Record<string, unknown>;
// Descriptors, not values: an own `location: undefined` left behind would break later files that render (T-902).
const saved = (["document", "matchMedia", "location"] as const).map((k) => [k, Object.getOwnPropertyDescriptor(g, k)] as const);
const restore = () => { for (const [k, d] of saved) { if (d) Object.defineProperty(g, k, d); else delete g[k]; } };

beforeEach(() => {
  spots = {}; byId = {}; reduce = false;
  g.document = {
    querySelector: (sel: string) => spots[/data-spot="(.*)"/.exec(sel)?.[1] ?? ""] ?? null,
    getElementById: (id: string) => byId[id] ?? null,
  };
  g.matchMedia = () => ({ matches: reduce });
});
afterEach(restore);

test("opens every closed <details> around a data-spot, tells other folds, scrolls to center and rings it", async () => {
  const outer = new FakeEl("DETAILS");
  const fold = new FakeEl("DIV", outer);
  const inner = new FakeEl("DETAILS", fold);
  const el = new FakeEl("DIV", inner);
  spots["voice-server"] = el;
  let revealed = 0;
  fold.addEventListener(SPOT_REVEAL_EVENT, () => revealed++);
  expect(await spotlight("voice-server")).toBe(true);
  expect(inner.attrs.get("open")).toBe("");
  expect(outer.attrs.get("open")).toBe("");
  expect(revealed).toBe(1);
  expect(el.scrolled).toEqual({ block: "center", behavior: "smooth" });
  expect(el.classes.has("ring-2")).toBe(true);
  expect(el.classes.has("motion-safe:animate-pulse")).toBe(true); // pulse is CSS-gated on prefers-reduced-motion
});

test("falls back to the settings anchor setting-<id> and scrolls without animation under reduced motion", async () => {
  reduce = true;
  const el = new FakeEl("DIV");
  byId["setting-telegram"] = el;
  expect(await spotlight("telegram")).toBe(true);
  expect(el.scrolled).toEqual({ block: "center", behavior: "auto" });
  expect("flash" in el.dataset).toBe(true);
});

test("waits for a target that renders late", async () => {
  setTimeout(() => { spots.late = new FakeEl("BUTTON"); }, 250);
  const t0 = Date.now();
  expect(await spotlight("late")).toBe(true);
  expect(Date.now() - t0).toBeGreaterThanOrEqual(200);
});

test("a newer call wins; a missing target gives up with false", async () => {
  const first = spotlight("never");
  spots.now = new FakeEl("DIV");
  expect(await spotlight("now")).toBe(true);
  expect(await first).toBe(false);
});

test("the ring goes away after the show time, and an earlier ring is cleared by the next one", async () => {
  const a = new FakeEl("DIV"), b = new FakeEl("DIV");
  spots.a = a; spots.b = b;
  await spotlight("a");
  await spotlight("b");
  expect(a.classes.size).toBe(0);
  expect(b.classes.size).toBeGreaterThan(0);
  await Bun.sleep(SPOT_SHOW_MS + 50);
  expect(b.classes.size).toBe(0);
  expect("flash" in b.dataset).toBe(false);
}, SPOT_SHOW_MS + 2000);

test("focusFromUrl reads ?focus= from any page's hash", async () => {
  spots["voice-test"] = new FakeEl("BUTTON");
  expect(await focusFromUrl("#/settings/notifications?focus=voice-test")).toBe(true);
  spots.card = new FakeEl("DIV");
  expect(await focusFromUrl("#/workspace?focus=card")).toBe(true);
  expect(await focusFromUrl("#/workspace")).toBe(false);
});

test("moves keyboard focus to the target without scrolling, making a plain row focusable", async () => {
  const el = new FakeEl("DIV") as FakeEl & { tabIndex: number; focused?: unknown; focus(o: unknown): void; hasAttribute(k: string): boolean };
  el.tabIndex = -1;
  el.hasAttribute = (k) => el.attrs.has(k);
  el.focus = (o) => { el.focused = o; };
  spots.row = el;
  expect(await spotlight("row")).toBe(true);
  expect(el.focused).toEqual({ preventScroll: true });
});
