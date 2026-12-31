import { describe, expect, test } from "bun:test";
import { HelperError } from "../src/desktop/desktop.client.ts";
import { judge } from "../src/desktop/desktop.gate.ts";
import { type Act, type ActResult, type Ask, type Claim, type Consequence, type Probe, SPEAKS, type Target } from "../src/desktop/desktop.types.ts";
import { pressOf } from "../src/server/desktop.witness.ts";
import { A, act, makeRig, NONE, probeOf, type Rig, see, target, VIEW, why } from "./desktop.rig.ts";

// Programs that can run commands or change the Mac are judged by what a step leads to, and the second look is asked in the
// words of what is done. The numbers are the cases of the brief (task #715).

const SCRIPTS = { app: "Script Editor", bundleId: "com.apple.ScriptEditor2" }, TERMINAL = { app: "Terminal", bundleId: "com.apple.Terminal" };
const MONITOR = { app: "Activity Monitor", bundleId: "com.apple.ActivityMonitor" }, AUTOMATOR = { app: "Automator", bundleId: "com.apple.Automator" };
const SETTINGS = { app: "System Settings", bundleId: "com.apple.systempreferences" }, NEW = { app: "New", bundleId: "com.example.new" };
const on = (app: object, name: string, role: string, over: Partial<Probe> = {}, t: Partial<Target> = {}): Probe => probeOf(name, { ...app, title: "Untitled", target: target(name, { role, ...t }), ...over });
const shell = (over: Partial<Probe> = {}) => on(TERMINAL, "shell", "AXTextArea", over);

type Bare<T> = T extends Act ? Omit<T, "snap"> : never;
type Step = Bare<Act>;
const at = { ref: 1 };
const click = (over: object = {}): Step => ({ verb: "click", at, ...over });
const key = (keys: string, over: object = {}): Step => ({ verb: "key", keys, ...over });
const type = (text: string): Step => ({ verb: "type", text });
const sealed = (step: Step, snap = "s"): Act => ({ snap, ...step }) as Act;

async function go(probe: Probe, step: Step, says?: Claim, word: Consequence | null = null, asks: "risky" | "unknown" | "nothing" = "risky") {
  const r = makeRig();
  r.rig.probe = probe;
  r.rig.on.hello = () => ({ version: "1", grants: { ax: true, screen: true }, speaks: SPEAKS });
  r.rig.second.word = word;
  r.rig.config.asks = asks;
  const got = await act(r, sealed(step, await see(r)), A, says);
  return { r, got };
}
/** How it ended, the presses, the questions and the second looks. */
const told = ({ r, got }: { r: Rig; got: ActResult }): (string | number)[] => [why(got), r.rig.count("act"), r.rig.count("card"), r.rig.second.asked.length];
const GOES = ["ok", 1, 0, 1], QUICK = ["ok", 1, 0, 0], ASKED = ["held", 0, 1, 1], AT_ONCE = ["held", 0, 1, 0], BACK = ["bad-input", 0, 0, 0];
const heldOf = ({ got }: { got: ActResult }): Ask => {
  if (got.ok || !("held" in got)) throw new Error(`not asked: ${JSON.stringify(got)}`);
  return got.held as Ask;
};
const verdict = (step: Step, p: Probe) => judge(sealed(step), p, new Set(), A);

describe("a protected program", () => {
  test("1: Script Editor: a shortcut and a menu item with a name need no claim and go when the second look sees nothing", async () => {
    for (const [p, step, words] of [
      [on(SCRIPTS, "", "AXTextArea", { effect: "New" }), key("cmd+n"), "pressing cmd+n there"],
      [on(SCRIPTS, "New", "AXMenuItem"), click(), "pressing it"],
    ] as const) {
      const done = await go(p, step, undefined, "none");
      expect([words, told(done)]).toEqual([words, GOES]);
      expect(done.r.rig.second.asked[0]).toMatchObject({ app: "Script Editor", guarded: true, press: { words } });
      expect(told(await go(p, step, NONE, "none"))).toEqual(GOES);
    }
  });

  test("2: Activity Monitor: cmd+2 is looked at, a click on a tab goes at once", async () => {
    const list = on(MONITOR, "Processes", "AXTable");
    expect(told(await go(list, key("cmd+2"), undefined, "none"))).toEqual(GOES);
    expect(told(await go(list, key("cmd+2"), undefined, null))).toEqual(ASKED);
    expect(told(await go(on(MONITOR, "Memory", "AXRadioButton", {}, { subrole: "AXTabButton" }), click()))).toEqual(QUICK);
  });

  test("3: Run in Script Editor: the second look says run, he is asked with that", async () => {
    const done = await go(on(SCRIPTS, "Run", "AXButton"), click(), undefined, "run");
    expect(told(done)).toEqual(ASKED);
    expect(heldOf(done)).toMatchObject({ risk: "protected-app", leads: "run", name: "Run" });
  });

  test("4: Enter, a pasted or a typed line and a middle click in a terminal ask at once, whatever is claimed", async () => {
    const steps: Step[] = [
      key("enter"), key("shift+enter"), key("enter", { times: 2 }), key("ctrl+m"), key("ctrl+j"), key("ctrl+shift+m"), key("ctrl+alt+j"), type("ls\n"), type("ls\r"), type("a\nb"),
      { verb: "fill", at, text: "ls\n" }, key("cmd+v"), key("cmd+shift+v"), click({ button: "middle" }), key("cmd+w"), key("cmd+q"),
    ];
    for (const step of steps) for (const says of [NONE, undefined]) {
      const done = await go(shell(), step, says, "none");
      expect([step, told(done)]).toEqual([step, AT_ONCE]);
      expect(heldOf(done).risk).toBe("protected-app");
    }
    // The menu command pastes too, and what the second window ends in counts.
    expect(verdict(click(), on(TERMINAL, "Paste", "AXMenuItem"))).toMatchObject({ ask: "protected-app" });
    const into = on(NEW, "Card", "AXGroup", { to: target("shell"), end: { pid: 9, windowId: 90, title: "Shell", ...TERMINAL } });
    expect(verdict({ verb: "drag", at, to: { ref: 2 } }, into)).toMatchObject({ ask: "protected-app" });
  });

  test("5: Enter on a button with a name is looked at, more than one Enter is not", async () => {
    const choose = on(AUTOMATOR, "Workflow", "AXList", { effect: "Choose" });
    expect(told(await go(choose, key("enter"), undefined, "none"))).toEqual(GOES);
    for (const step of [key("enter", { times: 2 }), key("enter", { ms: 600 }), key("cmd+enter")]) expect([step, told(await go(choose, step, NONE, "none"))]).toEqual([step, AT_ONCE]);
  });

  test("a menu item that quits the program or closes its window asks at once, by its real name", async () => {
    const item = (name: string) => on(TERMINAL, name, "AXMenuItem");
    for (const name of ["Quit Terminal", "Close Window", "Close Tab", "Keluar dari Terminal", "Tutup Jendela"]) {
      expect([name, told(await go(item(name), click(), NONE, "none"))]).toEqual([name, AT_ONCE]);
      for (const path of [["Shell", name], ["Shell", `${name[0]}…`]]) expect([path, told(await go(item(name), { verb: "choose", path }, NONE, "none"))]).toEqual([path, AT_ONCE]);
    }
    expect(told(await go(item("New Window"), { verb: "choose", path: ["Shell", "New Window"] }, undefined, "none"))).toEqual(GOES);
  });

  test("what only closes a window or quits this program is marked, and nothing else", async () => {
    const closes = (step: Step, p: Probe) => { const v = verdict(step, p); return "ask" in v ? (v as { closes?: string }).closes : `no question: ${JSON.stringify(v)}`; };
    const item = (name: string, app: object = TERMINAL, over: Partial<Probe> = {}) => on(app, name, "AXMenuItem", over);
    const red = on(TERMINAL, "", "AXButton", {}, { subrole: "AXCloseButton" });
    const PREFS = { ...SETTINGS, app: "Pengaturan Sistem" }, WINDOW = { verb: "window", op: "close" } as unknown as Step;
    const menu = (name: string): Step => ({ verb: "choose", path: ["Terminal", name] }), quits = { effect: "Quit Terminal" }, shuts = { effect: "Close Window" };
    for (const [step, p, what] of [
      [key("cmd+q"), shell({ effect: "Quit Terminal" }), "program"], [key("cmd+q"), shell({ effect: "Quit Terminal", where: "behind" }), "program"],
      [key("cmd+w"), shell({ effect: "Close Window" }), "window"], [key("cmd+w"), shell({ effect: "Close Tab" }), "window"], [key("cmd+w"), shell({ effect: "Close" }), "window"],
      [click(), red, "window"], [WINDOW, shell(), "window"], [menu("Quit Terminal"), item("Quit Terminal"), "program"], [menu("Close"), item("Close"), "window"],
      [menu("Quit System Settings"), item("Quit System Settings", SETTINGS), "program"], [menu("Keluar dari Pengaturan Sistem"), item("Keluar dari Pengaturan Sistem", PREFS), "program"], [menu("Quit…"), item("Quit Terminal"), "program"],
      [menu("Quit and Keep Windows"), item("Quit and Keep Windows"), "program"], [menu("Tutup Jendela"), item("Tutup Jendela"), "window"], [menu("Close All"), item("Close All"), "windows"], [menu("Close All Windows"), item("Close All Windows"), "windows"],
    ] as [Step, Probe, string][]) expect([step, p.target.name, p.effect, closes(step, p)]).toEqual([step, p.target.name, p.effect, what]);

    const panel = { kind: "open", button: "Open" } as const, other = { pid: 9, app: "Notes", bundleId: "com.apple.Notes" };
    for (const [step, p] of [
      [key("enter"), shell()], [key("cmd+v"), shell()], [click({ button: "middle" }), shell()], [click({ button: "middle" }), red],
      [key("alt+cmd+q"), shell(quits)], [key("cmd+shift+q"), shell(quits)], [key("cmd+shift+w"), shell(shuts)], [key("cmd+w", { times: 3 }), shell(shuts)],
      // What the shortcut presses was not read, or it presses something else.
      ...["cmd+q", "cmd+w"].flatMap((keys) => [undefined, null, "", " "].map((effect) => [key(keys), shell({ effect })])),
      [key("cmd+q"), shell({ effect: "Quit Process" })], [key("cmd+q"), shell(shuts)], [key("cmd+w"), shell(quits)], [key("cmd+w"), shell({ effect: "Close All" })],
      [key("cmd+w"), shell({ ...shuts, panel })], [key("cmd+q"), shell({ ...quits, owner: other })],
      // A click may be on a pop-up menu, where "Close" is a value.
      ...["Close", "Close Window", "Quit Terminal", "Close All"].map((name) => [click(), item(name)]),
      [menu("Quit Process"), item("Quit Process", MONITOR)], [menu("Keluar dari Proses"), item("Keluar dari Proses", MONITOR)], [menu("Quit Safari"), item("Quit Safari")], [menu("Quit"), item("Quit")], [menu("Close Connection"), item("Close Connection")], [menu("Close Other Windows"), item("Close Other Windows")],
      [menu("Quit Terminal"), item("Quit Terminal", TERMINAL, { web: true })], [click({ hold: ["alt"] }), red], [menu("Quit Terminal"), on(TERMINAL, "", "AXMenuItem")],
    ] as [Step, Probe][]) expect([step, p.target.name, p.effect, closes(step, p)]).toEqual([step, p.target.name, p.effect, undefined]);
    for (const name of ["Force Quit…", "Log Out…", "Delete", "Discard", "Don't Save", "Terminate", "Quit", "Close"]) for (const role of ["AXButton", "AXMenuItem"]) {
      expect([name, role, (verdict(click(), on(TERMINAL, name, role)) as { closes?: string }).closes]).toEqual([name, role, undefined]);
    }
    // Our own window always asks him, and the agent's words never make the mark.
    for (const p of [probeOf("Protection", { app: "Safari", bundleId: "com.apple.Safari", title: "Protection · claude-manager" }), shell({ title: "claude-manager" })])
      for (const [step, effect] of [[key("cmd+w"), "Close Window"], [key("cmd+q"), `Quit ${p.app}`], [WINDOW, null]] as const) expect([verdict(step, { ...p, effect }), closes(step, { ...p, effect })]).toMatchObject([{ ask: "protected-app", ours: true }, undefined]);
    expect(heldOf(await go(shell(), key("enter"), { leads: "leave", what: "Quit Terminal" }))).not.toHaveProperty("closes");
  });

  test("text for a field whose Enter presses a button goes in alone, so that the second look hears all of it", async () => {
    const field = on(TERMINAL, "Command", "AXTextField", { effect: "OK" });
    for (const says of [NONE, undefined]) expect(told(await go(field, type("rm -rf ~/Documents\n"), says, "none"))).toEqual(BACK);
    const done = await go(field, type("rm -rf ~/Documents"), undefined, "delete");
    expect(told(done)).toEqual(ASKED);
    expect(done.r.rig.second.asked[0]!.press.words).toBe('typing "rm -rf ~/Documents" there');
    expect(told(await go({ ...field, effect: "Open" }, type("\n"), undefined, "none"))).toEqual(GOES);
  });

  test("a new warning around the target needs a new look, other words that change do not", async () => {
    for (const [context, looks] of [[["$ ls", "Delete all files? (y/N)"], 2], [["$ ls", "Really stop now?"], 2],
      [["$ ls", "All data on this disk will be lost"], 2], [["$ ls", "This cannot be undone"], 2], [["$ ls", "Proceed (y/n)"], 2], [["$ ls", "Semua data akan hilang"], 2], [["$ ls", "すべてのデータが消えます"], 2],
      [["$ ls", "12:41", "node 14%"], 1], [["$ ls", "Google Chrome Helper (Renderer)", "com.apple.WebKit.Networking"], 1], [[], 1]] as const) {
      const r = makeRig(), before = shell({ around: "a-1", target: target("shell", { role: "AXTextArea", context: ["$ ls"] }) });
      r.rig.probe = before;
      r.rig.second.word = "none";
      let presses = 0;
      r.rig.on.act = () => {
        if (presses++) return {};
        r.rig.probe = { ...before, around: "a-2", target: { ...before.target, context: [...context] } };
        throw new HelperError("changed", "The screen changed.");
      };
      expect([context, why(await act(r, sealed(type("y"), await see(r)), A, NONE)), r.rig.second.asked.length]).toEqual([context, "ok", looks]);
    }
  });

  test("6: a switch in System Settings asks when the second look says run or nothing", async () => {
    const wifi = on(SETTINGS, "Wi-Fi", "AXCheckBox", {}, { subrole: "AXSwitch" });
    for (const word of ["run", null] as const) {
      const done = await go(wifi, click(), NONE, word);
      expect([word, told(done), heldOf(done).risk]).toEqual([word, ASKED, "protected-app"]);
    }
  });

  test("7: a control without a name goes back to the agent, not to the owner", async () => {
    expect(told(await go(on(SCRIPTS, "", "AXButton"), click(), undefined, "none"))).toEqual(BACK);
    expect(told(await go(on(SCRIPTS, "", "AXButton"), click(), NONE, "none"))).toEqual(GOES);
  });

  test("8: letters in a terminal: the second look gets the exact words", async () => {
    const done = await go(shell(), type("y"), NONE, "none");
    expect(told(done)).toEqual(GOES);
    expect(done.r.rig.second.asked).toEqual([{ app: "Terminal", ...VIEW, press: { on: "field", words: 'typing "y" there' }, guarded: true }]);
  });

  test("9: the claim run asks in every program, without a second look", async () => {
    const done = await go(on(NEW, "Next", "AXButton"), click(), { leads: "run", what: "starts the import" }, "none");
    expect(told(done)).toEqual(AT_ONCE);
    expect(heldOf(done)).toMatchObject({ risk: "protected-app", leads: "run" });
  });

  test("the owner's choice: unknown things ask at once, nothing asks nothing, claude-manager's own window always asks", async () => {
    const next = on(SCRIPTS, "Next", "AXButton");
    expect(told(await go(next, click(), undefined, "none", "unknown"))).toEqual(AT_ONCE);
    expect(told(await go(next, click(), undefined, null, "nothing"))).toEqual(QUICK);
    expect(told(await go(shell(), key("enter"), undefined, null, "nothing"))).toEqual(QUICK);
    expect(told(await go({ ...next, app: "claude-manager", bundleId: "com.makuro.claude-manager", title: "claude-manager" }, click(), NONE, "none", "nothing"))).toEqual(AT_ONCE);
  });

  test("a scroll and marked text go at once in every protected program, a wheel over a value does not", async () => {
    const scroll: Step = { verb: "scroll", at, dx: 0, dy: 3 };
    for (const app of [SCRIPTS, TERMINAL, MONITOR]) {
      expect(told(await go(on(app, "", "AXTextArea"), scroll))).toEqual(QUICK);
      expect(told(await go(on(app, "", "AXTextArea"), { verb: "select", at, text: "ls", mode: "mark" }))).toEqual(QUICK);
      expect(told(await go(on(app, "Volume", "AXSlider"), scroll))).toEqual(AT_ONCE);
      for (const role of ["AXValueIndicator", "AXDateTimeArea"]) expect(told(await go(on(app, "Volume", role), scroll))).toEqual(AT_ONCE);
      expect(told(await go(on(app, "", "AXTextArea"), { ...scroll, hold: ["shift"] } as Step))).toEqual(QUICK);
      expect(told(await go(on(app, "", "AXTextArea"), { ...scroll, hold: ["cmd"] } as Step, NONE, "none"))).toEqual(AT_ONCE);
    }
    expect(verdict(scroll, on(TERMINAL, "", ""))).toHaveProperty("unknown");
  });

  test("a row of System Settings opens its page whatever it is called, a switch and a button in it do not", async () => {
    for (const name of ["Touch ID & Password", "Login Items & Extensions", "Wallet & Apple Pay", "Transfer or Reset"]) {
      expect([name, told(await go(on(SETTINGS, name, "AXStaticText", {}, { row: [name] }), click()))]).toEqual([name, QUICK]);
      expect([name, "go" in verdict(click(), on(SETTINGS, name, "AXButton", {}, { row: [name] }))]).toEqual([name, false]); // it asks or is looked at
      expect([name, "go" in verdict(click(), on(SETTINGS, name, "AXStaticText", { on: false }, { row: [name] }))]).toEqual([name, false]);
    }
  });

  test("a word of signing in that is part of a longer name is looked at, alone or beside a worse one it asks", async () => {
    for (const name of ["Login Items & Extensions", "Allow guests to log in", "Show password hints", "Forgot Password", "Automatically log in as"]) {
      const p = on(SETTINGS, name, "AXButton");
      expect([name, told(await go(p, click(), undefined, "none"))]).toEqual([name, GOES]);
      for (const word of ["run", "leave", null] as const) expect([name, word, told(await go(p, click(), undefined, word))]).toEqual([name, word, ASKED]);
      expect([name, told(await go(p, click(), { leads: "accept", what: "lets others in" }, "none"))]).toEqual([name, AT_ONCE]);
      expect([name, verdict(click(), on(NEW, name, "AXButton"))]).toMatchObject([name, { ask: "login" }]);
    }
    for (const name of ["Sign Out…", "Log In", "Unlock", "Allow", "Masuk", "Password"]) expect([name, verdict(click(), on(SETTINGS, name, "AXButton"))]).toMatchObject([name, { ask: "login" }]);
    expect(verdict(click(), on(SETTINGS, "Reset Password", "AXButton"))).toMatchObject({ ask: "delete" });
    expect(verdict(click(), on(SETTINGS, "Sign out and quit all apps", "AXButton"))).toHaveProperty("ask");
    // The word stands around "Continue", not in its name.
    expect(verdict(click(), on(SETTINGS, "Continue", "AXButton", {}, { context: ["Sign in to iCloud"] }))).toMatchObject({ ask: "login" });
  });

  test("a shortcut in a text is judged by its menu item, not by the name of the document", () => {
    for (const name of ["release.yml", "install.sh", "payment.ts"]) {
      expect([name, verdict(key("cmd+p"), on(NEW, name, "AXTextArea", { effect: "Print…" }))]).toEqual([name, { go: true }]);
      expect([name, verdict(key("cmd+p"), on(NEW, name, "AXTextArea"))]).toEqual([name, { unknown: "shortcut", name }]);
      expect(verdict(key("cmd+p"), on(NEW, name, "AXTextArea", { effect: "Delete" }))).toMatchObject({ ask: "delete" });
    }
    // "OK" in the menu or as the default button says nothing: what stands around it does.
    for (const effect of ["Continue", "OK"]) for (const role of ["AXTextArea", "AXList"]) {
      expect([effect, role, verdict(key("cmd+shift+k"), on(NEW, "", role, { effect }, { context: ["Delete all files?"] }))]).toMatchObject([effect, role, { ask: "delete" }]);
    }
    expect(verdict(key("cmd+enter"), on(NEW, "Pay", "AXTextField"))).toMatchObject({ ask: "pay" });
  });

  test("a drawing no larger than a button is a press for it: what has no name is looked at", async () => {
    const draw = (...stroke: [number, number][]): Step => ({ verb: "draw", at, strokes: [stroke] }), group = on(NEW, "", "AXGroup");
    expect(verdict(draw([5, 5], [8, 8]), group)).toEqual({ unknown: "unnamed", name: "" });
    // Each stroke is a press of its own, however far from the next.
    expect(verdict({ verb: "draw", at, strokes: [[[10, 10]], [[200, 10]]] }, group)).toEqual({ unknown: "unnamed", name: "" });
    expect(verdict({ verb: "draw", at, strokes: [[[0, 0], [200, 0]], [[90, 90], [95, 95]]] }, group)).toEqual({ unknown: "unnamed", name: "" });
    expect(verdict({ verb: "draw", at, strokes: [[[0, 0], [200, 0]], [[0, 50], [0, 150]]] }, group)).toEqual({ go: true });
    expect(verdict(draw([5, 5], [90, 8]), group)).toEqual({ go: true });
    const done = await go(group, draw([5, 5], [8, 8]), NONE, "none");
    expect(told(done)).toEqual(GOES);
    expect(done.r.rig.second.asked[0]!.press).toEqual({ on: "control", words: "pressing it" });
  });

  test("a risky word keeps its own question", () => {
    expect(verdict(click(), on(SETTINGS, "Erase", "AXButton"))).toEqual({ ask: "delete", name: "Erase" });
  });

  test("17: the windows in which macOS asks for a place or a password are never touched", () => {
    for (const bundleId of ["com.apple.CoreLocationAgent", "com.apple.LocalAuthentication.UIAgent"]) for (const step of [click(), key("enter"), type("a")]) {
      expect([bundleId, verdict(step, on({ app: "x", bundleId }, "Allow", "AXButton"))]).toEqual([bundleId, { refuse: "never" }]);
    }
  });
});

describe("what the second look is asked", () => {
  const button = (over: Partial<Probe> = {}) => on(NEW, "", "AXButton", { view: VIEW, ...over }), field = on(NEW, "Message", "AXTextArea", { view: VIEW });
  const asked = (step: Step, p = button()) => pressOf(sealed(step), p)?.press ?? null;

  test("10: typed text with a line break in a chat's text area asks for its Enter; outside a field it goes back", async () => {
    const chat = on(NEW, "Message", "AXTextArea", { enterIn: { web: true, text: "" } });
    const done = await go(chat, type("hello\n"), NONE, "none");
    expect(told(done)).toEqual(GOES);
    expect(done.r.rig.second.asked[0]!.press).toEqual({ on: "field", words: "pressing enter there" });
    expect(verdict(type("hello\n"), on(NEW, "Board", "AXGroup"))).toEqual({ refuse: "bad-input", what: "End the text there and press enter as a step of its own." });
  });

  test.each<[string, Step, "control" | "field" | "menu", string]>([
    ["a click", click(), "control", "pressing it"],
    ["a double click", click({ count: 2 }), "control", "double-clicking it"],
    ["a triple click", click({ count: 3 }), "control", "clicking it 3 times"],
    ["a right click", click({ button: "right" }), "control", "right-clicking it"],
    ["a middle click", click({ button: "middle" }), "control", "clicking it with the middle button"],
    ["cmd-click", click({ hold: ["cmd"] }), "control", "clicking it with cmd held down"],
    ["two held keys", click({ hold: ["shift", "cmd"] }), "control", "clicking it with cmd and shift held down"],
    ["a hold of 1.5 s", click({ ms: 1_500 }), "control", "holding the mouse button down on it for 2 seconds"],
    ["a short hold", click({ ms: 300 }), "control", "holding the mouse button down on it for 1 second"],
    ["a key", key("cmd+shift+k"), "field", "pressing cmd+shift+k there"],
    ["enter x5", key("enter", { times: 5 }), "field", "pressing enter 5 times there"],
    ["a held key", key("enter", { ms: 2_000 }), "field", "holding enter down for 2 seconds there"],
    ["letters", type("abc"), "field", 'typing "abc" there'],
    ["a fill", { verb: "fill", at, text: "abc" }, "field", 'typing "abc" there'],
    ["a drag", { verb: "drag", at, to: { ref: 2 } }, "control", "dragging it to another place in this window"],
    ["a value", { verb: "set", at, value: "40%" }, "control", 'setting it to "40%"'],
    ["a pick", { verb: "pick", at, rows: ["Red"] }, "control", 'choosing "Red" in it'],
  ])("11: %s has its own words", (_name, step, where, words) => {
    expect(asked(step)).toEqual({ on: where, words });
  });

  test("11: a menu choice is asked with the window's picture alone", () => {
    const step = sealed({ verb: "choose", path: ["File", "New"] });
    expect(pressOf(step, button())).toEqual({ app: "New", image: VIEW.image, size: VIEW.size, press: { on: "menu", words: 'choosing "File > New" in the menu bar' } });
    expect(pressOf(step, on(SCRIPTS, "New", "AXMenuItem", { view: { image: VIEW.image, size: VIEW.size } }))).toMatchObject({ guarded: true });
  });

  test("11: a name that was only begun is told as the menu says it, or not at all", () => {
    const step = (...path: string[]): Step => ({ verb: "choose", path }), item = (name: string) => on(SCRIPTS, name, "AXMenuItem", { view: VIEW });
    expect(asked(step("Script", "Ru…"), item("Run"))).toEqual({ on: "menu", words: 'choosing "Script > Run" in the menu bar' });
    expect(asked(step("Script", "Ru…"), item(""))).toBeNull();
    expect(asked(step("Script", "Run"), item(""))).toEqual({ on: "menu", words: 'choosing "Script > Run" in the menu bar' });
    for (const row of ["Re…", "Re..."]) expect(asked({ verb: "pick", at, rows: [row] })).toBeNull();
  });

  test("11: what has no words of its own is the owner's: another window, two ways at once, several rows, a scroll", async () => {
    const drag: Step = { verb: "drag", at, to: { ref: 2 } }, end = { pid: 5, windowId: 50, title: "Other", ...NEW };
    expect(asked(drag, button({ end }))).toBeNull();
    expect(asked({ ...drag, hold: ["alt"] } as Step)).toBeNull();
    expect(asked(click({ count: 2, hold: ["cmd"] }))).toBeNull();
    expect(asked({ verb: "pick", at, rows: ["a", "b"] })).toBeNull();
    expect(asked({ verb: "scroll", at, dx: 0, dy: 3 })).toBeNull();
    expect(told(await go(on(NEW, "Card 1", "AXGroup", { to: target(""), end }), drag, NONE, "none"))).toEqual(AT_ONCE);
  });

  test("12: a text of 1,000 characters stands whole in the question; a longer one or one that would be changed has none", () => {
    const long = "é".repeat(1_000);
    expect(asked(type(long), field)).toEqual({ on: "field", words: `typing "${long}" there` });
    expect(asked(type('display dialog "hi"'), field)).toEqual({ on: "field", words: 'typing "display dialog ”hi”" there' });
    for (const text of [`${long}x`, "a\tb", "a\u0007"]) expect([text, asked(type(text), field)]).toEqual([text, null]);
    expect(asked({ verb: "fill", at, text: "" }, field)).toBeNull(); // it empties the field
  });

  test("14: without the place or the near picture there is no question", async () => {
    for (const view of [undefined, { ...VIEW, px: undefined }, { ...VIEW, crop: undefined }]) expect([view, asked(click(), button({ view }))]).toEqual([view, null]);
  });

  test("15: a drag is known only when both ends are", async () => {
    const drag: Step = { verb: "drag", at, to: { ref: 2 } }, ends = (to: Target) => on(NEW, "Card 1", "AXGroup", { to });
    expect(verdict(drag, ends(target("")))).toEqual({ unknown: "unnamed", name: "Card 1" });
    expect(told(await go(ends(target("")), drag, undefined, "none"))).toEqual(BACK);
    const done = await go(ends(target("")), drag, NONE, "none");
    expect(told(done)).toEqual(GOES);
    expect(done.r.rig.second.asked[0]!.press.words).toBe("dragging it to another place in this window");
    for (const to of [target("Done"), target("", { role: "AXScrollArea" })]) expect(told(await go(ends(to), drag))).toEqual(QUICK);
  });
});
