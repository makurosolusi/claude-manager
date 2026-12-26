import { afterEach, beforeEach, describe, expect, jest, test } from "bun:test";
import { bindHover, CLOSE_MS, hoverIntent, hoverTarget, NEXT_MS, OPEN_MS } from "../src/web/lib/hover.intent.ts";

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

const intent = () => {
  const seen: (string | null)[] = [];
  return { seen, i: hoverIntent<string>((t) => seen.push(t)) };
};

describe("when a card opens and closes", () => {
  test("opens after a rest, not for a pointer passing over", () => {
    const { i, seen } = intent();
    i.enter("a");
    jest.advanceTimersByTime(OPEN_MS - 1);
    i.leave();
    jest.advanceTimersByTime(OPEN_MS);
    expect(seen).toEqual([]);
    i.enter("a");
    jest.advanceTimersByTime(OPEN_MS);
    expect(seen).toEqual(["a"]);
  });

  test("moving from an open card to the next target is faster, and only one is shown", () => {
    const { i, seen } = intent();
    i.open("a");
    i.leave();
    i.enter("b");
    jest.advanceTimersByTime(NEXT_MS);
    expect(seen).toEqual(["a", "b"]);
    expect(i.shown).toBe("b");
  });

  test("moving into the card keeps it; leaving it closes after a moment", () => {
    const { i, seen } = intent();
    i.open("a");
    i.leave();
    jest.advanceTimersByTime(CLOSE_MS - 1);
    i.stay();
    jest.advanceTimersByTime(CLOSE_MS * 2);
    expect(seen).toEqual(["a"]);
    i.leave();
    jest.advanceTimersByTime(CLOSE_MS);
    expect(seen).toEqual(["a", null]);
  });

  test("a dismissed card stays closed until the pointer has left its target", () => {
    const { i, seen } = intent();
    i.enter("a");
    i.dismiss();
    i.enter("a");
    jest.advanceTimersByTime(OPEN_MS);
    expect(seen).toEqual([]);
    i.leave();
    i.enter("a");
    jest.advanceTimersByTime(OPEN_MS);
    expect(seen).toEqual(["a"]);
  });
});

/** A stand-in element: what `hoverTarget` reads of one. */
function element(attrs: Record<string, string> = {}, more: { layer?: object; streaming?: boolean } = {}) {
  const parent = { parentElement: null, querySelector: () => (more.streaming ? {} : null) };
  const el = {
    parentElement: parent, getAttribute: (k: string) => attrs[k] ?? null, matches: () => true, contains: (n: unknown) => n === el,
    closest: (sel: string): unknown => (sel === "[popover]" ? more.layer ?? null : el),
  };
  return el as unknown as HTMLElement;
}

function page() {
  const listeners = new Map<string, ((e: object) => void)[]>();
  const at = (where: string) => ({
    addEventListener: (type: string, run: (e: object) => void) => listeners.set(`${where}:${type}`, [...(listeners.get(`${where}:${type}`) ?? []), run]),
    removeEventListener: (type: string) => void listeners.delete(`${where}:${type}`),
  });
  const root = { ...at("root"), contains: () => true } as unknown as HTMLElement;
  const fire = (name: string, e: object) => listeners.get(name)?.forEach((run) => run(e));
  return { listeners, root, fire, doc: { ...at("doc"), getSelection: () => null } as unknown as Document, win: at("win") as unknown as Window };
}

describe("what gets a card", () => {
  const root = { contains: () => true } as unknown as HTMLElement;
  test("a plain target; none with its menu open, inside an open list, or in a reply being written", () => {
    const plain = element();
    expect(hoverTarget(plain, root)).toBe(plain);
    expect(hoverTarget(element({ "aria-expanded": "true" }), root)).toBeNull();
    expect(hoverTarget(element({}, { layer: {} }), root)).toBeNull();
    expect(hoverTarget(element({}, { streaming: true }), root)).toBeNull();
    expect(hoverTarget(null, root)).toBeNull();
  });
});

describe("the container's listeners", () => {
  const wire = () => {
    const p = page();
    const { i, seen } = intent() as unknown as { i: ReturnType<typeof hoverIntent<HTMLElement>>; seen: unknown[] };
    let card: object | null = null;
    let wanted = 0;
    const off = bindHover(p.root, i, { card: () => card as HTMLElement | null, wanted: () => wanted++, doc: p.doc, win: p.win });
    return { ...p, i, seen, off, drawn: () => { card = { contains: () => false }; }, asked: () => wanted };
  };

  test("the mouse opens a card; touch is ignored", () => {
    const w = wire();
    const target = element();
    w.fire("root:pointerover", { target, pointerType: "touch" });
    jest.advanceTimersByTime(OPEN_MS);
    expect(w.seen).toEqual([]);
    expect(w.asked()).toBe(0);
    w.fire("root:pointerover", { target, pointerType: "mouse" });
    jest.advanceTimersByTime(OPEN_MS);
    expect(w.seen).toEqual([target]);
  });

  test("Esc closes only the card and is marked used; with no card it is left alone", () => {
    const w = wire();
    const esc = () => {
      const e = { key: "Escape", defaultPrevented: false, preventDefault() { e.defaultPrevented = true; }, stopPropagation() {} };
      w.fire("doc:keydown", e);
      return e.defaultPrevented;
    };
    expect(esc()).toBe(false);
    w.i.open(element());
    w.drawn();
    expect(esc()).toBe(true);
    expect(w.i.shown).toBeNull();
  });

  test("scroll, press, an opened menu and the cleanup close it", () => {
    for (const [name, e] of [["win:scroll", {}], ["doc:pointerdown", {}], ["doc:toggle", { newState: "open" }]] as const) {
      const w = wire();
      w.i.open(element());
      w.fire(name, e);
      expect(w.i.shown).toBeNull();
    }
    const w = wire();
    w.i.open(element());
    w.off();
    expect(w.i.shown).toBeNull();
    expect(w.listeners.size).toBe(0);
  });

  test("keyboard focus opens a single target at once, not the sources chip", () => {
    const w = wire();
    w.fire("root:focusin", { target: element({ "data-card": "sources" }) });
    expect(w.seen).toEqual([]);
    const target = element();
    w.fire("root:focusin", { target });
    expect(w.seen).toEqual([target]);
  });
});
