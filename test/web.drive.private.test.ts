import { expect, test } from "bun:test";
import type { DriveArgs } from "../src/host/drive.types.ts";
import { describeFocus, pickFocus, reachesPrivate } from "../src/web/lib/companion.focus.ts";
import { PRIVATE_SELECTOR, refusal, typeRefusal } from "../src/web/lib/drive.guard.ts";
import { findCell } from "../src/web/lib/drive.highlight.ts";
import { createDriver, type DriveDeps } from "../src/web/lib/drive.run.ts";
import { type DocLike, findRef, keyRefusalFor, nameOf, refusalFor, snapshot, typeRefusalFor } from "../src/web/lib/drive.target.ts";
import { el, FakeDoc, type FakeEl } from "./web.drive.fake.ts";

// T-985: a `data-drive="private"` region (the chat between people) does not exist for a manager who looks at or drives the
// owner's open dashboard: no text, label, link, title or alt text leaves it, and nothing in it is pressed or typed into.

const E = (e: FakeEl) => e as unknown as Element;
/** Every word of the chat carries this, so one check finds any leak. */
const WORD = "Nabila";

function page() {
  const heading = el("H2", { id: "who" }, `Chat with ${WORD}`);
  const send = el("BUTTON", { "aria-label": `Send to ${WORD}` });
  const link = el("A", { href: "#/x" }, `${WORD}'s link`);
  const box = el("TEXTAREA", { placeholder: `Message ${WORD}`, id: "box" });
  const cell = el("TD", {}, WORD);
  const table = el("TABLE").add(el("TR").add(el("TH", {}, "Name"), el("TH", {}, "Said")), el("TR").add(cell, el("TD", {}, "hi")));
  const chat = el("SECTION", { "data-drive": "private", "data-spot": `chat-${WORD}` }).add(
    heading, el("P", {}, `${WORD}: see you at 5`), send, link, box, table,
    el("BUTTON", { title: `Download ${WORD}.png` }), el("IMG", { role: "button", "aria-label": `Picture from ${WORD}` }),
    el("DIV", { "data-spot": `msg-${WORD}` }, "hi"), el("DIV", { role: "dialog", "aria-label": `Delete ${WORD}?` }),
    el("BUTTON", { role: "switch", "aria-checked": "true" }, `Mute ${WORD}`),
  );
  const card = el("DIV", { "data-spot": "inbox-card" }, "Inbox ").add(chat);
  const outerDialog = el("DIV", { role: "dialog" }, "Panel ").add(el("DIV", { "data-drive": "private" }, `${WORD} again`));
  const fold = el("BUTTON", { "aria-expanded": "true" }, "Open ").add(el("SPAN", { "data-drive": "private" }, `from ${WORD}`));
  const labelled = el("BUTTON", { "aria-labelledby": "who" }, "Close");
  const save = el("BUTTON", {}, "Save");
  const root = el("BODY").add(card, outerDialog, fold, labelled, save);
  return { doc: new FakeDoc(root) as unknown as DocLike, chat, send, link, box, cell, table, card, save };
}

test("the snapshot has nothing of a private region, also not in the names of what is around it", () => {
  const { doc } = page();
  const s = snapshot(doc, "/overview", 800);
  expect(JSON.stringify(s)).not.toContain(WORD);
  expect(s.items.map((i) => i.ref)).toEqual(["inbox-card", "fold:Open", "button:Close", "button:Save"]);
  expect(s.items[0]!.label).toBe("Inbox");
  expect(s.dialogs).toEqual(["Panel"]);
});

test("no ref finds a private element: by spot, by id or by role and label", () => {
  const { doc } = page();
  for (const ref of [`chat-${WORD}`, `msg-${WORD}`, "box", "who", `button:Send to ${WORD}`, `link:${WORD}'s link`, `textbox:Message ${WORD}`]) expect([ref, findRef(ref, doc)]).toEqual([ref, null]);
  expect(findRef("button:Save", doc)).not.toBeNull();
});

test("the guard refuses a click, a key and typing there without naming anything", () => {
  const { doc, send, box, link } = page();
  const why = "a private part of the page";
  expect([refusalFor(E(send), "/overview", doc), refusalFor(E(link), "/overview", doc), typeRefusalFor(E(box), "/overview", doc), keyRefusalFor(E(box), "/overview", doc), keyRefusalFor(E(send), "/overview", doc)]).toEqual([why, why, why, why, why]);
  const chain = [{ tag: "BUTTON" }, { tag: "DIV", drive: "private" }];
  expect([refusal({ route: "/inbox", name: WORD, chain }), typeRefusal({ route: "/inbox", name: WORD, chain })]).toEqual([why, why]);
});

test("driving: no op reaches the region, and a key on its focused field is refused", async () => {
  const p = page();
  const pointed: unknown[] = [];
  const deps = {
    doc: Object.assign(p.doc, { activeElement: p.box as unknown as Element }), hash: () => "#/overview", navigate() {}, back() {}, scrollY: () => 0, scrollTo() {}, viewportH: () => 800, pageH: () => 800,
    point: async (e: unknown) => void pointed.push(e), confirm: async () => true, escape() {}, prefOn: () => true, offer() {}, settle: async () => {}, sleep: async () => {},
  } as unknown as DriveDeps;
  const run = (a: DriveArgs) => createDriver(deps).run(a);
  for (const a of [{ op: "point", target: `msg-${WORD}` }, { op: "click", target: `button:Send to ${WORD}` }, { op: "open", target: `chat-${WORD}` }, { op: "type", target: "box", value: "hi" }, { op: "key", target: "box", key: "Enter" }, { op: "set", target: `switch:Mute ${WORD}`, value: "off" }] as DriveArgs[]) {
    expect([a.op, (await run(a)).error]).toEqual([a.op, "not-found"]);
  }
  expect(pointed).toEqual([]);
  expect(p.send.clicks + p.link.clicks).toBe(0);
  const key = await run({ op: "key", key: "Enter" });
  expect(key.error).toBe("refused");
  expect(JSON.stringify(key)).not.toContain(WORD);
});

test("a cell of a private table cannot be found by its words", () => {
  const { card, table, cell } = page();
  expect(nameOf(E(cell))).toBe("");
  for (const at of [card, table]) expect(findCell(at as unknown as Parameters<typeof findCell>[0], { row: WORD, col: "Said" })).toBeNull();
});

test("\"Owner is pointing at\" says nothing of it: a click, a hover, or a selection there", () => {
  const { chat, send, box, card } = page();
  for (const e of [chat, send, box, ...chat.children]) expect(describeFocus(E(e))).toBeNull();
  expect(pickFocus([{ el: E(chat.children[1]!), text: `${WORD}: see you at 5`, from: "selection" }, { el: E(send), from: "click" }], "/inbox")).toBeNull();
  expect(describeFocus(E(card))).toEqual({ ref: "inbox-card", role: "spot", label: "Inbox" });
});

test("a selection that starts outside and runs into a private region counts as private", () => {
  const { chat, save } = page();
  const inside = [chat] as unknown[];
  const asked: unknown[] = [];
  const doc = { querySelectorAll: (s: string) => (s === PRIVATE_SELECTOR ? [chat] : []) } as unknown as Document;
  const selection = (hit: unknown[]) => ({ containsNode: (n: Node, partly?: boolean) => (asked.push(partly), hit.includes(n)) });
  expect(reachesPrivate(selection(inside), doc)).toBe(true);
  expect(reachesPrivate(selection([save]), doc)).toBe(false);
  expect(asked).toEqual([true, true]);
});
