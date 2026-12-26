import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { JobsFloatList } from "../src/web/components/jobs.float.list.tsx";
import { RemindersFloatList } from "../src/web/components/reminders.float.list.tsx";
import { keysHint, useListKeys } from "../src/web/lib/list.keys.ts";
import type { JobView } from "../src/web/lib/jobs.client.ts";
import type { Reminder } from "../src/reminders/reminder.types.ts";

// test-only fixtures
const NOW = Date.parse("2026-12-19T10:00:00Z");
const rem = (id: string): Reminder => ({ id, text: `text ${id}`, due: "2026-12-20T09:00:00Z", scope: "global", author: "owner", status: "open", createdAt: "", updatedAt: "" });
const noop = () => {};

/** A row stand-in: focus() is recorded; closest() answers for itself and for what it holds. */
function fakeRow(id: string, focused: string[]) {
  const row: Record<string, unknown> = { id, focus: () => focused.push(id), getAttribute: () => id };
  row.closest = (sel: string) => (sel.startsWith("[data-key-row") ? row : null);
  return row;
}
/** Runs a key through the hook's handler over fake rows, `from` being the row (or "field") holding focus. */
function press(opts: Parameters<typeof useListKeys>[0], key: string, from: string | null, extra: Record<string, boolean> = {}) {
  const focused: string[] = [];
  const rows = ["a", "b", "c"].map((id) => fakeRow(id, focused));
  const target = from === "field" ? { closest: (sel: string) => (sel.includes("textarea") ? {} : null) } : from ? rows.find((r) => r.id === from) : { closest: () => null };
  let prevented = false;
  useListKeys(opts).listProps.onKeyDown({
    key, target, currentTarget: { querySelectorAll: () => rows }, preventDefault: () => { prevented = true; },
    ctrlKey: false, metaKey: false, altKey: false, defaultPrevented: false, ...extra,
  } as never);
  return { focused, prevented };
}

describe("useListKeys", () => {
  test("J/K and the arrows move one row, stopping at the ends", () => {
    expect(press({}, "j", "a").focused).toEqual(["b"]);
    expect(press({}, "ArrowDown", "b").focused).toEqual(["c"]);
    expect(press({}, "j", "c").focused).toEqual(["c"]);
    expect(press({}, "k", "b").focused).toEqual(["a"]);
    expect(press({}, "ArrowUp", "a").focused).toEqual(["a"]);
  });
  test("from outside a row, J goes to the first row and K to the last", () => {
    expect(press({}, "j", null).focused).toEqual(["a"]);
    expect(press({}, "K", null).focused).toEqual(["c"]);
  });
  test("Enter and the letters act on the focused row's id", () => {
    const got: string[] = [];
    const opts = { enter: (id: string) => got.push(`open ${id}`), keys: { d: (id: string) => got.push(`done ${id}`) } };
    expect(press(opts, "Enter", "b").prevented).toBe(true);
    press(opts, "d", "c");
    press(opts, "D", "a");
    expect(got).toEqual(["open b", "done c", "done a"]);
  });
  test("a letter with no handler, or with no focused row, does nothing", () => {
    const got: string[] = [];
    const opts = { keys: { d: (id: string) => got.push(id) } };
    expect(press(opts, "x", "a").prevented).toBe(false);
    press(opts, "d", null);
    expect(got).toEqual([]);
  });
  test("ignored while typing in a field and with Ctrl, Meta or Alt held", () => {
    const got: string[] = [];
    const opts = { enter: (id: string) => got.push(id), keys: { d: (id: string) => got.push(id) } };
    expect(press(opts, "j", "field").focused).toEqual([]);
    press(opts, "d", "field");
    for (const mod of ["ctrlKey", "metaKey", "altKey"]) {
      expect(press(opts, "j", "a", { [mod]: true }).focused).toEqual([]);
      press(opts, "d", "a", { [mod]: true });
    }
    expect(got).toEqual([]);
  });
  test("Enter on a button inside the row keeps its own behaviour", () => {
    const got: string[] = [];
    const row = fakeRow("a", []);
    const button = { closest: (sel: string) => (sel.startsWith("[data-key-row") ? row : null) };
    useListKeys({ enter: (id) => got.push(id) }).listProps.onKeyDown({ key: "Enter", target: button, currentTarget: { querySelectorAll: () => [row] }, preventDefault: noop, ctrlKey: false, metaKey: false, altKey: false, defaultPrevented: false } as never);
    expect(got).toEqual([]);
  });
  test("keysHint leads with the move keys", () => expect(keysHint(["Enter", "open"], ["D", "done"])).toBe("J/K move · Enter open · D done"));
});

describe("lists wire the keys", () => {
  test("reminders: rows are key rows and the footer shows the keys", () => {
    const html = renderToStaticMarkup(<RemindersFloatList due={[]} upcoming={[rem("r1"), rem("r2")]} now={NOW} busy={false} onDone={noop} onSnooze={noop} onExample={noop} />);
    expect(html.match(/data-key-row="/g)).toHaveLength(2);
    expect(html).toContain("J/K move · D done · S snooze 1h");
    expect(html).toContain("text-eyebrow");
  });
  test("reminders: keys cover only the rendered rows (Show more cap)", () => {
    const many = Array.from({ length: 40 }, (_, i) => rem(`r${i}`));
    const html = renderToStaticMarkup(<RemindersFloatList due={[]} upcoming={many} now={NOW} busy={false} onDone={noop} onSnooze={noop} onExample={noop} />);
    const rendered = html.match(/data-reminder="/g)!.length;
    expect(rendered).toBeLessThan(40);
    expect(html.match(/data-key-row="/g)).toHaveLength(rendered);
  });
  test("jobs: rows are key rows and the footer shows Enter and R", () => {
    const j = { id: "j1", status: "active", type: "agent", agent: "planner", brief: "b" } as unknown as JobView;
    const html = renderToStaticMarkup(<JobsFloatList jobs={[j]} lastRun={() => undefined} now={NOW} busy={null} onAct={noop} />);
    expect(html).toContain('data-key-row="j1"');
    expect(html).toContain("J/K move · Enter open · R run now");
  });
  test("an empty reminders list shows no key hint", () => {
    const html = renderToStaticMarkup(<RemindersFloatList due={[]} upcoming={[]} now={NOW} busy={false} onDone={noop} onSnooze={noop} onExample={noop} />);
    expect(html).not.toContain("J/K");
  });
});
