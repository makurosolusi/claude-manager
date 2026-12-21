import { beforeEach, expect, test } from "bun:test";
import { DRIVE_UNDO_DEPTH } from "../src/host/drive.types.ts";
import { createDriver, type DriveDeps } from "../src/web/lib/drive.run.ts";
import type { DocLike } from "../src/web/lib/drive.target.ts";
import { ManagersSocket, type SocketLike } from "../src/web/lib/managers.socket.ts";
import type { ShowOffer } from "../src/web/lib/show.client.ts";
import { el, FakeDoc, type FakeEl } from "./web.drive.fake.ts";

let hash: string;
let y: number;
let on: boolean;
let offers: ShowOffer[];
let pointed: FakeEl[];
let escapes: number;
let body: FakeEl;
let sleeper: (ms: number) => Promise<void>;

const make = () => {
  const deps: DriveDeps = {
    doc: new FakeDoc(body) as unknown as DocLike,
    hash: () => hash,
    navigate: (h) => { hash = h; },
    back: () => { hash = "#/"; },
    scrollY: () => y,
    scrollTo: (v) => { y = v; },
    viewportH: () => 1000,
    pageH: () => 5000,
    point: async (e) => { pointed.push(e as unknown as FakeEl); },
    confirm: async () => true,
    escape: () => { escapes++; },
    prefOn: () => on,
    offer: (o) => offers.push(o),
    settle: async () => {},
    sleep: (ms) => sleeper(ms),
  };
  return createDriver(deps);
};

beforeEach(() => {
  hash = "#/overview"; y = 0; on = true; offers = []; pointed = []; escapes = 0;
  body = el("BODY");
  sleeper = async () => {};
});

test("go navigates, points at its target, returns a snapshot; undo goes back to the previous address", async () => {
  body.add(el("DIV", { "data-spot": "voice-test" }, "Test everything"));
  const d = make();
  const r = await d.run({ op: "go", path: "/settings/voice", target: "voice-test", label: "opened Settings > Voice" }, "Ari");
  expect(r).toMatchObject({ ok: true, done: "opened Settings > Voice", undoable: true }); // the label verbatim, no "opened opened"
  expect(hash).toBe("#/settings/voice");
  expect(r.snapshot?.route).toBe("/settings/voice");
  expect(pointed).toHaveLength(1);
  expect(await d.run({ op: "undo" })).toMatchObject({ ok: true, done: "undid: opened Settings > Voice" });
  expect(hash).toBe("#/overview");
});

test("without a label, done is the verb and what was touched", async () => {
  body.add(el("BUTTON", {}, "Test everything"));
  const d = make();
  expect(await d.run({ op: "go", path: "/settings/voice" })).toMatchObject({ ok: true, done: "opened /settings/voice" });
  expect(await d.run({ op: "click", target: "button:Test everything" })).toMatchObject({ ok: true, done: "clicked button:Test everything" });
  expect(await d.run({ op: "scroll", dir: "down" })).toMatchObject({ ok: true, done: "scrolled down" });
  expect(await d.run({ op: "undo" })).toMatchObject({ ok: true, done: "undid: scrolled down" });
});

test("bad args: an unknown op, an external path, a missing target, a bad scroll direction", async () => {
  const d = make();
  expect((await d.run({ op: "fly" as "look" })).error).toBe("bad-args");
  expect((await d.run({ op: "go", path: "https://evil.example" })).error).toBe("bad-args");
  expect((await d.run({ op: "click" })).error).toBe("bad-args");
  expect((await d.run({ op: "scroll", dir: "left" as "up" })).error).toBe("bad-args");
});

test("click on a switch toggles it and undo toggles it back", async () => {
  const sw = el("INPUT", { type: "checkbox", "aria-label": "Show words while I speak" });
  sw.checked = false;
  body.add(sw);
  const d = make();
  const r = await d.run({ op: "click", target: "switch:Show words while I speak" });
  expect(r).toMatchObject({ ok: true, undoable: true });
  expect(sw.checked).toBe(true);
  await d.run({ op: "undo" });
  expect(sw.checked).toBe(false);
});

test("a guarded click is refused: pointed at, never clicked, locked in the snapshot", async () => {
  const del = el("BUTTON", {}, "Delete chat");
  body.add(del);
  const r = await make().run({ op: "click", target: "button:Delete chat" });
  expect(r).toMatchObject({ ok: false, error: "refused" });
  expect(r.detail).toContain("needs the owner's click");
  expect(del.clicks).toBe(0);
  expect(pointed).toEqual([del]);
  expect(r.snapshot?.items[0]?.locked).toBe("owner");
});

test("a plain click is done but not undoable", async () => {
  const b = el("BUTTON", {}, "Test everything");
  body.add(b);
  const d = make();
  expect(await d.run({ op: "click", target: "button:Test everything" })).toMatchObject({ ok: true, undoable: false });
  expect(b.clicks).toBe(1);
  expect(d.undoDepth()).toBe(0);
});

test("set: a checkbox on/off (no-op when already there) and a select by value or option text, with undo", async () => {
  const cb = el("INPUT", { type: "checkbox", "aria-label": "Live" });
  cb.checked = true;
  const sel = el("SELECT", { "aria-label": "Theme" });
  sel.options = [Object.assign(el("OPTION", {}, "Light"), { value: "light" }), Object.assign(el("OPTION", {}, "Dark"), { value: "dark" })];
  sel.value = "light";
  let changes = 0;
  sel.addEventListener("change", () => changes++);
  body.add(cb, sel);
  const d = make();
  expect(await d.run({ op: "set", target: "switch:Live", value: true })).toMatchObject({ ok: true, undoable: false });
  expect(await d.run({ op: "set", target: "switch:Live", value: "off" })).toMatchObject({ ok: true, undoable: true });
  expect(cb.checked).toBe(false);
  expect(await d.run({ op: "set", target: "select:Theme", value: "Dark" })).toMatchObject({ ok: true, undoable: true });
  expect(sel.value).toBe("dark");
  expect(changes).toBe(1);
  expect((await d.run({ op: "set", target: "select:Theme", value: "blue" })).error).toBe("not-found");
  await d.run({ op: "undo" });
  expect(sel.value).toBe("light");
  await d.run({ op: "undo" });
  expect(cb.checked).toBe(true);
  expect((await d.run({ op: "set", target: "button:Go", value: true })).error).toBe("not-found");
});

test("set refuses a non-switch control", async () => {
  body.add(el("BUTTON", {}, "Plain"));
  expect((await make().run({ op: "set", target: "button:Plain", value: true })).error).toBe("unsupported");
});

test("open: a <details> fold (undo closes it), a menu (undo presses Escape), a tab (undo selects the previous tab)", async () => {
  const details = el("DETAILS");
  const summary = el("SUMMARY", {}, "Advanced");
  details.add(summary);
  const menu = el("BUTTON", { "aria-haspopup": "menu", "aria-expanded": "false" }, "More");
  const select = (t: FakeEl) => t.parentElement!.children.forEach((s) => s.setAttribute("aria-selected", String(s === t)));
  const t1 = el("BUTTON", { role: "tab", "aria-selected": "true" }, "Listen");
  const t2 = el("BUTTON", { role: "tab", "aria-selected": "false" }, "Speak");
  t1.onClick = select; t2.onClick = select;
  body.add(details, menu, el("DIV", { role: "tablist" }).add(t1, t2));
  const d = make();
  expect(await d.run({ op: "open", target: "fold:Advanced" })).toMatchObject({ ok: true, undoable: true });
  expect(details.getAttribute("open")).toBe("");
  expect(await d.run({ op: "open", target: "fold:Advanced" })).toMatchObject({ ok: true, undoable: false }); // already open
  expect(await d.run({ op: "open", target: "menu:More" })).toMatchObject({ ok: true, undoable: true });
  expect(await d.run({ op: "open", target: "tab:Speak" })).toMatchObject({ ok: true, undoable: true });
  expect(t2.getAttribute("aria-selected")).toBe("true");
  await d.run({ op: "undo" });
  expect(t1.getAttribute("aria-selected")).toBe("true");
  await d.run({ op: "undo" });
  expect(escapes).toBe(1);
  await d.run({ op: "undo" });
  expect(details.getAttribute("open")).toBeNull();
  body.add(el("BUTTON", {}, "Plain"));
  expect((await d.run({ op: "open", target: "button:Plain" })).error).toBe("unsupported");
});

test("scroll and back are undoable; undo with an empty stack is not-found; the stack keeps the last DRIVE_UNDO_DEPTH", async () => {
  const d = make();
  await d.run({ op: "scroll", dir: "down" });
  expect(y).toBe(800);
  await d.run({ op: "scroll", dir: "bottom" });
  expect(y).toBe(5000);
  await d.run({ op: "undo" });
  expect(y).toBe(800);
  await d.run({ op: "back" });
  expect(hash).toBe("#/");
  await d.run({ op: "undo" });
  expect(hash).toBe("#/overview");
  await d.run({ op: "undo" });
  expect((await d.run({ op: "undo" })).error).toBe("not-found");
  for (let i = 0; i < DRIVE_UNDO_DEPTH + 3; i++) await d.run({ op: "scroll", dir: "down" });
  expect(d.undoDepth()).toBe(DRIVE_UNDO_DEPTH);
});

test("driving off: go and point become a Show me offer, other ops return off", async () => {
  on = false;
  const d = make();
  const r = await d.run({ op: "go", path: "/settings/voice", target: "voice-test", label: "Voice" }, "Ari");
  expect(r).toMatchObject({ ok: false, error: "off" });
  expect(offers[0]).toMatchObject({ path: "/settings/voice", focus: "voice-test", label: "Voice", by: "Ari" });
  await d.run({ op: "point", target: "button:Save" }); // a role ref has no ?focus=, the offer is the page
  expect(offers[1]).toMatchObject({ path: "/overview", focus: undefined });
  expect((await d.run({ op: "click", target: "button:Save" })).error).toBe("off");
  expect((await d.run({ op: "look" })).error).toBe("off");
  expect(offers).toHaveLength(2);
});

test("one op at a time: a second is busy; Esc (cancel) stops a waiting op; a target that never shows is not-found", async () => {
  let release = () => {};
  sleeper = () => new Promise((r) => { release = r; });
  const d = make();
  const first = d.run({ op: "point", target: "button:Later" });
  expect((await d.run({ op: "look" })).error).toBe("busy");
  d.cancel();
  release();
  expect(await first).toMatchObject({ ok: false, error: "refused", detail: "cancelled: the owner pressed Esc" });
  sleeper = async () => {};
  expect((await d.run({ op: "point", target: "button:Never" })).error).toBe("not-found");
  expect((await d.run({ op: "look" })).ok).toBe(true);
});

test("sendDrive sends dactive and dresult frames once ready, and drops them while down", async () => {
  const sent: any[] = [];
  const fake: SocketLike = { readyState: 1, send: (s) => sent.push(JSON.parse(s)), close() {}, onopen: null, onmessage: null, onclose: null };
  const s = new ManagersSocket({ url: "ws://x", createSocket: () => fake, getToken: async () => "t", setTimer: () => 0, clearTimer: () => {}, random: () => 0 });
  await Bun.sleep(0);
  expect(s.sendDrive({ type: "dactive", visible: true })).toBe(false);
  fake.onopen?.({});
  fake.onmessage?.({ data: JSON.stringify({ type: "ready" }) });
  expect(s.sendDrive({ type: "dactive", visible: true })).toBe(true);
  expect(s.sendDrive({ type: "dresult", id: "d1", result: { ok: true, done: "looked" } })).toBe(true);
  expect(sent.slice(1)).toEqual([{ type: "dactive", visible: true }, { type: "dresult", id: "d1", result: { ok: true, done: "looked" } }]);
  s.close();
});
