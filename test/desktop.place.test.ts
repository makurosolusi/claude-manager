import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { HelperError } from "../src/desktop/desktop.client.ts";
import { OLD_HELPER, withNeeds } from "../src/desktop/desktop.controls.ts";
import { askKey, badInput, badSteps, BEHIND_ONLY, detailOf, judge } from "../src/desktop/desktop.gate.ts";
import { parseSteps } from "../src/desktop/desktop.steps.ts";
import type { Act, ActResult, AgentCall, Named, On, Place, Probe, RunView, Step, Target } from "../src/desktop/desktop.types.ts";
import { mayQuote } from "../src/server/desktop.place.ts";
import type { Front } from "../src/server/desktop.step.ts";
import { A, act, makeRig, node, probeOf, see, target, why } from "./desktop.rig.ts";
import { useTempHome } from "./test.home.ts";
import { DESKTOP_NAME } from "../src/desktop/desktop.name.ts";

// Other windows, the menu bar, the Dock, the desktop, notifications, Spotlight and the whole screen. The numbers are the cases of the brief (task #396).

useTempHome();
const saved = { error: console.error, warn: console.warn };
let logged: string[] = [];
beforeEach(() => {
  logged = [];
  console.error = console.warn = (...a: unknown[]) => void logged.push(a.join(" "));
});
afterEach(() => void Object.assign(console, saved));

const parse = (text: string, behind?: string, snap?: string) => parseSteps(text, { behind, snap, readSvg: () => "" });
function steps(text: string, behind?: string, snap?: string): Step[] {
  const got = parse(text, behind, snap);
  if (!got.ok) throw new Error(`line ${got.line}: ${got.error}`);
  return got.steps;
}
const errorOf = (text: string, behind?: string): string => {
  const got = parse(text, behind);
  if (got.ok) throw new Error(`accepted: ${text}`);
  return got.error;
};

const win = (pid: number, app: string, bundleId: string, title: string, windowId = pid * 10): Front => ({ pid, app, bundleId, title, windowId });
const MAIL = win(1, "Mail", "com.apple.mail", "Inbox"), NOTES = win(2, "Notes", "com.apple.Notes", "Plans"), EDIT = win(3, "TextEdit", "com.apple.TextEdit", "Letter");
/** One that agents may never use. */
const GUARD = win(6, "SecurityAgent", "com.apple.SecurityAgent", "Logins");
const SPOTLIGHT = { pid: 9, app: "Spotlight", bundleId: "com.apple.Spotlight" };
const DOCK = { pid: 50, app: "Dock", bundleId: "com.apple.dock" };
const CENTRE = { pid: 51, app: "Control Centre", bundleId: "com.apple.controlcenter" };
const ZONES: Record<string, { pid: number; app: string; bundleId: string }> = { dock: DOCK, menubar: { pid: 52, app: "SystemUIServer", bundleId: "com.apple.systemuiserver" }, desktop: { pid: 53, app: "Finder", bundleId: "com.apple.finder" }, notifications: { pid: 54, app: "Notification Center", bundleId: "com.apple.notificationcenterui" } };
const icon = (name: string, over: Partial<Target> = {}): Partial<Probe> => ({ target: target(name, { role: "AXDockItem", subrole: "AXApplicationDockItem", ...over }) });

/** A Mac with windows, whose helper answers for the one in front, a pinned one, or a place of macOS itself. */
function mac(windows: Front[], over: Record<string, Partial<Probe>> = {}) {
  const r = makeRig();
  const m = {
    r, windows, front: windows[0]!, owner: undefined as Front["owner"],
    /** What is special about a thing, by its name, the keys or the verb; and what happens when it is acted on. */
    over, does: {} as Record<string, () => Record<string, unknown> | void>,
    /** Where each action went, as program and name. */
    acted: [] as string[],
  };
  const names: string[] = [];
  const at = ({ behind }: Record<string, unknown>): Front => {
    const it = behind === undefined ? m.front : m.windows.find((w) => (typeof behind === "string" ? w.app === behind : w.windowId === (behind as Front).windowId));
    if (!it) throw new HelperError("changed", "The window has closed.");
    return it;
  };
  const what = (a: Act) => ("at" in a && a.at && "ref" in a.at && a.at.ref >= 100 ? names[a.at.ref - 100]! : a.verb === "key" ? a.keys : a.verb);
  r.rig.on = {
    hello: () => ({ version: "1", grants: { ax: true, screen: true }, speaks: 2 }),
    front: async (f) => ({ front: { ...at(f), ...(m.owner ? { owner: m.owner } : {}) } }),
    find: async ({ named, on, ...f }) => {
      const { name } = named as Named;
      if (!names.includes(name)) names.push(name);
      return { snap: { id: `find-${r.rig.count("find")}`, nodes: [{ ref: 100 + names.indexOf(name), role: "AXButton", name, frame: { x: 0, y: 0, w: 40, h: 20 }, secure: false }] }, bundleId: on ? "" : at(f).bundleId };
    },
    probe: async (f) => {
      const { on } = f as { on?: On }, a = f.act as Act, name = what(a);
      const { pid, app, bundleId } = on ? ZONES[on.at]! : at(f);
      const focused = a.verb === "key" || a.verb === "type" ? { target: target("", { role: "AXTextField" }) } : a.verb === "window" ? { target: target("", { role: "AXWindow" }) } : {};
      return { probe: probeOf(name, { pid, app, bundleId, title: on ? "" : at(f).title, ...(m.owner && !on ? { owner: m.owner } : {}), ...focused, ...m.over[name] }) };
    },
    see: async (f) => {
      const { app, bundleId, windowId, title } = f.on ? { ...ZONES[(f.on as On).at]!, windowId: 0, title: "" } : at(f);
      return { snap: { id: `snap-${r.rig.count("see")}`, app, bundleId, windowId, title, display: {}, nodes: [node(1), node(2)], view: { frame: { x: 0, y: 0, w: 1200, h: 800 }, px: [600, 400] }, image: "cGlj" } };
    },
    act: async (f) => {
      const { on } = f as { on?: On }, name = what(f.act as Act);
      m.acted.push(`${on ? on.at : (m.owner ?? at(f)).app}: ${name}`);
      return m.does[name]?.() ?? {};
    },
    place: async ({ place, raise, behind }) => {
      const p = place as Place;
      if (p.at !== "window") return { on: { at: p.at, pid: ZONES[p.at]!.pid, windowId: 0 }, front: m.front };
      const it = m.windows.find((w) => (w.title === p.title || w.app === p.title) && (!behind || w.pid === (behind as Front).pid));
      if (!it) throw new HelperError("not-found", "none");
      if (raise) m.front = it;
      return { on: { at: "window", pid: it.pid, windowId: it.windowId }, front: it };
    },
  };
  return m;
}
type Mac = ReturnType<typeof mac>;

/** Follows a call to its end while time passes. */
async function follow({ r }: Mac, call: AgentCall): Promise<ActResult> {
  const ask = async (c: AgentCall) => {
    const going = r.broker.agent(c);
    await r.rig.advance(12_000);
    return going;
  };
  let got = await ask(call);
  while (got.ok && got.run?.more) got = await ask({ agent: A, do: "more", run: got.run.id, after: 0 });
  return got;
}
async function work(m: Mac, text: string, o: { behind?: string; snap?: string } = {}): Promise<RunView> {
  const list = withNeeds(steps(text, o.behind, o.snap));
  expect(badSteps(list, o.snap, o.behind)).toBeNull();
  const got = await follow(m, { agent: A, do: "run", steps: list, ...o });
  if (!got.ok || !got.run) throw new Error(`no list: ${JSON.stringify(got)}`);
  return got.run;
}
const reason = (v: RunView) => (v.stop ? why(v.stop.why) : "ok");
const said = (v: RunView) => (v.stop && "message" in v.stop.why ? v.stop.why.message : "");
const placed = ({ r }: Mac) => r.rig.calls.filter((c) => c.m === "place").map((c) => c.fields);
/** All that is written down or shown on the page. */
const kept = ({ r }: Mac) => JSON.stringify([r.rig.audits, r.broker.view(), r.rig.note, logged]);

describe("a window by its title", () => {
  test("1: it comes to the front, and the list works there from then on, judged there", async () => {
    const m = mac([MAIL, win(4, "Terminal", "com.apple.Terminal", "Settings"), NOTES]);
    expect(await work(m, `click "Open"\nclick "Reload" in "Plans"\nclick "Close"`)).toMatchObject({ done: [{}, {}, {}], left: [] });
    expect(placed(m)).toEqual([{ place: { at: "window", title: "Plans" }, raise: true }]);
    expect(m.acted).toEqual(["Mail: Open", "Notes: Reload", "Notes: Close"]);
    expect(m.r.rig.last("find")).toMatchObject({ pid: 2 });
    // The rules are those of the program it went to, not of the one it began in.
    const asks = await work(m, `click "Reload" in "Settings"`);
    expect(asks.stop?.why).toMatchObject({ held: { app: "Terminal", risk: "protected-app" } });
    expect(m.acted).toHaveLength(3);
    expect(kept(m)).not.toMatch(/Plans|Settings/);
  });

  test("1: another program that comes over the named window gets nothing", async () => {
    const m = mac([MAIL, NOTES]);
    m.does.Reload = () => void (m.front = MAIL);
    const probe = m.r.rig.on.probe!;
    m.r.rig.on.probe = async (f) => (m.acted.length && f.behind === undefined ? Promise.reject(new HelperError("changed", "Another program.")) : probe(f));
    expect(reason(await work(m, `click "Reload" in "Plans"\nclick "Close"`))).toBe("other-app");
    expect(m.acted).toEqual(["Notes: Reload"]);
  });

  test("2: behind only the pin changes, and goes back when that window closes", async () => {
    const main = win(3, "TextEdit", "com.apple.TextEdit", "Letter", 31), sheet = win(3, "TextEdit", "com.apple.TextEdit", "Settings", 32);
    const m = mac([MAIL, main, sheet]);
    m.does.Close = () => void (m.windows = m.windows.filter((w) => w !== sheet));
    expect(reason(await work(m, `click "Save" in "Settings"\nclick "Close"\nclick "Open"`, { behind: "TextEdit" }))).toBe("ok");
    expect(placed(m)).toEqual([{ place: { at: "window", title: "Settings" }, raise: false, behind: { pid: 3 } }]);
    const pins = m.r.rig.calls.filter((c) => c.m === "act").map((c) => (c.fields.behind as Front).windowId);
    expect(pins).toEqual([32, 32, 31]);
    expect(m.front).toBe(MAIL);
  });

  const fits = [{ kind: "window", name: "Letter", app: "TextEdit", nth: 1, at: "left top", size: "700x500" }, { kind: "window", name: "Letter", app: "Pages", nth: 2, at: "right", size: "900x600" }];
  test("3: several windows are told with number, program, place and size; #2 takes the second", async () => {
    const m = mac([MAIL, EDIT]);
    const place = m.r.rig.on.place!;
    m.r.rig.on.place = (f) => ((f.place as { nth?: number }).nth === 2 ? place(f) : Promise.reject(new HelperError("ambiguous", "two", undefined, { near: fits })));
    const got = await work(m, `click "Save" in "Letter"`);
    expect(got.stop?.near).toEqual(fits);
    expect(said(got)).toContain('1. "Letter", TextEdit, left top, 700x500; 2. "Letter", Pages, right, 900x600');
    expect([reason(got), m.acted]).toEqual(["ambiguous", []]);
    expect(reason(await work(m, `click "Save" in "Letter" #2`))).toBe("ok");
    expect(m.acted).toEqual(["TextEdit: Save"]);
    expect(kept(m)).not.toContain("Letter");
  });

  test("a window agents may not use is not there: neither named nor worked in", async () => {
    const m = mac([MAIL, GUARD]);
    const got = await work(m, `click "Copy" in "Logins"`);
    expect([reason(got), said(got).includes(GUARD.app), m.acted]).toEqual(["not-found", false, []]);
    m.r.rig.on.place = () => Promise.reject(new HelperError("ambiguous", "two", undefined, { near: [{ kind: "window", name: "Logins", app: GUARD.app, bundleId: GUARD.bundleId }, fits[0]!] }));
    const several = await work(m, `click "Copy" in "Logins"`);
    expect(said(several)).not.toContain(GUARD.app);
    expect(several.stop?.near).toEqual([fits[0]!]);
    expect(kept(m)).not.toContain("Logins");
  });

  test("4: a minimised one stops the list and tells the way back; waiting would not help", async () => {
    const m = mac([MAIL, NOTES]);
    m.r.rig.on.place = ({ back }) => (back ? { on: { at: "window", pid: 2, windowId: 20 }, front: (m.front = NOTES) } : Promise.reject(new HelperError("away", "minimised")));
    const got = await work(m, `click "Save" in "Plans"`);
    expect(got.stop?.why).toMatchObject({ refused: "away", elsewhere: true, message: expect.stringContaining('window "Plans" front') });
    expect(m.acted).toEqual([]);
    expect(reason(await work(m, `window "Plans" front\nclick "Save"`))).toBe("ok");
    expect(m.acted).toEqual(["Notes: Save"]);
  });
});

describe("window", () => {
  const budget: Place = { at: "window", title: "Budget", starts: true };
  test.each<[string, object]>([
    ["move 0,40", { op: "move", x: 0, y: 40 }], ["move -1200,40", { op: "move", x: -1200, y: 40 }], ["size 900x700", { op: "size", w: 900, h: 700 }], ["fill", { op: "fill" }],
    ["left", { op: "left" }], ["right", { op: "right" }], ["min", { op: "min" }], ["full", { op: "full" }], ["close", { op: "close" }],
  ])("5: %s is one act with that op, also in the window at work", async (line, op) => {
    expect(steps(`window "Budget…" ${line}`)).toMatchObject([{ do: "act", act: { verb: "window", ...op }, place: budget }]);
    const m = mac([MAIL, NOTES]);
    expect(reason(await work(m, `window "Plans" ${line}\nwindow ${line}`))).toBe("ok");
    const acts = m.r.rig.calls.filter((c) => c.m === "act").map((c) => c.fields.act);
    expect(acts).toEqual([{ verb: "window", ...op, snap: expect.any(String) }, { verb: "window", ...op, snap: expect.any(String) }]);
    expect(placed(m)).toHaveLength(1);
    expect(m.r.broker.view().action).toMatchObject({ verb: "window", name: "", app: "Notes" });
    expect(kept(m)).not.toContain("Plans");
  });

  test.each([
    ["window size 5x5", "100 to 10000"], ["window size 900", "size 900x700"], ["window move a,b", "move 0,40"], ["window move 0,99999", "20000"], ["window spin", "window takes front, move 0,40"],
    ["window", "window takes front"], [`window "Letter"`, "window takes front"], ["window Letter left", "in quotes"], [`click "Save" in Settings`, "in quotes"], [`click "Save" in`, "in quotes"],
    [`app "Mail" in dock`, "take no in"], [`menu "File > Save" in "Letter"`, "take no in"], ["wait 500ms in dock", "take no in"], ["window left in dock", "take no in"], [`click "Save" in ""`, "name"],
  ])("5: %s is refused with the right form", (line, form) => expect(errorOf(line)).toContain(form));

  test("5: the server refuses what the command would not send", () => {
    const bad = [{ op: "spin" }, { op: "toString" }, {}, { op: "move" }, { op: "move", x: 1 }, { op: "move", x: 1.5, y: 0 }, { op: "size", w: 5, h: 5 }, { op: "size", w: 900, h: 1e6 }, { op: "left", x: 1, y: 1 }, { op: "move", x: 1, y: 1, w: 200, h: 200 }];
    for (const act of bad) expect([act, badInput({ verb: "window", snap: "s", ...act })]).toEqual([act, expect.stringContaining(" ")]);
    const step = (place: unknown) => [{ line: 1, text: "", do: "act", act: { verb: "click", at: { name: "Save" } }, place }];
    for (const place of [null, "dock", { at: "toString" }, { at: "window" }, { at: "window", title: " " }, { at: "window", title: "a".repeat(5_000) }, { at: "window", title: "a", nth: 0 }]) expect([place, badSteps(step(place))]).toEqual([place, expect.objectContaining({ line: 1 })]);
    expect(badSteps(step({ at: "dock" }))).toBeNull();
  });

  test("6: the question a closing window asks goes to the agent and is written nowhere", async () => {
    const m = mac([EDIT]);
    m.does.window = () => ({ asks: { text: "Keep the changes to “Divorce”?", buttons: ["Delete", "Save"] } });
    const got = await work(m, "window close");
    expect(got.done[0]?.note).toBe('sent; it asks "Keep the changes to “Divorce”?", with the buttons "Delete", "Save"');
    expect(m.r.rig.audits.map((a) => a.verb)).toEqual(["window", "see"]);
    expect(kept(m)).not.toMatch(/Divorce|Delete|Letter/);
    // As a single command it says nothing of it, and an answer of another shape is no note.
    m.does.window = () => ({ asks: { text: 5 } });
    expect((await work(m, "window close")).done[0]).not.toHaveProperty("note", expect.stringContaining("asks"));
  });

  test("closing asks in a protected program and in our own window, arranging goes; where agents may not be, neither does", () => {
    const close: Act = { verb: "window", snap: "s", op: "close" };
    const terminal = probeOf("", { app: "Terminal", bundleId: "com.apple.Terminal" });
    const never = probeOf("", { app: GUARD.app, bundleId: GUARD.bundleId });
    const ruled = (act: Act, probe: Probe, yes = new Set<string>()) => judge(act, probe, yes, A);
    expect(ruled(close, terminal)).toEqual({ ask: "protected-app", name: "Terminal", closes: "window" });
    expect(ruled(close, terminal, new Set([askKey(A, close, terminal)]))).toEqual({ go: true });
    expect(ruled(close, { ...terminal, spot: "another window" }, new Set([askKey(A, close, terminal)]))).toHaveProperty("ask");
    expect(ruled(close, probeOf("", { app: "Safari", bundleId: "com.apple.Safari", title: "claude-manager" }))).toEqual({ ask: "protected-app", name: "Safari", ours: true });
    expect(ruled(close, probeOf("", { app: EDIT.app, bundleId: EDIT.bundleId }))).toEqual({ go: true });
    const others: Act[] = [{ verb: "window", snap: "s", op: "move", x: 0, y: 40 }, { verb: "window", snap: "s", op: "size", w: 900, h: 700 }, ...(["fill", "left", "right", "min", "full"] as const).map((op): Act => ({ verb: "window", snap: "s", op }))];
    for (const act of others) expect([act, ruled(act, terminal)]).toEqual([act, { go: true }]);
    for (const act of [close, ...others]) expect(ruled(act, never)).toEqual({ refuse: "never" });
  });

  test("closing a terminal waits for his yes, asked in words that say so, and goes once", async () => {
    const m = mac([win(4, "Terminal", "com.apple.Terminal", "Settings")]);
    const got = await work(m, "window close");
    expect(got.stop?.why).toMatchObject({ held: { verb: "window", app: "Terminal", name: "Terminal", risk: "protected-app" } });
    expect(m.acted).toEqual([]);
    const card = m.r.rig.last("card");
    expect(card).toMatchObject({ title: "Close a window of Terminal?" });
    expect(card).not.toHaveProperty("detail");
    expect(m.r.rig.note).toMatchObject({ verb: "window", app: "Terminal" });
    expect(kept(m)).not.toContain("Settings");
    await m.r.broker.answer((got.stop!.why as { held: { id: string } }).held.id, true);
    expect(reason(await work(m, "window close"))).toBe("ok");
    expect(m.acted).toEqual(["Terminal: window"]);
    expect(reason(await work(m, "window close"))).toBe("held");
  });
});

const opens = (app: string, bundleId: string) => ({ kind: "program" as const, app, bundleId });
describe("the Dock and the menu bar", () => {
  test("7: a program from the Dock is waited for, and the list goes on in it", async () => {
    const m = mac([MAIL, EDIT], { TextEdit: { ...icon("TextEdit"), opens: opens("TextEdit", "com.apple.TextEdit") } });
    m.does.TextEdit = () => void m.r.deps.after(2_000, () => (m.front = EDIT));
    expect(await work(m, `click "Open"\nclick "TextEdit" in dock\nclick "Save"`)).toMatchObject({ done: [{}, {}, {}], left: [] });
    expect(m.acted).toEqual(["Mail: Open", "dock: TextEdit", "TextEdit: Save"]);
    expect(m.r.rig.last("find")).toMatchObject({ pid: 3 });
    expect(m.r.rig.audits.find((a) => a.place === "dock")).toMatchObject({ verb: "click", decision: "allow", app: "Dock" });
  });

  test("7: one that does not come leaves the step sent, and the list where it was", async () => {
    const m = mac([MAIL, EDIT], { TextEdit: { ...icon("TextEdit"), opens: opens("TextEdit", "com.apple.TextEdit") } });
    const got = await work(m, `click "Open"\nclick "TextEdit" in dock\nclick "Save"`);
    expect(got.done.map((d) => d.note)).toEqual([undefined, "sent; TextEdit did not come to the front within 5 s", undefined]);
    expect(m.acted.at(-1)).toBe("Mail: Save");
    expect(m.r.rig.last("find")).toMatchObject({ pid: 1 });
  });

  test("7: a program agents may not use is not opened; the Trash, a script and quitting are asked; a file and a right click go", async () => {
    const m = mac([MAIL], {
      Keys: { ...icon("Keys"), opens: opens(GUARD.app, GUARD.bundleId) }, Trash: icon("Trash", { subrole: "AXTrashDockItem", trash: true }), "a.pdf": { ...icon("a.pdf"), opens: { kind: "file" } }, "a.sh": { ...icon("a.sh"), opens: { kind: "file", app: "a.sh", runs: true } },
      TextEdit: { ...icon("TextEdit"), opens: opens("TextEdit", "com.apple.TextEdit") }, Quit: { target: target("Quit", { role: "AXMenuItem" }) },
    });
    const came: Record<string, string> = {};
    for (const line of [`click "Keys" in dock`, `click "Trash" in dock`, `click "a.pdf" in dock`, `click "a.sh" in dock`, `click "Quit" in dock`, `right "TextEdit" in dock`]) {
      came[line] = reason(await work(m, line));
      const { ask } = m.r.broker.view();
      if (ask) m.r.broker.answer(ask.id, false);
    }
    expect(Object.values(came)).toEqual(["never", "held", "ok", "held", "held", "ok"]);
    expect(m.acted).toEqual(["dock: a.pdf", "dock: TextEdit"]);
  });

  test("8: inside Control Centre the id decides, whatever the name", async () => {
    const inside = (name: string, role: string, id?: string): Partial<Probe> => ({ ...CENTRE, target: target(name, { role, ...(id ? { id } : {}) }) });
    const m = mac([MAIL], {
      "Wi-Fi": inside("Wi-Fi", "AXCheckBox", "controlcenter-wifi"), Suara: inside("Suara", "AXSlider", "controlcenter-sound"),
      Display: inside("Display", "AXSlider", "controlcenter-brightness"), Sound: inside("Sound", "AXSlider"),
    });
    const came: string[] = [];
    for (const line of [`click "Wi-Fi" in menubar`, `click "Sound" in menubar`, `set "Sound" 40% in menubar`, `set "Suara" 40% in menubar`, `set "Display" 40% in menubar`]) {
      came.push(reason(await work(m, line)));
      const { ask } = m.r.broker.view();
      if (ask) m.r.broker.answer(ask.id, false);
    }
    expect(came).toEqual(["held", "held", "held", "ok", "ok"]);
    expect(m.acted).toEqual(["menubar: Suara", "menubar: Display"]);
  });

  test("8: inside Control Centre the slider and fill that end an id are not its name", async () => {
    const harmless = ["controlcenter-volume-slider", "controlcenter-display-brightness-slider", "play.fill", "pause", "pause.fill", "forward.fill", "backward.fill"];
    const asked = ["controlcenter-wifi", "controlcenter-airplay", "controlcenter-focus-modes", "controlcenter-wifi-slider", "slider", "fill", undefined,
      "controlcenter-airplay-play", "network-play", "screen-sharing.pause", "controlcenter-focus-forward", "square.and.arrow.forward"];
    const all = [...harmless, ...asked];
    const m = mac([MAIL], Object.fromEntries(all.map((id, i) => [`C${i}`, { ...CENTRE, target: target(`C${i}`, { role: "AXSlider", ...(id ? { id } : {}) }) }])));
    const came: [string | undefined, string][] = [];
    for (const [i, id] of all.entries()) {
      came.push([id, reason(await work(m, id?.endsWith("-slider") ? `set "C${i}" 30% in menubar` : `click "C${i}" in menubar`))]);
      const { ask } = m.r.broker.view();
      if (ask) m.r.broker.answer(ask.id, false);
    }
    expect(came).toEqual([...harmless.map((id): [string, string] => [id, "ok"]), ...asked.map((id): [string | undefined, string] => [id, "held"])]);
  });

  test("a place counts for its step only, and what a menu-bar icon brings to the front is judged anew", async () => {
    const m = mac([MAIL, GUARD], { Sync: { target: target("Sync", { role: "AXMenuBarItem" }) } });
    m.does.Sync = () => void (m.front = GUARD);
    const got = await work(m, `click "Open"\nclick "Sync" in menubar\nclick "Copy"`);
    expect(m.acted).toEqual(["Mail: Open", "menubar: Sync"]);
    expect([reason(got), got.done.length]).toEqual(["never", 2]);
  });

  test("the text of a notification is neither shown nor written down", async () => {
    const m = mac([MAIL], { "Rina: the code is 1234": { target: target("Rina: the code is 1234", { role: "AXGroup" }) } });
    await work(m, `click "Rina: the code is 1234" in notifications`);
    expect(m.r.rig.audits[0]).toMatchObject({ verb: "click", place: "notifications" });
    expect(kept(m)).not.toMatch(/Rina|1234/);
  });
});

describe("keys that belong to a panel", () => {
  const field = { target: target("", { role: "AXTextField" }) };
  test("9: Spotlight comes, takes the search and opens a program, where the list goes on", async () => {
    const m = mac([MAIL, NOTES], { enter: { ...field, opens: opens("Notes", "com.apple.Notes") } });
    m.does["cmd+space"] = () => void (m.owner = SPOTLIGHT);
    m.does.enter = () => void ((m.owner = undefined), (m.front = NOTES));
    expect(await work(m, `click "Open"\nkey cmd+space\ntype "Notes"\nkey enter\nclick "New"`)).toMatchObject({ done: [{}, {}, {}, {}, {}], left: [] });
    expect(m.acted).toEqual(["Mail: Open", "Mail: cmd+space", "Spotlight: type", "Spotlight: enter", "Notes: New"]);
    expect(m.r.rig.last("find")).toMatchObject({ pid: 2 });
  });

  test("9: Enter there asks for a file that runs or when it is not known, and never opens what agents may not use", () => {
    const enter = (o?: Probe["opens"]) => judge({ verb: "key", snap: "s", keys: "enter" }, probeOf("", { ...field, owner: SPOTLIGHT, ...(o ? { opens: o } : {}) }), new Set(), A);
    expect(enter(opens("Notes", "com.apple.Notes"))).toEqual({ go: true });
    expect(enter({ kind: "folder" })).toEqual({ go: true });
    expect(enter({ kind: "file" })).toEqual({ go: true });
    expect(enter({ kind: "file", app: "a.sh", runs: true })).toMatchObject({ ask: "enter" });
    for (const o of [{ kind: "other" as const }, { kind: "program" as const }, undefined]) expect([o, enter(o)]).toEqual([o, { unknown: "enter", name: "" }]);
    expect(enter(opens(GUARD.app, GUARD.bundleId))).toEqual({ refuse: "never" });
  });

  test("the keys that switch go, and the next step is judged on what is there then", async () => {
    const m = mac([MAIL, GUARD]);
    m.does["cmd+tab"] = () => void (m.front = GUARD);
    const got = await work(m, `click "Open"\nkey cmd+tab\nkey cmd+c`);
    expect([reason(got), m.acted]).toEqual(["never", ["Mail: Open", "Mail: cmd+tab"]]);
    for (const keys of ["cmd+tab", "cmd+`", "ctrl+left", "ctrl+up", "fn+f11", "cmd+space"]) expect([keys, judge({ verb: "key", snap: "s", keys }, probeOf(""), new Set(), A)]).toEqual([keys, { go: true }]);
  });

  test("10: of the program in front and the one with the keys the stricter rule holds", () => {
    const over = (host: object, owner: object) => judge({ verb: "type", snap: "s", text: "a" }, probeOf("", { ...field, ...host, owner: { pid: 7, ...owner } as Probe["owner"] }), new Set(), A);
    const calm = { app: "Notes", bundleId: "com.apple.Notes" }, terminal = { app: "Terminal", bundleId: "com.apple.Terminal" }, never = { app: GUARD.app, bundleId: GUARD.bundleId };
    expect(over(calm, never)).toEqual({ refuse: "never" });
    expect(over(never, calm)).toEqual({ refuse: "never" });
    expect(over(terminal, calm)).toMatchObject({ unknown: "protected-app" });
    expect(over(calm, terminal)).toMatchObject({ unknown: "protected-app" });
    expect(over(calm, SPOTLIGHT)).toEqual({ go: true });
  });

  test("an owner or something to open that cannot be read is no pass", () => {
    for (const more of [{ owner: {} }, { owner: { pid: "1", app: "a", bundleId: "b" } }, { opens: { kind: "toString" } }, { opens: "program" }]) expect([more, judge({ verb: "key", snap: "s", keys: "down" }, probeOf("", { ...field, ...(more as object) }), new Set(), A)]).toEqual([more, { refuse: "helper" }]);
  });
});

describe("behind", () => {
  test.each([`click "Mail" in dock`, `click "Wi-Fi" in menubar`, `double "a" in desktop`, `click "Close" in notifications`, "window front", `window "Letter" front`, "window full"])("11: %s needs the front, and nothing is sent", async (line) => {
    expect(errorOf(line, "TextEdit")).toBe(BEHIND_ONLY);
    const m = mac([MAIL, EDIT]);
    expect(badSteps(withNeeds(steps(line)), undefined, "TextEdit")).toMatchObject({ what: BEHIND_ONLY });
    expect(m.r.rig.calls).toEqual([]);
  });

  test("the other window ops work there", async () => {
    const m = mac([MAIL, EDIT]);
    expect(reason(await work(m, "window left\nwindow size 900x700\nwindow min", { behind: "TextEdit" }))).toBe("ok");
    expect(m.front).toBe(MAIL);
  });
});

describe("looking elsewhere", () => {
  const look = (m: Mac, what: Place | "screen", behind?: string) => follow(m, { agent: A, do: "look", what, ...(what === "screen" ? {} : { image: true }), ...(behind ? { behind } : {}) } as AgentCall);

  test("12: a look at the Dock answers as see does, and its numbers act there, once and in a list", async () => {
    const m = mac([MAIL]);
    m.over.click = { ...icon("Folder"), opens: { kind: "other" } };
    const dock = async (): Promise<string> => {
      const got = await look(m, { at: "dock" });
      if (!got.ok || !got.snap) throw new Error(`no look: ${JSON.stringify(got)}`);
      expect(Object.keys(got)).toEqual(["ok", "snap"]);
      expect(got.snap).toMatchObject({ app: "Dock", nodes: [{ ref: 1 }, { ref: 2 }], image: "cGlj" });
      return got.snap.id;
    };
    const on = { at: "dock", pid: 50, windowId: 0 };
    expect(await act(m.r, { verb: "click", snap: await dock(), at: { ref: 1 } })).toEqual({ ok: true });
    expect(m.r.rig.last("see")).toMatchObject({ on });
    expect(m.r.rig.last("act")).toMatchObject({ on, act: { at: { ref: 1 } } });
    expect(reason(await work(m, "click 2", { snap: await dock() }))).toBe("ok");
    expect(m.acted).toEqual(["dock: click", "dock: click"]);
    m.over.click = {};
    expect(await act(m.r, { verb: "click", snap: await see(m.r), at: { ref: 1 } })).toEqual({ ok: true });
    expect(m.acted.at(-1)).toBe("Mail: click");
  });

  test("12: a look at another window brings it to the front, or behind only pins it", async () => {
    const m = mac([MAIL, EDIT]);
    expect((await look(m, { at: "window", title: "Letter" }, "TextEdit")).ok).toBe(true);
    expect([m.front, m.r.rig.last("see")]).toEqual([MAIL, expect.objectContaining({ behind: { pid: 3, windowId: 30 } })]);
    expect((await look(m, { at: "window", title: "Letter" })).ok).toBe(true);
    expect(m.front).toBe(EDIT);
    expect(await look(m, { at: "window", title: "Nope" })).toMatchObject({ refused: "not-found", message: expect.stringContaining('"Nope"') });
  });

  const frame = { x: 0, y: 0, w: 700, h: 500 };
  const displays = [{ id: 1, frame, image: "cGlj" }, { id: 2, frame: { ...frame, x: 700 }, image: "cGlj" }];
  const row = ({ app, bundleId, title }: Front) => ({ app, bundleId, title, frame, display: 1 });
  test("12: the whole screen, without a window agents may not see, which is counted", async () => {
    const m = mac([MAIL]);
    const own = win(8, "Safari", "com.apple.Safari", `${DESKTOP_NAME} (mouse & keyboard) · claude-manager`);
    m.r.rig.on.screen = () => ({ displays, windows: [row(MAIL), row(GUARD), row(own)], leftOut: 1 });
    expect(await look(m, "screen")).toEqual({ ok: true, screen: { displays, windows: [row(MAIL)], leftOut: 3 } });
    expect(m.r.rig.audits).toEqual([{ verb: "see", decision: "allow", agent: A, place: "screen" }]);
    expect(kept(m)).not.toMatch(/Inbox|Logins/);
    m.r.rig.on.screen = () => ({ displays: "none" });
    expect(why(await look(m, "screen"))).toBe("helper");
  });

  test("15: an older helper is told as that, and nothing is asked of it", async () => {
    const m = mac([MAIL]);
    m.r.rig.on.hello = () => ({ version: "1", grants: { ax: true, screen: true } });
    for (const what of ["screen", { at: "dock" }] as const) expect(await look(m, what)).toEqual({ ok: false, refused: "helper", message: OLD_HELPER });
    for (const line of [`click "Save" in dock`, "window left", "window front"]) expect(await m.r.broker.agent({ agent: A, do: "run", steps: steps(line) })).toMatchObject({ refused: "helper", message: OLD_HELPER });
    expect(["place", "screen", "see", "act"].map((c) => m.r.rig.count(c as "act"))).toEqual([0, 0, 0, 0]);
  });
});

test("a reason is hidden only when it holds a whole part of the file's path", () => {
  const path = "/private/var/folders/kv/x/T/a/right.txt";
  for (const text of ["This file cannot be chosen here.", "The Open or Save window did not take the text.", "It has expired.", "", "bright.txt2 is another one"]) expect({ text, hidden: mayQuote(text, path) }).toEqual({ text, hidden: false });
  for (const text of ["right.txt cannot be read", "RIGHT.TXT", "Cannot read “right.txt”.", "'right.txt'", "Not there: right.txt.", "The folder T is locked.", "bright.txt, then right.txt", "Not in /Users/ana.", "a/b"]) expect({ text, hidden: mayQuote(text, path) }).toEqual({ text, hidden: true });
  // Marks written apart, other letters than a to z, and signs that mean something in a pattern.
  expect(mayQuote("Übersicht (1).txt is locked", "~/Übersicht (1).txt")).toBe(true);
  expect(mayQuote("The größer one", "~/größe")).toBe(false);
  expect(mayQuote("What is ab", "~/a.*b")).toBe(false);
  expect(mayQuote("Nothing ~ here", "~//")).toBe(false);
});

test("13: a yes for one place or window op covers no other", () => {
  const click: Act = { verb: "click", snap: "s", at: { ref: 1 } };
  const send = probeOf("Send");
  const others: Partial<Probe>[] = [{ where: "dock" }, { where: "menubar" }, { where: "desktop" }, { where: "notifications" }, { owner: SPOTLIGHT }, { opens: { kind: "file" } }, { opens: opens("Notes", "com.apple.Notes") }, { target: target("Send", { id: "wifi" }) }];
  const keys = [send, ...others.map((o) => ({ ...send, ...o }))].map((p) => askKey(A, click, p));
  expect(new Set(keys).size).toBe(keys.length);
  const yes = new Set([askKey(A, click, { ...send, where: "dock" })]);
  expect(judge(click, { ...send, where: "dock" }, yes, A)).toEqual({ go: true });
  expect(judge(click, { ...send, where: "menubar" }, yes, A)).toHaveProperty("ask");
  const ops: Act[] = [{ verb: "window", snap: "s", op: "move", x: 0, y: 40 }, { verb: "window", snap: "s", op: "move", x: 1, y: 40 }, { verb: "window", snap: "s", op: "size", w: 900, h: 700 }, { verb: "window", snap: "s", op: "close" }, { verb: "window", snap: "s", op: "left" }];
  expect(new Set(ops.map((a) => askKey(A, a, send))).size).toBe(ops.length);
  expect(ops.map((a) => detailOf(a, send)?.text)).toEqual(["move 0,40", "move 1,40", "size 900x700", undefined, "left"]);
});

test("14: a list without anything new asks the helper for what it always did, and says no needs", async () => {
  const old = steps(`click "Save"\nkey tab\nwait "Done"`);
  expect(withNeeds(old)).toEqual(old);
  const m = mac([MAIL]);
  await m.r.broker.agent({ agent: A, do: "run", steps: old });
  const sent = m.r.rig.calls.filter((c) => ["front", "settle", "find", "probe", "act"].includes(c.m));
  expect(new Set(sent.flatMap((c) => Object.keys(c.fields)))).toEqual(new Set(["named", "for", "wait", "scroll", "pid", "act", "expect", "max", "any"]));
  expect(m.r.rig.count("place")).toBe(0);
  for (const line of [`click "Save" in "Letter"`, `key cmd+s in dock`, "window left", "window front"]) expect(withNeeds(steps(line))[0]).toMatchObject({ do: "needs", v: 2 });
});
