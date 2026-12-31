import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { type DesktopIo, runDesktop } from "../src/commands/desktop.command.ts";
import { HelperError } from "../src/desktop/desktop.client.ts";
import { OLD_DASHBOARD, OLD_HELPER, withNeeds } from "../src/desktop/desktop.controls.ts";
import { askKey, badInput, badSteps, detailOf, judge } from "../src/desktop/desktop.gate.ts";
import { parseSteps } from "../src/desktop/desktop.steps.ts";
import type { Act, ActResult, AgentCall, Needs, Probe, RunView, Step, Target } from "../src/desktop/desktop.types.ts";
import { refusalText } from "../src/desktop/desktop.words.ts";
import { A, act, makeRig, probeOf, type Rig, see, target, why } from "./desktop.rig.ts";
import { useTempHome } from "./test.home.ts";

// set, select, caret, pick and menu: the lines, the rules, and older helpers and dashboards. The numbers are the cases of the brief (task #389).

useTempHome();
const saved = { error: console.error, warn: console.warn };
let logged: string[] = [];
beforeEach(() => {
  logged = [];
  console.error = console.warn = (...a: unknown[]) => void logged.push(a.join(" "));
});
afterEach(() => void Object.assign(console, saved));

const noFile = () => {
  throw new Error("no such file");
};
const parse = (text: string, behind?: string) => parseSteps(text, { behind, readSvg: noFile });
function steps(text: string, behind?: string): Step[] {
  const got = parse(text, behind);
  if (!got.ok) throw new Error(`line ${got.line}: ${got.error}`);
  return got.steps;
}
const actOf = (line: string): unknown => {
  const [step] = steps(line);
  return step?.do === "act" ? step.act : step;
};
const errorOf = (line: string): string => {
  const got = parse(line);
  if (got.ok) throw new Error(`accepted: ${line}`);
  return got.error;
};
const ALL = `select "Notes" "Monday"\ncaret "Notes" before "Monday"\nset "Volume" 40%\npick "Colour" "Red"\nmenu "Format > Font > Bold"`;

const place = { snap: "s1", at: { ref: 1 } };
const pick = (...rows: string[]): Act => ({ verb: "pick", ...place, rows });
const set = (value: string): Act => ({ verb: "set", ...place, value });
const choose = (...path: string[]): Act => ({ verb: "choose", snap: "s1", path });
const mark = (text: string, more: object = {}): Act => ({ verb: "select", ...place, text, mode: "mark", ...more }) as Act;
const on = (name: string, role: string, over: Partial<Target> = {}, more: Partial<Probe> = {}): Probe => probeOf(name, { target: target(name, { role, ...over }), ...more });
const verdict = (a: Act, p: Probe, yes = new Set<string>()) => judge(a, p, yes, A);
const go = { go: true } as const;

describe("the lines", () => {
  const notes = { name: "Notes" };
  test.each<[string, unknown]>([
    [`select "Notes" "Monday"`, { verb: "select", at: notes, text: "Monday", mode: "mark" }],
    [`select "Notes" "Monday" #2`, { verb: "select", at: notes, text: "Monday", nth: 2, mode: "mark" }],
    [`select "Notes" "Dear" to "Regards"`, { verb: "select", at: notes, text: "Dear", end: "Regards", mode: "mark" }],
    [`select field "Notes" #2 "Monday"`, { verb: "select", at: { name: "Notes", kind: "field", nth: 2 }, text: "Monday", mode: "mark" }],
    [`caret "Notes" before "Regards"`, { verb: "select", at: notes, text: "Regards", mode: "before" }],
    [`caret "Notes" after "Regards," #2`, { verb: "select", at: notes, text: "Regards,", nth: 2, mode: "after" }],
    [`set "Volume" 40%`, { verb: "set", at: { name: "Volume" }, value: "40%" }],
    [`set "Count" 7`, { verb: "set", at: { name: "Count" }, value: "7" }],
    [`set "Date" 2026-12-31`, { verb: "set", at: { name: "Date" }, value: "2026-12-31" }],
    [`set "Time" 14:30`, { verb: "set", at: { name: "Time" }, value: "14:30" }],
    [`set "Start" "2026-12-31 14:30"`, { verb: "set", at: { name: "Start" }, value: "2026-12-31 14:30" }],
    [`pick "Colour" "Red"`, { verb: "pick", at: { name: "Colour" }, rows: ["Red"] }],
    [`pick "Files" "a.txt" "c.txt"`, { verb: "pick", at: { name: "Files" }, rows: ["a.txt", "c.txt"] }],
    [`menu "File > Export > PDF…"`, { verb: "choose", path: ["File", "Export", "PDF…"] }],
    [`menu "File > Export > PDF..."`, { verb: "choose", path: ["File", "Export", "PDF…"] }],
  ])("1: %s", (line, act) => expect(actOf(line)).toEqual(act));

  test("menu before a target stays a kind", () => {
    expect(actOf(`click menu "File"`)).toMatchObject({ verb: "click", at: { name: "File", kind: "menu" } });
  });

  test("2, 3: a missing or empty text names the form", () => {
    expect(errorOf(`select "Notes"`)).toContain(`select "Notes" "Monday"`);
    expect(errorOf(`select "Notes" ""`)).toBeString();
    expect(errorOf(`select "Notes" "Dear" to ""`)).toBeString();
    expect(errorOf(`caret "Notes" "Regards"`)).toBe(`caret needs before or after: caret "Notes" before "Monday"`);
    expect(errorOf(`caret "Notes"`)).toContain("before");
    expect(errorOf(`pick "Colour"`)).toContain(`pick "Colour" "Red"`);
  });

  test.each(["140%", "-5%", "2026-02-30", "2026-13-01", "26-1-1", "24:00", "14:60", "loud", "1e3", `"2026-02-30 14:30"`, `"2026-12-31 14:30 x"`, `"14:30 2026-12-31"`])("4: set %s says what set takes", (value) => {
    expect(errorOf(`set "Volume" ${value}`)).toContain("set takes a number, a percentage from 0% to 100%, a date as 2026-12-31, a time as 14:30");
  });

  test("the edges of a value are fine", () => {
    for (const value of ["0%", "100%", "12.5%", "-1.5", "0", "00:00", "23:59", "2028-02-29"]) expect(actOf(`set "Volume" ${value}`)).toMatchObject({ value });
  });

  test("rows: 1 to 50, none twice; a path: 2 to 6 parts, none empty", () => {
    const rows = (n: number) => Array.from({ length: n }, (_, i) => `r${i}`);
    expect(badInput(pick(...rows(50)))).toBeNull();
    for (const bad of [[], rows(51), ["a", "a"], [""], ["a", 1]]) expect(badInput({ verb: "pick", ...place, rows: bad })).toContain("none of them twice");
    expect(badInput(choose("a", "b", "c", "d", "e", "f"))).toBeNull();
    for (const line of [`menu "File"`, `menu "a > b > c > d > e > f > g"`, `menu "File >  > PDF"`, `menu "File > …"`]) expect(errorOf(line)).toContain("A menu path has 2 to 6 parts");
  });

  test("no error repeats the text, the value or a row", () => {
    const lines = [
      `select "Notes" "secret" "secret"`, `select "Notes" "secret" #0`, `select "Notes" "secret" to`, `select "Notes" secret words`, `caret "Notes" "secret"`, `caret "Notes" before "secret" secret`,
      `set "Volume" secret`, `set "Volume" 1 secret`, `pick "Files" "secret" "secret"`, `menu "secret"`, `menu "File > Save" secret`, `selectsecret`, `caretsecret`, `picksecret`, `select "Notes" "${"secret".repeat(400)}"`,
    ];
    for (const line of lines) expect([line, errorOf(line).includes("secret")]).toEqual([line, false]);
  });

  test("12: all five work behind too, and home", () => {
    const list = steps(`${ALL}\nkey home`, "Notes");
    expect(list).toHaveLength(6);
    expect(badSteps(withNeeds(list), undefined, "Notes")).toBeNull();
  });
});

describe("the rules", () => {
  test("5: a risky value of a pop-up asks and is shown; the same name in a list goes", () => {
    for (const role of ["AXPopUpButton", "AXMenuButton", "AXComboBox"]) expect(verdict(pick("Delete account"), on("Colour", role))).toEqual({ ask: "delete", name: "Colour" });
    expect(detailOf(pick("Delete account"), on("Colour", "AXPopUpButton"))).toEqual({ kind: "value", text: "Delete account" });
    for (const role of ["AXList", "AXTable", "AXOutline"]) expect(verdict(pick("Delete account"), on("Files", role))).toEqual(go);
    expect(verdict(pick("Red"), on("Colour", "AXPopUpButton"))).toEqual(go);
    expect(verdict(pick("Red"), on("Send to", "AXPopUpButton"))).toMatchObject({ ask: "send" });
  });

  test("6: a menu item is judged by its path and by what is there", () => {
    const item = (name: string, over: Partial<Target> = {}) => on(name, "AXMenuItem", over);
    expect(verdict(choose("Shop", "Pay now"), item("Pay now"))).toEqual({ ask: "pay", name: "Pay now" });
    expect(verdict(choose("Shop", "Pay now"), item("Go"))).toMatchObject({ ask: "pay" }); // the path alone
    expect(verdict(choose("Shop", "P…"), item("Pay now"))).toMatchObject({ ask: "pay" }); // the item alone
    for (const first of ["Apple", "apple", "A…"]) expect(verdict(choose(first, "Sleep"), item("Sleep"))).toMatchObject({ ask: "protected-app", name: "Sleep" });
    expect(verdict(choose("Format", "Font", "Bold"), item("Bold"))).toEqual(go);
    expect(detailOf(choose("Shop", "Pay now"), item("Pay now"))).toEqual({ kind: "value", text: "Shop > Pay now" });
  });

  test("7: a yes covers exactly what was asked", () => {
    const field = on("Notes", "AXTextArea");
    const popup = on("Send to", "AXPopUpButton"), menu = on("Pay", "AXMenuItem"), slider = on("Pay", "AXSlider");
    const pairs: [Probe, Act, Act][] = [
      [popup, pick("Red"), pick("Blue")], [popup, pick("a", "b"), pick("a")], [slider, set("1"), set("2")], [menu, choose("Shop", "Pay"), choose("Bank", "Pay")],
    ];
    for (const [p, allowed, other] of pairs) {
      const yes = new Set([askKey(A, allowed, p)]);
      expect(verdict(allowed, p)).toHaveProperty("ask");
      expect(verdict(allowed, p, yes)).toEqual(go);
      expect(verdict(other, p, yes)).toHaveProperty("ask");
    }
    // Marked text asks only when the agent says that it leads to something.
    const marks: Act[] = [mark("a"), mark("b"), mark("a", { end: "b" }), mark("a", { end: "c" }), mark("a", { nth: 2 }), mark("a", { mode: "before" }), mark("a", { mode: "after" })];
    expect(new Set(marks.map((act) => askKey(A, act, field))).size).toBe(marks.length);
  });

  test("8: marking text goes in any field but a password's, and only in a field", () => {
    expect(verdict(mark("a"), on("Send to", "AXTextField"))).toEqual(go);
    for (const a of [mark("a"), mark("a", { mode: "after" }), set("7"), pick("a")]) expect(verdict(a, on("Password", "AXTextField", { secure: true }))).toMatchObject({ refuse: "secure" });
    expect(verdict(mark("a"), on("Save", "AXButton"))).toEqual({ refuse: "bad-input", what: "This is no text field: select and caret work only in one." });
  });

  test("switched off, never and protected come first", () => {
    for (const [a, role] of [[mark("a"), "AXTextField"], [set("7"), "AXSlider"], [pick("a"), "AXList"], [choose("File", "Save"), "AXMenuItem"]] as const) {
      expect(verdict(a, on("Volume", role, {}, { enabled: false }))).toEqual({ refuse: "disabled" });
      const guarded = verdict(a, on("Volume", role, {}, { bundleId: "com.apple.Terminal", app: "Terminal" }));
      expect(guarded).toMatchObject(a.verb === "select" ? go : { unknown: "protected-app" });
    }
  });

  test("14: set is judged like a click on that control", () => {
    expect(verdict(set("40%"), on("Volume", "AXSlider"))).toEqual(go);
    expect(verdict(set("2027-02-17"), on("Tanggal", "AXGroup"))).toEqual(go);
    expect(verdict(set("40%"), on("Volume", "AXSlider", { help: "Delete after" }))).toMatchObject({ ask: "delete" });
    expect(detailOf(set("40%"), on("Pay", "AXSlider"))).toEqual({ kind: "value", text: "40%" });
  });

  test("9: arrows, home and end with alt, cmd or shift move the caret in a text field; elsewhere they ask as before", () => {
    const key = (keys: string): Act => ({ verb: "key", snap: "s1", keys });
    const field = on("Send to", "AXTextField"), list = on("Files", "AXList");
    for (const keys of ["alt+left", "cmd+right", "cmd+shift+up", "alt+shift+down", "shift+home", "cmd+end"]) expect([keys, verdict(key(keys), field)]).toEqual([keys, go]);
    for (const keys of ["alt+left", "cmd+up", "cmd+home"]) expect([keys, verdict(key(keys), list)]).toEqual([keys, { unknown: "shortcut", name: "Files" }]);
    expect(verdict(key("ctrl+left"), field)).toEqual(go); // it shows the desktop beside this one
    expect(verdict(key("ctrl+alt+left"), field)).toHaveProperty("unknown"); // by its menu item or the witnesses, never by the name of the field
    for (const keys of ["home", "end", "shift+end"]) expect(verdict(key(keys), list)).toEqual(go);
  });

  test("13: digits go into a part of a date, a stepper or a slider", () => {
    const type = (text: string): Act => ({ verb: "type", snap: "s1", text });
    for (const role of ["AXIncrementor", "AXDateField", "AXTimeField", "AXSlider"]) {
      for (const text of ["17", "2027-02-17", "14:30", "17/02/2027", "1.5"]) expect([role, text, verdict(type(text), on("Day", role))]).toEqual([role, text, go]);
      for (const text of ["a", "17a", "17\n", "-", "1 2"]) expect([role, text, "go" in verdict(type(text), on("Day", role))]).toEqual([role, text, false]);
      expect(verdict(type("17"), on("Pay", role))).toMatchObject({ ask: "pay" });
    }
    expect(verdict(type("17"), on("Files", "AXList"))).toMatchObject({ refuse: "bad-input" });
  });
});

/** The rule for a step's kind before `needs` was known (badStep in desktop.gate.ts at 26cb685ba). */
const OLD_KINDS = new Set(["app", "act", "draw", "wait", "pause"]);
const oldBadSteps = (list: { line: number; do: string }[]): string | null => {
  if (!list.length || list.length > 50) return "A list has 1 to 50 steps.";
  const bad = list.find((s) => !OLD_KINDS.has(s.do));
  return bad ? `Line ${bad.line}: Unknown step.` : null;
};

const speaking = (r: Rig, speaks?: number) => void (r.rig.on.hello = () => ({ version: "1", grants: { ax: true, screen: true }, ...(speaks === undefined ? {} : { speaks }) }));
const running = (r: Rig, list: (Step | Needs)[]) => r.broker.agent({ agent: A, do: "run", steps: list });
/** The same thing is found under every name. */
function finding(r: Rig, p: Probe) {
  r.rig.on.find = () => ({ snap: { id: "found", nodes: [{ ref: 100, role: p.target.role, name: p.target.name, frame: { x: 0, y: 0, w: 9, h: 9 }, secure: false }] }, bundleId: "com.apple.mail" });
  r.rig.probe = p;
}

describe("older helpers and dashboards", () => {
  test("needs stands first only when the list uses something new", () => {
    const old = steps(`click "Save"\nfill "Name" "a"\nkey home`);
    expect(withNeeds(old)).toEqual(old);
    for (const line of ALL.split("\n")) expect(withNeeds(steps(`click "Save"\n${line}`))[0]).toEqual({ line: 1, text: "", do: "needs", v: 2 });
  });

  test("the server does not count needs, and refuses one it does not know", () => {
    const fifty = steps(`set "Volume" 1\n`.repeat(50));
    expect(badSteps(withNeeds(fifty))).toBeNull();
    const needs = (v: unknown) => [{ line: 1, text: "", do: "needs", v }, ...steps(ALL)];
    expect(badSteps(needs(3))).toEqual({ line: 0, what: OLD_DASHBOARD });
    for (const v of [1, 0, "2", null, undefined, NaN]) expect(badSteps(needs(v))).toEqual({ line: 0, what: "Unknown step." });
    expect(badSteps([needs(2)[0]])).toMatchObject({ line: 0 }); // no step at all
    expect(badSteps([...steps(ALL), needs(2)[0]])).toMatchObject({ what: expect.stringContaining("Unknown") }); // only first
  });

  test("10: a helper that does not say what it speaks gets no act", async () => {
    for (const speaks of [undefined, 1]) {
      const r = makeRig();
      speaking(r, speaks);
      const list = steps(`click "Save"\nset "Volume" 40%`);
      for (const sent of [withNeeds(list), list]) expect(await running(r, sent)).toEqual({ ok: false, refused: "helper", message: OLD_HELPER });
      expect(await act(r, { ...set("40%"), snap: await see(r) } as Act)).toEqual({ ok: false, refused: "helper", message: OLD_HELPER });
      expect([r.rig.count("act"), r.rig.count("find"), r.rig.count("probe")]).toEqual([0, 0, 0]);
      finding(r, probeOf("Save"));
      expect(await running(r, steps(`click "Save"`))).toMatchObject({ ok: true, run: { of: 1, done: [{ line: 1 }] } }); // an old list as ever
    }
  });

  test("a helper that speaks 2 gets the act, and needs is no step", async () => {
    const r = makeRig();
    speaking(r, 2);
    finding(r, on("Volume", "AXSlider"));
    expect(await running(r, withNeeds(steps(`set "Volume" 40%`)))).toMatchObject({ ok: true, run: { of: 1, done: [{ line: 1 }], left: [] } });
    expect(r.rig.last("act")).toMatchObject({ act: { verb: "set", at: { ref: 100 }, value: "40%" } });
    expect(r.broker.view().action).toMatchObject({ verb: "set", name: "Volume", step: { n: 1, of: 1 } });
  });

  test("11: today's server refuses the whole list, and the command says why", async () => {
    for (const list of [ALL, `click "Save"\n${ALL}`, `set "Volume" 1\n`.repeat(50)]) {
      const sent: AgentCall[] = [], err: string[] = [];
      const io = {
        api: () => async (_method: string, _path: string, body: unknown) => {
          sent.push(body as AgentCall);
          const what = oldBadSteps((body as { steps: { line: number; do: string }[] }).steps);
          return { status: 200, body: what ? { ok: false, refused: "bad-input", message: refusalText("bad-input", { what }) } : { ok: true } };
        },
        caller: { agent: true, id: "abcdef123456", by: "manager:abcdef123456" }, out: () => {}, err: (s: string) => void err.push(s),
        sleep: async () => {}, now: () => 0, stdin: async () => list, readSvg: noFile,
      } as unknown as DesktopIo;
      expect(await runDesktop(["do"], io)).toBe(1);
      expect(sent).toHaveLength(1);
      expect(err).toEqual([OLD_DASHBOARD]);
    }
  });
});

describe("what is written down", () => {
  test("the text to mark and the rows are nowhere but on the card", async () => {
    const terminal = { bundleId: "com.apple.Terminal", app: "Terminal" };
    for (const [line, p, shown] of [
      [`select "Notes" "halo" to "dunia" as "run: starts it"`, on("Notes", "AXTextArea", {}, terminal), "halo … dunia"],
      [`pick "Files" "halo" "dunia"`, on("Files", "AXList", {}, terminal), "“halo”, “dunia”"],
    ] as const) {
      const r = makeRig();
      speaking(r, 2);
      finding(r, p);
      const [step] = steps(line);
      const got = await running(r, withNeeds([{ ...step!, text: "" }]));
      expect(r.broker.view().ask!.detail!.text).toBe(shown);
      r.broker.answer(r.broker.view().ask!.id, true);
      const then = await r.broker.agent({ agent: A, do: "rest" });
      expect(then).toMatchObject({ ok: true, run: { done: [{ line: 1 }] } });
      const view = r.broker.view();
      expect(r.rig.count("act")).toBe(1);
      for (const word of ["halo", "dunia"]) expect(JSON.stringify([got, then, r.rig.audits, r.rig.note, view, logged])).not.toContain(word);
    }
  });

  test("15: a window too large to be read whole has a sentence of its own", async () => {
    const near = [{ kind: "button", name: "Edit" }];
    const said = async (partly?: true): Promise<string> => {
      const r = makeRig();
      r.rig.on.find = () => Promise.reject(new HelperError("ambiguous", "two", undefined, { near, partly }));
      const got: ActResult = await running(r, steps(`click "Edit"`));
      const stop: RunView["stop"] = got.ok ? got.run?.stop : undefined;
      expect(why(stop!.why)).toBe("ambiguous");
      return (stop!.why as { message: string }).message;
    };
    const partly = await said(true), two = await said();
    expect(partly).toContain("This window holds too much to be read whole, so there may be another one. Add its kind, or #1 for the first one.");
    expect(two).toContain("More than one thing has that name. Add its kind, or #2 for the second one.");
    expect(two).not.toContain("too much");
  });

  test("a control that shows something else is no field", () => {
    expect(refusalText("not-as-typed")).toBe("It shows something else than was asked. Look at it before going on.");
  });
});
