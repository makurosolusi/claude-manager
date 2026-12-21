import { expect, test } from "bun:test";
import { DRIVE_SNAPSHOT_MAX } from "../src/host/drive.types.ts";
import { type DocLike, findRef, parseRef, refOf, roleOf, snapshot, stateOf } from "../src/web/lib/drive.target.ts";
import { el, FakeDoc, type FakeEl } from "./web.drive.fake.ts";

const asDoc = (d: FakeDoc) => d as unknown as DocLike;
const E = (e: FakeEl) => e as unknown as Element;

test("roles: tab, switch, select, fold, menu, link and button; text fields are textboxes, password has none", () => {
  expect(roleOf(E(el("BUTTON", { role: "tab" })))).toBe("tab");
  expect(roleOf(E(el("INPUT", { type: "checkbox" })))).toBe("switch");
  expect(roleOf(E(el("BUTTON", { role: "switch" })))).toBe("switch");
  expect(roleOf(E(el("SELECT")))).toBe("select");
  expect(roleOf(E(el("SUMMARY")))).toBe("fold");
  expect(roleOf(E(el("BUTTON", { "aria-haspopup": "menu" })))).toBe("menu");
  expect(roleOf(E(el("BUTTON", { "aria-expanded": "false" })))).toBe("fold");
  expect(roleOf(E(el("A", { href: "#/x" })))).toBe("link");
  expect(roleOf(E(el("BUTTON")))).toBe("button");
  expect(roleOf(E(el("INPUT", { type: "text" })))).toBe("textbox");
  expect(roleOf(E(el("INPUT")))).toBe("textbox");
  expect(roleOf(E(el("TEXTAREA")))).toBe("textbox");
  expect(roleOf(E(el("DIV", { contenteditable: "true" })))).toBe("textbox");
  expect(roleOf(E(el("DIV", { contenteditable: "false" })))).toBeNull();
  expect(roleOf(E(el("INPUT", { type: "password" })))).toBeNull();
  expect(roleOf(E(el("INPUT", { type: "hidden" })))).toBeNull();
  expect(roleOf(E(el("DIV")))).toBeNull();
});

test("refs: a spot id wins, else role:Label from aria-label or text; parseRef tells them apart", () => {
  expect(refOf(E(el("BUTTON", { "data-spot": "voice-test" }, "Test")))).toBe("voice-test");
  expect(refOf(E(el("BUTTON", { "aria-label": "Close panel" }, "x")))).toBe("button:Close panel");
  expect(refOf(E(el("A", { href: "#/a" }, "  Open\n  Settings ")))).toBe("link:Open Settings");
  expect(parseRef("tab:Voice")).toEqual({ role: "tab", label: "Voice" });
  expect(parseRef("speech:groq")).toBeNull(); // a spot id with a colon
});

test("findRef: spot id, setting-<id> anchor, then role:Label (first visible match)", () => {
  const hidden = el("BUTTON", {}, "Save"); hidden.rect = { top: 0, bottom: 0, left: 0, width: 0, height: 0 };
  const shown = el("BUTTON", {}, "Save");
  const row = el("DIV", { id: "setting-theme" });
  const spot = el("DIV", { "data-spot": "voice-test" });
  const doc = new FakeDoc(el("BODY").add(hidden, shown, row, spot));
  expect(findRef("voice-test", asDoc(doc)) as unknown).toBe(spot);
  expect(findRef("theme", asDoc(doc)) as unknown).toBe(row);
  expect(findRef("button:Save", asDoc(doc)) as unknown).toBe(shown);
  expect(findRef("button:Nope", asDoc(doc))).toBeNull();
});

test("states: on/off, selected, open/closed; never a select's value", () => {
  const cb = el("INPUT", { type: "checkbox" }); cb.checked = true;
  expect(stateOf(E(cb), "switch")).toBe("on");
  expect(stateOf(E(el("BUTTON", { role: "switch", "aria-checked": "false" })), "switch")).toBe("off");
  expect(stateOf(E(el("BUTTON", { role: "tab", "aria-selected": "true" })), "tab")).toBe("selected");
  const sel = el("SELECT", { "aria-label": "Theme" }); sel.value = "dark";
  expect(stateOf(E(sel), "select")).toBeUndefined();
});

test("snapshot: viewport first, textboxes by label (never value), no password inputs, owner locks, dialogs, title", () => {
  const below = el("BUTTON", {}, "Below"); below.rect = { top: 2000, bottom: 2020, left: 0, width: 50, height: 20 };
  const name = el("INPUT", { type: "text", "aria-label": "Name" }); name.value = "private words";
  const notes = el("TEXTAREA", { placeholder: "Notes" }, "draft body");
  const key = el("INPUT", { type: "text", name: "apiKey", placeholder: "Paste here" });
  const doc = new FakeDoc(el("BODY").add(
    below,
    el("BUTTON", {}, "Delete chat"),
    el("INPUT", { type: "password", "aria-label": "Password" }),
    name, notes, key,
    el("DIV", { id: "setting-telegram" }).add(el("BUTTON", { role: "switch", "aria-checked": "true", "aria-label": "Telegram on" })),
    el("DIALOG", { open: "", "aria-label": "Confirm" }),
  ));
  const s = snapshot(asDoc(doc), "/settings/notifications", 800);
  expect(s.route).toBe("/settings/notifications");
  expect(s.title).toBe("Dashboard");
  expect(s.dialogs).toEqual(["Confirm"]);
  expect(s.items.map((i) => i.ref)).toEqual(["button:Delete chat", "textbox:Name", "textbox:Notes", "textbox:Paste here", "switch:Telegram on", "button:Below"]);
  expect(s.items[0]!.locked).toBe("owner");
  expect(s.items[1]).toEqual({ ref: "textbox:Name", role: "textbox", label: "Name" });
  expect(s.items[3]!.locked).toBe("owner"); // named apiKey
  expect(s.items[4]).toEqual({ ref: "switch:Telegram on", role: "switch", label: "Telegram on", state: "on", locked: "owner" });
  expect(s.items[5]!.locked).toBeUndefined();
  const text = JSON.stringify(s);
  for (const hidden of ["Password", "private words", "draft body"]) expect(text).not.toContain(hidden);
});

test("snapshot: at most DRIVE_SNAPSHOT_MAX items, the rest counted in more; same ref listed once", () => {
  const kids = Array.from({ length: DRIVE_SNAPSHOT_MAX + 5 }, (_, i) => el("BUTTON", {}, `B${i}`));
  const doc = new FakeDoc(el("BODY").add(...kids, el("BUTTON", {}, "B0")));
  const s = snapshot(asDoc(doc), "/", 800);
  expect(s.items).toHaveLength(DRIVE_SNAPSHOT_MAX);
  expect(s.more).toBe(5);
});

test("snapshot: every control on an owner page is locked; labels are cut at 60", () => {
  const doc = new FakeDoc(el("BODY").add(el("BUTTON", {}, "x".repeat(80))));
  const [item] = snapshot(asDoc(doc), "/settings/protection", 800).items;
  expect(item!.locked).toBe("owner");
  expect(item!.label.length).toBe(60);
  expect(findRef(item!.ref, asDoc(doc))).not.toBeNull(); // the cut label still finds it
});
