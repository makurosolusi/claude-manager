import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { renderToStaticMarkup as html } from "react-dom/server";
import { onChoiceKey } from "../src/web/components/choice.menu.tsx";
import { FilterChips } from "../src/web/components/filter.chips.tsx";
import { SearchField, searchKey } from "../src/web/components/search.field.tsx";
import { enterPanel, panelKey } from "../src/web/components/ui/popover.tsx";
import { pressSwitch, Switch } from "../src/web/components/ui/switch.tsx";

const none = () => {};
const key = (k: string) => {
  const seen = { prevented: false, stopped: false };
  return { seen, e: { key: k, preventDefault: () => { seen.prevented = true; }, stopPropagation: () => { seen.stopped = true; } } };
};

/** A panel of `n` entries that records which one got the focus. */
function panel(n: number) {
  const focused: (number | "panel")[] = [];
  const items = Array.from({ length: n }, (_, i) => ({ focus: () => focused.push(i), matches: () => false }));
  const el = { querySelectorAll: () => items, querySelector: () => items[0] ?? null, contains: (x: unknown) => items.includes(x as never), focus: () => focused.push("panel") };
  return { el: el as unknown as HTMLElement, items: items as unknown as Element[], focused };
}

describe("Switch", () => {
  test("is a named button with role switch, so Space and Enter work natively", () => {
    const out = html(<Switch label="Privacy" checked onCheckedChange={none} />);
    expect(out).toMatch(/<button[^>]*type="button"[^>]*role="switch"[^>]*aria-checked="true"[^>]*aria-label="Privacy"/);
  });
  test("on is a solid track with a white thumb; off keeps a visible edge and a dark thumb", () => {
    const on = html(<Switch label="P" checked onCheckedChange={none} />);
    expect(on).toContain("border-switch-on bg-switch-on");
    expect(on).toContain("bg-switch-thumb");
    const off = html(<Switch label="P" checked={false} onCheckedChange={none} />);
    expect(off).toContain("border-input bg-muted");
    expect(off).toContain("bg-muted-foreground");
    const css = readFileSync(new URL("../src/web/index.css", import.meta.url), "utf8");
    const luminance = (name: string) => {
      const hex = new RegExp(`--${name}: #([0-9a-f]{6})`).exec(css)![1]!;
      const [r, g, b] = [0, 2, 4].map((i) => { const v = parseInt(hex.slice(i, i + 2), 16) / 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }) as [number, number, number];
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    expect((luminance("switch-thumb") + 0.05) / (luminance("switch-on") + 0.05)).toBeGreaterThanOrEqual(3);
  });
  test("disabled says why; busy keeps focus and ignores presses", () => {
    const off = html(<Switch label="P" checked={false} onCheckedChange={none} disabled reason="Read-only" />);
    expect(off).toContain('disabled=""');
    expect(off).toContain("Read-only");
    expect(off).toContain("aria-describedby");
    const busy = html(<Switch label="P" checked={false} onCheckedChange={none} busy />);
    expect(busy).toContain('aria-busy="true"');
    expect(busy).not.toContain('disabled=""');
    const got: boolean[] = [];
    const to = (v: boolean) => got.push(v);
    pressSwitch({ checked: false, busy: true, onCheckedChange: to });
    pressSwitch({ checked: false, disabled: true, onCheckedChange: to });
    pressSwitch({ checked: false, onCheckedChange: to });
    expect(got).toEqual([true]);
  });
});

describe("FilterChips", () => {
  const options = [{ value: "all", label: "All" }, { value: "a", label: "Open", count: 2 }, { value: "b", label: "Done", count: 0 }];
  test("marks the chosen chip and leaves out empty ones", () => {
    const out = html(<FilterChips label="State" options={options} value="a" allValue="all" onChange={none} />);
    expect(out).toMatch(/aria-pressed="true"[^>]*>Open<span[^>]*>2</);
    expect(out).not.toContain("Done");
  });
  test("renders nothing when there is nothing to filter", () => {
    expect(html(<FilterChips label="S" options={[{ value: "a", label: "A", count: 3 }]} value="a" onChange={none} />)).toBe("");
    expect(html(<FilterChips label="S" options={[options[0]!, { value: "a", label: "Open", count: 0 }]} value="all" onChange={none} />)).toBe("");
  });
});

describe("SearchField", () => {
  test("a labelled search input with a clear button only when filled", () => {
    const out = html(<SearchField label="Search settings" value="x" onChange={none} />);
    expect(out).toContain('type="search"');
    expect(out).toContain('aria-label="Search settings"');
    expect(out).toContain("<button");
    expect(html(<SearchField label="S" value="" onChange={none} />)).not.toContain("<button");
  });
  test("a field the page reaches with / shows the key until something is typed, and takes an id", () => {
    const empty = html(<SearchField id="memory-search" shortcut label="S" value="" onChange={none} />);
    expect(empty).toContain('id="memory-search"');
    expect(empty).toContain('aria-keyshortcuts="/"');
    expect(empty).toMatch(/<kbd[^>]*max-sm:hidden[^>]*>\/<\/kbd>/);
    expect(html(<SearchField shortcut debounce={250} label="S" value="abc" onChange={none} />)).not.toContain("<kbd");
    const plain = html(<SearchField label="S" value="" onChange={none} />);
    expect(plain).not.toContain("<kbd");
    expect(plain).not.toContain("aria-keyshortcuts");
  });
  test("Esc clears a filled field and stops there; an empty field leaves Esc alone", () => {
    const got: string[] = [];
    const a = key("Escape");
    searchKey(a.e, "abc", (v) => got.push(v));
    const b = key("Escape");
    searchKey(b.e, "", (v) => got.push(v));
    expect(got).toEqual([""]);
    expect([a.seen.prevented, a.seen.stopped, b.seen.prevented]).toEqual([true, true, false]);
  });
});

describe("popover keys", () => {
  test("focus moves into the panel on open, unless something inside already has it", () => {
    const p = panel(2);
    enterPanel(p.el, null);
    enterPanel(p.el, p.items[1]!);
    expect(p.focused).toEqual([0]);
    const empty = panel(0);
    enterPanel(empty.el, null);
    expect(empty.focused).toEqual(["panel"]);
  });
  test("a menu that starts with choices opens on the chosen one; none chosen, or actions first: the first enabled entry", () => {
    type Entry = { name: string; on?: boolean; off?: boolean; act?: boolean };
    const opened = (entries: Entry[]) => {
      const focused: string[] = [];
      const el = {
        querySelector: (s: string) => {
          const hit = entries.find((e) => !(e.off && s.includes(":not(:disabled)")) && (e.on || !s.endsWith('[aria-checked="true"]')));
          return hit ? { focus: () => focused.push(hit.name), matches: (m: string) => m === "[role=menuitemradio]" && !hit.act } : null;
        },
        contains: () => false, focus: () => focused.push("panel"),
      } as unknown as HTMLElement;
      enterPanel(el, null, false);
      return focused;
    };
    expect(opened([{ name: "Auto" }, { name: "Low" }, { name: "High", on: true }])).toEqual(["High"]);
    expect(opened([{ name: "Auto" }, { name: "Low" }])).toEqual(["Auto"]);
    expect(opened([{ name: "Auto", off: true }, { name: "Low" }, { name: "High", on: true, off: true }])).toEqual(["Low"]);
    // The mode menu: choices, then one action. A mode set elsewhere stands first and disabled.
    expect(opened([{ name: "Ask first" }, { name: "Plan only", on: true }, { name: "Still guarded", act: true }])).toEqual(["Plan only"]);
    expect(opened([{ name: "Elsewhere", on: true, off: true }, { name: "Ask first" }, { name: "Still guarded", act: true }])).toEqual(["Ask first"]);
    // A chat's own menu: actions, then the models.
    expect(opened([{ name: "Rename", act: true }, { name: "Opus" }, { name: "Haiku", on: true }])).toEqual(["Rename"]);
    expect(opened([{ name: "Rename", act: true, off: true }, { name: "Stop", act: true }, { name: "Haiku", on: true }])).toEqual(["Stop"]);
  });
  test("on a touch screen a text field is not focused, so no keyboard comes up", () => {
    const focused: string[] = [];
    const first = { matches: (s: string) => s.startsWith("textarea"), focus: () => focused.push("field") };
    const el = { querySelector: (s: string) => (s.startsWith("[role=menu]") ? null : first), contains: () => false, focus: () => focused.push("panel") } as unknown as HTMLElement;
    enterPanel(el, null, true);
    enterPanel(el, null, false);
    expect(focused).toEqual(["panel", "field"]);
  });
  test("a radio button keeps its arrow keys, so they choose as usual", () => {
    const p = panel(2);
    const radio = { matches: (s: string) => s === "input[type=radio]" } as unknown as Element;
    const a = key("ArrowDown");
    panelKey(a.e, p.el, radio);
    expect(a.seen.prevented).toBe(false);
    expect(p.focused).toEqual([]);
  });
  test("arrows, Home and End move between entries and stop the page from scrolling", () => {
    const p = panel(3);
    for (const [k, at] of [["ArrowDown", 0], ["ArrowUp", 0], ["Home", 2], ["End", 0]] as const) {
      const a = key(k);
      panelKey(a.e, p.el, p.items[at]!);
      expect(a.seen.prevented).toBe(true);
    }
    expect(p.focused).toEqual([1, 2, 0, 2]);
  });
  test("a field keeps its keys; only ArrowDown leaves a search box", () => {
    const p = panel(2);
    const field = (search: boolean) => ({ matches: (s: string) => (s === "input[type=search]" ? search : s !== "input[type=radio]") }) as unknown as Element;
    panelKey(key("ArrowDown").e, p.el, field(false));
    panelKey(key("Home").e, p.el, field(true));
    panelKey(key("ArrowDown").e, p.el, field(true));
    expect(p.focused).toEqual([0]);
  });
});

test("the sort menu closes on Tab and gives the focus back to its button", () => {
  const done: string[] = [];
  onChoiceKey({ key: "Tab", currentTarget: { hidePopover: () => done.push("closed") } } as never, () => ({ focus: () => done.push("button") }) as never);
  expect(done).toEqual(["closed", "button"]);
});
