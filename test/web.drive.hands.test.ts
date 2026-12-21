import { beforeEach, expect, test } from "bun:test";
import type { DriveStep } from "../src/host/drive.types.ts";
import { findCell, textSpan } from "../src/web/lib/drive.highlight.ts";
import { stepText } from "../src/web/lib/drive.plan.ts";
import { createDriver, type DriveDeps } from "../src/web/lib/drive.run.ts";
import type { DocLike } from "../src/web/lib/drive.target.ts";
import { el, FakeDoc, FakeEl } from "./web.drive.fake.ts";

// T-857: type, plan and precise point on fake elements.

let body: FakeEl;
let hash: string;
let pointed: { el: FakeEl; text?: string }[];
let asked: string[][];
let answer: boolean | (() => boolean);
let textFound: boolean;

const make = () => createDriver({
  doc: new FakeDoc(body) as unknown as DocLike,
  hash: () => hash, navigate: (h) => { hash = h; }, back: () => {}, scrollY: () => 0, scrollTo: () => {}, viewportH: () => 1000, pageH: () => 5000,
  point: async (e, text) => { pointed.push({ el: e as unknown as FakeEl, text }); return text ? textFound : undefined; },
  confirm: async (steps) => { asked.push(steps); return typeof answer === "function" ? answer() : answer; },
  escape: () => {}, prefOn: () => true, offer: () => {}, settle: async () => {}, sleep: async () => {},
} satisfies DriveDeps);

beforeEach(() => { body = el("BODY"); hash = "#/notes"; pointed = []; asked = []; answer = true; textFound = true; });

/** An input whose own `value` property is a React-like tracker; the real value lives behind the prototype's setter. */
class ReactInput extends FakeEl {
  stored = "";
  trackerWrites = 0;
  nativeWrites = 0;
  constructor(attrs: Record<string, string>) {
    super("INPUT", attrs);
    Object.defineProperty(this, "value", { configurable: true, get: () => this.stored, set: (v: string) => { this.trackerWrites++; this.stored = v; } });
  }
}
Object.defineProperty(ReactInput.prototype, "value", { get(this: ReactInput) { return this.stored; }, set(this: ReactInput, v: string) { this.nativeWrites++; this.stored = v; } });

test("type: the prototype's setter (React's tracker skipped), bubbling input and change, undo restores; the text is never echoed", async () => {
  const input = new ReactInput({ type: "text", "aria-label": "Search" });
  input.stored = "old";
  const events: string[] = [];
  for (const t of ["input", "change"]) input.addEventListener(t, (e) => events.push(`${e.type}:${e.bubbles}`));
  body.add(input);
  const d = make();
  const r = await d.run({ op: "type", target: "textbox:Search", value: "hello secret words" });
  expect(r).toMatchObject({ ok: true, undoable: true, done: "typed 18 characters into textbox:Search" });
  expect(input.stored).toBe("hello secret words");
  expect(input.nativeWrites).toBe(1);
  expect(input.trackerWrites).toBe(0);
  expect(events).toEqual(["input:true", "change:true"]);
  expect(JSON.stringify(r)).not.toContain("hello secret words");
  expect(await d.run({ op: "undo" })).toMatchObject({ ok: true });
  expect(input.stored).toBe("old");
});

test("type into a textarea and a contenteditable region", async () => {
  const area = el("TEXTAREA", { placeholder: "Note" });
  const box = el("DIV", { contenteditable: "true", "aria-label": "Body" }, "before");
  body.add(area, box);
  const d = make();
  expect(await d.run({ op: "type", target: "textbox:Note", value: "line 1\nline 2" })).toMatchObject({ ok: true });
  expect(area.value).toBe("line 1\nline 2");
  expect(await d.run({ op: "type", target: "textbox:Body", value: "after" })).toMatchObject({ ok: true });
  expect(box.textContent).toBe("after");
  await d.run({ op: "undo" });
  expect(box.textContent).toBe("before");
});

test("type is refused for password, key or token fields, owner-only parts and owner pages; unsupported on a button or a read-only field", async () => {
  const pw = el("INPUT", { type: "password", "data-spot": "pw" });
  const token = el("INPUT", { type: "text", "aria-label": "Bot token" });
  const named = el("INPUT", { type: "text", name: "secret", "aria-label": "Value" });
  const owner = el("DIV", { "data-drive": "owner" }).add(el("INPUT", { type: "text", "aria-label": "Mine" }));
  const ro = el("INPUT", { type: "text", "aria-label": "Fixed", readonly: "" });
  body.add(pw, token, named, owner, ro, el("BUTTON", {}, "Save"));
  const d = make();
  expect((await d.run({ op: "type", target: "pw", value: "x" })).error).toBe("unsupported"); // a password is no textbox at all
  for (const target of ["textbox:Bot token", "textbox:Value", "textbox:Mine"]) {
    const r = await d.run({ op: "type", target, value: "x" });
    expect(r).toMatchObject({ ok: false, error: "refused" });
  }
  expect(token.value).toBe("");
  expect((await d.run({ op: "type", target: "textbox:Fixed", value: "x" })).error).toBe("unsupported");
  expect((await d.run({ op: "type", target: "button:Save", value: "x" })).error).toBe("unsupported");
  body.add(el("INPUT", { type: "text", "aria-label": "Limit" }));
  hash = "#/settings/budget";
  expect((await d.run({ op: "type", target: "textbox:Limit", value: "9" })).error).toBe("refused");
});

test("plan: one confirmation listing the steps in plain words (no typed text), then the steps in order with one snapshot", async () => {
  const order: string[] = [];
  const save = el("BUTTON", {}, "Save");
  save.onClick = () => order.push("click");
  const input = el("INPUT", { type: "text", "aria-label": "Title" });
  input.addEventListener("input", () => order.push("type"));
  body.add(input, save);
  const steps: DriveStep[] = [{ op: "type", target: "textbox:Title", value: "My hidden draft" }, { op: "click", target: "button:Save" }];
  const r = await make().run({ op: "plan", steps });
  expect(asked).toEqual([['Type 15 characters into "Title"', 'Click "Save"']]);
  expect(order).toEqual(["type", "click"]);
  expect(r).toMatchObject({ ok: true, done: "ran 2 of 2 steps", undoable: true });
  expect(r.steps?.map((s) => s.ok)).toEqual([true, true]);
  expect(r.snapshot?.route).toBe("/notes");
  expect(JSON.stringify(r)).not.toContain("My hidden draft");
});

test("plan: only look/go/point/scroll/open runs without asking", async () => {
  body.add(el("BUTTON", { "data-spot": "costs" }, "Costs"));
  const r = await make().run({ op: "plan", steps: [{ op: "go", path: "/costs" }, { op: "point", target: "costs" }, { op: "scroll", dir: "down" }] });
  expect(asked).toEqual([]);
  expect(r).toMatchObject({ ok: true });
  expect(hash).toBe("#/costs");
});

test("plan: stops at the first refusal or error; later steps do not run", async () => {
  const del = el("BUTTON", {}, "Delete chat");
  const after = el("BUTTON", {}, "After");
  body.add(el("BUTTON", {}, "First"), del, after);
  const r = await make().run({ op: "plan", steps: [{ op: "click", target: "button:First" }, { op: "click", target: "button:Delete chat" }, { op: "click", target: "button:After" }] });
  expect(r).toMatchObject({ ok: false, error: "refused" });
  expect(r.detail).toContain("ran 1 of 3 steps; step 2 (click)");
  expect(r.steps?.map((s) => s.ok)).toEqual([true, false]);
  expect(del.clicks).toBe(0);
  expect(after.clicks).toBe(0);
  const missing = await make().run({ op: "plan", steps: [{ op: "click", target: "button:Nope" }, { op: "click", target: "button:After" }] });
  expect(missing.steps).toEqual([{ op: "click", ok: false, error: "not-found", detail: "no button:Nope on /notes" }]);
});

test("plan: Cancel (or Esc) runs nothing; a nested or too long plan is bad-args", async () => {
  const b = el("BUTTON", {}, "Go");
  body.add(b);
  answer = false;
  expect(await make().run({ op: "plan", steps: [{ op: "click", target: "button:Go" }] })).toMatchObject({ ok: false, error: "refused", steps: [] });
  expect(b.clicks).toBe(0);
  const d = make();
  answer = () => { d.cancel(); return true; }; // Esc while the card is up, then a late Run
  expect((await d.run({ op: "plan", steps: [{ op: "click", target: "button:Go" }] })).steps?.[0]).toMatchObject({ ok: false, error: "refused" });
  expect(b.clicks).toBe(0);
  expect((await d.run({ op: "plan", steps: [{ op: "plan" }] as DriveStep[] })).error).toBe("bad-args");
  expect((await d.run({ op: "plan", steps: Array(9).fill({ op: "look" }) })).error).toBe("bad-args");
});

test("point text passes the words to the pointer and says when they were not found; cell points at the table cell", async () => {
  const table = el("TABLE", { "data-spot": "costs" }).add(
    el("TR").add(el("TH", {}, "Manager"), el("TH", {}, "Today"), el("TH", {}, "Week")),
    el("TR").add(el("TD", {}, "Otter"), el("TD", {}, "$1"), el("TD", {}, "$7")),
    el("TR").add(el("TD", {}, "Heron"), el("TD", {}, "$2"), el("TD", {}, "$9")),
  );
  body.add(el("P", { "data-spot": "intro" }, "Your spend this month"), table);
  const d = make();
  expect(await d.run({ op: "point", target: "intro", text: "this month" })).toMatchObject({ ok: true, done: "pointed at intro" });
  expect(pointed[0]).toMatchObject({ text: "this month" });
  textFound = false;
  expect((await d.run({ op: "point", target: "intro", text: "nope" })).done).toBe('pointed at intro ("nope" not found in it)');
  await d.run({ op: "point", target: "costs", cell: { row: "heron", col: "Week" } });
  expect(pointed.at(-1)!.el.textContent).toBe("$9");
  expect((await d.run({ op: "point", target: "costs", cell: { row: "Heron", col: "Month" } })).error).toBe("not-found");
});

test("textSpan finds words across text nodes without case; findCell works from inside the table and with row headers", () => {
  expect(textSpan(["Your sp", "end this ", "Month"], "this month")).toEqual({ start: { part: 1, offset: 4 }, end: { part: 2, offset: 5 } });
  expect(textSpan(["abc"], "b")).toEqual({ start: { part: 0, offset: 1 }, end: { part: 0, offset: 2 } });
  expect(textSpan(["abc"], "x")).toBeNull();
  const cell = el("DIV", { role: "gridcell" }, "on");
  const grid = el("DIV", { role: "grid" }).add(
    el("DIV", { role: "row" }).add(el("DIV", { role: "columnheader" }, "Key"), el("DIV", { role: "columnheader" }, "State")),
    el("DIV", { role: "row" }).add(el("DIV", { role: "rowheader" }, "voice"), cell),
  );
  const inside = grid.children[0]!.children[0]!;
  expect(findCell(inside as never, { row: "Voice", col: "state" }) as unknown).toBe(cell);
  expect(findCell(el("DIV") as never, { row: "a", col: "b" })).toBeNull();
});

test("stepText says each op in plain words", () => {
  expect(stepText({ op: "go", path: "/settings/voice" })).toBe("Open the page /settings/voice");
  expect(stepText({ op: "set", target: "switch:Live", value: true })).toBe('Set "Live" to on');
  expect(stepText({ op: "point", target: "costs", cell: { row: "Otter", col: "Week" } })).toBe('Point at the Otter / Week cell of "costs"');
  expect(stepText({ op: "type", target: "textbox:Name", value: "abc" })).toBe('Type 3 characters into "Name"');
});
