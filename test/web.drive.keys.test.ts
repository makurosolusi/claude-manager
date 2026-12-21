import { beforeEach, expect, test } from "bun:test";
import { DRIVE_EFFECT_WAIT_MS } from "../src/host/drive.types.ts";
import { stepText } from "../src/web/lib/drive.plan.ts";
import { createDriver, type DriveDeps } from "../src/web/lib/drive.run.ts";
import type { DocLike } from "../src/web/lib/drive.target.ts";
import { effectOf, splitSubmit } from "../src/web/lib/drive.type.ts";
import { el, FakeDoc, FakeEl } from "./web.drive.fake.ts";

// #266: type can submit (Enter, then the form's requestSubmit) and a key op presses Enter, Tab or Escape; the result says what changed.

let body: FakeEl;
let hash: string;
let doc: FakeDoc & { activeElement?: FakeEl | null };
let onSleep: (n: number) => void;
let sleeps: number;

const make = () => {
  doc = new FakeDoc(body);
  return createDriver({
    doc: doc as unknown as DocLike,
    hash: () => hash, navigate: (h) => { hash = h; }, back: () => {}, scrollY: () => 0, scrollTo: () => {}, viewportH: () => 1000, pageH: () => 5000,
    point: async () => {}, confirm: async () => true, escape: () => {}, prefOn: () => true, offer: () => {}, settle: async () => {},
    sleep: async () => { onSleep(++sleeps); },
  } satisfies DriveDeps);
};

class Form extends FakeEl {
  submits = 0;
  constructor(attrs: Record<string, string> = {}) { super("FORM", attrs); }
  requestSubmit() { this.submits++; this.onSubmit?.(); }
  onSubmit: (() => void) | null = null;
}
class Focusable extends FakeEl {
  focused = 0;
  focus() { this.focused++; if (doc) doc.activeElement = this; }
}

/** Records every key event as `type:key:code:keyCode:bubbles`. */
const keyLog = (target: EventTarget) => {
  const log: string[] = [];
  for (const t of ["keydown", "keypress", "keyup"]) {
    target.addEventListener(t, (e) => {
      const k = e as Event & { key: string; code: string; keyCode: number };
      log.push(`${e.type}:${k.key}:${k.code}:${k.keyCode}:${e.bubbles}`);
    });
  }
  return log;
};

beforeEach(() => { body = el("BODY"); hash = "#/browser/s1"; sleeps = 0; onSleep = () => {}; });

test("type with submit sets the value, fires a bubbling Enter (keydown, keypress, keyup) and calls the form's requestSubmit", async () => {
  const input = new Focusable("INPUT", { type: "text", "aria-label": "Address" });
  const form = new Form().add(input);
  body.add(form);
  const log = keyLog(input); // the fake has no propagation; bubbles is checked on each event
  form.onSubmit = () => { form.setAttribute("data-drive-url", input.value); };
  form.setAttribute("data-drive-url", "https://www.google.com/");
  const d = make();
  const r = await d.run({ op: "type", target: "textbox:Address", value: "https://github.com", submit: true });
  expect(input.value).toBe("https://github.com");
  expect(log).toEqual(["keydown:Enter:Enter:13:true", "keypress:Enter:Enter:13:true", "keyup:Enter:Enter:13:true"]);
  expect(form.submits).toBe(1);
  expect(r).toMatchObject({ ok: true, effect: "navigated", done: "typed 18 characters into textbox:Address and pressed Enter", undoable: true });
  expect(r.detail).toBeUndefined();
});

test("a trailing new line means submit and is not part of the value; without either, no Enter", async () => {
  const input = new FakeEl("INPUT", { type: "text", "aria-label": "Address" });
  const form = new Form().add(input);
  body.add(form);
  const log = keyLog(input);
  const d = make();
  const r = await d.run({ op: "type", target: "textbox:Address", value: "https://github.com\n" });
  expect(input.value).toBe("https://github.com");
  expect(form.submits).toBe(1);
  expect(log).toHaveLength(3);
  expect(r.done).toContain("and pressed Enter");
  await d.run({ op: "type", target: "textbox:Address", value: "plain" });
  expect(form.submits).toBe(1);
  expect(log).toHaveLength(3);
  expect(splitSubmit("a\r\n")).toEqual({ text: "a", submit: true });
  expect(splitSubmit("a\nb")).toEqual({ text: "a\nb", submit: false });
  expect(splitSubmit("a", true)).toEqual({ text: "a", submit: true });
});

test("a keydown listener that calls preventDefault stops the submit (the page handles Enter itself)", async () => {
  const input = new FakeEl("INPUT", { type: "text", "aria-label": "Search" });
  const form = new Form().add(input);
  body.add(form);
  input.addEventListener("keydown", (e) => { e.preventDefault(); hash = "#/search?q=x"; });
  const d = make();
  const r = await d.run({ op: "type", target: "textbox:Search", value: "x", submit: true });
  expect(form.submits).toBe(0);
  expect(r).toMatchObject({ ok: true, effect: "navigated" });
});

test("no visible effect: still ok, effect none, and a detail that tells the manager to look", async () => {
  body.add(new FakeEl("INPUT", { type: "text", "aria-label": "Search" }));
  const d = make();
  const r = await d.run({ op: "type", target: "textbox:Search", value: "x", submit: true });
  expect(r).toMatchObject({ ok: true, effect: "none", detail: expect.stringContaining("run look to check") });
  expect(sleeps * 100).toBeGreaterThanOrEqual(DRIVE_EFFECT_WAIT_MS); // it watched the whole window
});

test("effect: a field change is changed; with a live URL on the page it keeps watching for the navigation", async () => {
  expect(effectOf({ hash: "#/a", urls: "", value: "x" }, { hash: "#/b", urls: "", value: "x" })).toBe("navigated");
  expect(effectOf({ hash: "#/a", urls: "u1", value: "x" }, { hash: "#/a", urls: "u2", value: "x" })).toBe("navigated");
  expect(effectOf({ hash: "#/a", urls: "", value: "x" }, { hash: "#/a", urls: "", value: "y" })).toBe("changed");
  expect(effectOf({ hash: "#/a", urls: "", value: "x" }, { hash: "#/a", urls: "", value: "x" })).toBe("none");

  // A search box that clears itself on Enter: changed, at once.
  const search = new FakeEl("INPUT", { type: "text", "aria-label": "Search" });
  const form = new Form().add(search);
  form.onSubmit = () => { search.value = ""; };
  body.add(form);
  let d = make();
  expect(await d.run({ op: "type", target: "textbox:Search", value: "voice", submit: true })).toMatchObject({ ok: true, effect: "changed" });
  expect(sleeps).toBe(2); // the gap before Enter, then one look

  // The Browser address bar: the field goes back to the old URL at once, the session's URL follows a moment later.
  body = el("BODY");
  const address = new FakeEl("INPUT", { type: "text", "aria-label": "Address" });
  const bar = new Form({ "data-drive-url": "https://www.google.com/" }).add(address);
  bar.onSubmit = () => { address.value = "https://www.google.com/"; };
  body.add(bar);
  sleeps = 0;
  onSleep = (n) => { if (n === 5) bar.setAttribute("data-drive-url", "https://github.com/"); };
  d = make();
  expect(await d.run({ op: "type", target: "textbox:Address", value: "https://github.com", submit: true })).toMatchObject({ ok: true, effect: "navigated" });
});

test("key: Enter on a target in a form submits; Escape and Tab go to the focused element; Tab moves focus on", async () => {
  const input = new Focusable("INPUT", { type: "text", "aria-label": "Search" });
  const next = new Focusable("BUTTON", {}, "Go");
  const form = new Form().add(input, next);
  body.add(form);
  const log = keyLog(input);
  const d = make();
  const r = await d.run({ op: "key", key: "Enter", target: "textbox:Search" });
  expect(r).toMatchObject({ ok: true, done: "pressed Enter in textbox:Search", undoable: false, effect: "none" });
  expect(input.focused).toBe(1);
  expect(form.submits).toBe(1);
  log.length = 0;
  doc.activeElement = input;
  expect(await d.run({ op: "key", key: "Escape" })).toMatchObject({ ok: true, done: "pressed Escape" });
  expect(log).toEqual(["keydown:Escape:Escape:27:true", "keyup:Escape:Escape:27:true"]);
  await d.run({ op: "key", key: "Tab" });
  expect(next.focused).toBe(1);
  expect(doc.activeElement).toBe(next);
});

test("key: Enter on a button clicks it; an unknown key is bad-args; nothing focused is not-found", async () => {
  const btn = new FakeEl("BUTTON", {}, "Open");
  body.add(btn);
  const d = make();
  expect(await d.run({ op: "key", key: "Enter", target: "button:Open" })).toMatchObject({ ok: true });
  expect(btn.clicks).toBe(1);
  expect(await d.run({ op: "key", key: "F5" as never })).toMatchObject({ ok: false, error: "bad-args" });
  expect(await d.run({ op: "key", key: "Enter" })).toMatchObject({ ok: false, error: "not-found" });
});

test("key is refused where click and type are: owner pages, owner-only parts, secret fields, risky buttons; nothing is pressed", async () => {
  const secret = new FakeEl("INPUT", { type: "text", "aria-label": "API token" });
  const owner = new FakeEl("DIV", { "data-drive": "owner" }).add(new FakeEl("INPUT", { type: "text", "aria-label": "Note" }));
  const del = new FakeEl("BUTTON", {}, "Delete project");
  const plain = new FakeEl("INPUT", { type: "text", "aria-label": "Search" });
  body.add(secret, owner, del, plain);
  const logs = [secret, owner.children[0]!, del, plain].map(keyLog);
  const d = make();
  for (const target of ["textbox:API token", "textbox:Note", "button:Delete project"]) {
    expect(await d.run({ op: "key", key: "Enter", target })).toMatchObject({ ok: false, error: "refused", detail: expect.stringContaining("the owner presses this himself") });
  }
  hash = "#/settings/protection";
  expect(await d.run({ op: "key", key: "Escape", target: "textbox:Search" })).toMatchObject({ ok: false, error: "refused" });
  doc.activeElement = plain;
  expect(await d.run({ op: "key", key: "Enter" })).toMatchObject({ ok: false, error: "refused" });
  expect(logs.flat()).toEqual([]);
  expect(del.clicks).toBe(0);
});

test("plan steps say key and submit in plain words, never the text", () => {
  expect(stepText({ op: "key", key: "Enter", target: "textbox:Address" })).toBe('Press Enter in "Address"');
  expect(stepText({ op: "key", key: "Escape" })).toBe("Press Escape");
  expect(stepText({ op: "type", target: "textbox:Address", value: "https://github.com\n" })).toBe('Type 18 characters into "Address" and press Enter');
  expect(stepText({ op: "type", target: "textbox:Address", value: "abc", submit: true })).toBe('Type 3 characters into "Address" and press Enter');
});
