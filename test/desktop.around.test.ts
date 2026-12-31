import { describe, expect, test } from "bun:test";
import { differing, judge, leansOnAround, missesField } from "../src/desktop/desktop.gate.ts";
import type { Act, Agent, Probe, Target } from "../src/desktop/desktop.types.ts";

// What is asked by its risk and not because it is unknown. The numbers are the cases of the brief (task #710).

const A: Agent = { id: "a-1", name: "Ana" };
const METER = { app: "Digital Color Meter", bundleId: "com.apple.DigitalColorMeter", title: "Digital Color Meter" };
const GRAPHER = { app: "Grapher", bundleId: "com.apple.grapher", title: "Untitled" };
const MONITOR = { app: "Activity Monitor", bundleId: "com.apple.ActivityMonitor", title: "Activity Monitor – My Processes" };
const SETTINGS = { app: "System Settings", bundleId: "com.apple.systempreferences", title: "General" };
const DISKS = { app: "Disk Utility", bundleId: "com.apple.DiskUtility", title: "Disk Utility" };
/** Where a control may send something, or where nobody knows. */
const ELSEWHERE: Partial<Probe>[] = [
  { app: "Safari", bundleId: "com.apple.Safari" }, { app: "Google Chrome", bundleId: "com.google.Chrome", category: "public.app-category.productivity" }, { app: "Mail", bundleId: "com.apple.mail" },
  { app: "Messages", bundleId: "com.apple.MobileSMS" }, { app: "Slack", bundleId: "com.tinyspeck.slackmacgap", category: "public.app-category.business" }, { app: "New", bundleId: "org.new.app" },
  { app: "FaceTime", bundleId: "com.apple.FaceTime" }, { app: "Siri", bundleId: "com.apple.siri" }, { app: "App Store", bundleId: "com.apple.AppStore" }, { app: "Find My", bundleId: "com.apple.findmy" }, { app: "iPhone Mirroring", bundleId: "com.apple.ScreenContinuity" }, { app: "", bundleId: "" },
];

const on = (program: Partial<Probe>, t: Partial<Target> = {}, over: Partial<Probe> = {}): Probe => {
  const p = { ...METER, ...program };
  return { hash: "h", spot: "p", pid: 1, ...p, target: { role: "AXButton", subrole: "", name: "", help: "", context: [p.title], secure: false, trash: false, ...t }, ...over };
};
/** "go", the risk asked, why nobody knows what it does, or the refusal. */
const said = (act: Act, p: Probe): string => {
  const v = judge(act, p, new Set(), A);
  return "go" in v ? "go" : "ask" in v ? v.ask : "unknown" in v ? v.unknown : v.refuse;
};
const click = (over: object = {}): Act => ({ verb: "click", snap: "s", at: { ref: 1 }, ...over });
const key = (keys: string, over: object = {}): Act => ({ verb: "key", snap: "s", keys, ...over });
const type = (text: string): Act => ({ verb: "type", snap: "s", text });
const fill = (text: string): Act => ({ verb: "fill", snap: "s", at: { ref: 1 }, text });
const set = (value: string): Act => ({ verb: "set", snap: "s", at: { ref: 1 }, value });
const pick = (...rows: string[]): Act => ({ verb: "pick", snap: "s", at: { ref: 1 }, rows });
const choose = (...path: string[]): Act => ({ verb: "choose", snap: "s", path });
const scroll: Act = { verb: "scroll", snap: "s", at: { ref: 1 }, dx: 0, dy: 3 };
const drag: Act = { verb: "drag", snap: "s", at: { ref: 1 }, to: { ref: 2 } };

/** Every road that presses a control or gives it a value. */
const PRESSES: [string, Act][] = [["click", click()], ["space", key("space")], ["set", set("4")], ["pick", pick("4 pixels")]];
const RISKY: Partial<Target>[] = [
  ...["Delete", "Hapus", "Send", "Kirim", "Pay", "Log in", "Quit", "Force Quit", "Confirm", "OK", "Cancel", "Trash", "Keep the changes?", "This cannot be undone."].flatMap((s) => [{ context: ["Meter", s] }, { help: s }, { row: [s] }]),
  ...["deleteButton", "trash", "btnDelete", "HTMLSendButton", "log-in", "quit_button", "quitButton", "trash-btn", "stopProcessButton"].map((id) => ({ id })),
];

describe("a control without a name", () => {
  test("1: nobody knows what it does, also in a native window with nothing risky around it", () => {
    for (const role of ["AXPopUpButton", "AXMenuButton", "AXDisclosureTriangle", "AXSlider", "AXIncrementor", "AXImage", "AXButton", "AXCheckBox"]) {
      for (const [how, act] of PRESSES) expect([role, how, said(act, on(METER, { role, context: ["Aperture Size", "R:", "38", "Loading…", METER.title] }))]).toEqual([role, how, "unnamed"]);
    }
    expect(said(click(), on(METER, {}, { where: "behind" }))).toBe("unnamed");
  });

  test("2: never goes by any road when a risky word or a question stands around it", () => {
    // A word in its help may name the risk itself.
    for (const t of RISKY) for (const [how, act] of PRESSES) {
      const verdict = judge(act, on(METER, { context: [METER.title], ...t }), new Set(), A);
      if (t.help && "ask" in verdict) continue;
      expect([t, how, verdict]).toEqual([t, how, { unknown: "unnamed", name: "" }]);
    }
    expect(said(click(), on(METER, { help: "Send" }))).toBe("send");
    expect(said(pick("Delete"), on(METER, { role: "AXPopUpButton" }))).toBe("delete");
    expect(said(key("space"), on(METER, {}, { effect: "Delete" }))).toBe("delete");
  });

  test("3: asks in a page, a browser, mail, chat and a program nobody knows", () => {
    for (const p of ELSEWHERE) for (const [how, act] of PRESSES) expect([p.app, how, said(act, on(p, { context: ["Aperture Size"] }))]).toEqual([p.app, how, "unnamed"]);
    for (const over of [{ enterIn: { web: true, text: "" } }, { owner: { pid: 2, app: "New", bundleId: "org.new.app" } }] as Partial<Probe>[]) expect(said(click(), on(METER, {}, over))).toBe("unnamed");
    expect(said(click(), on(METER, { subrole: "AXLandmarkMain" }))).toBe("unnamed");
    expect(said(click(), on(METER, { role: "AXLink" }))).toBe("unnamed");
  });

  test("4: asks in a sheet that asks something", () => {
    for (const context of [["Do you want to keep “Letter”?", "Letter"], ["Are you sure? It stays.", "Letter"], ["Simpan perubahan?"], ["Batal", "Letter"]]) expect([context, said(click(), on(METER, { context }))]).toEqual([context, "unnamed"]);
  });

  test("10: any other press asks", () => {
    const others = [click({ button: "right" }), click({ button: "middle" }), click({ count: 2 }), click({ ms: 500 }), ...["cmd", "alt", "ctrl", "shift"].map((h) => click({ hold: [h] })), key("space", { ms: 500 }), key("space", { times: 3 }), key("shift+space")];
    for (const act of others) expect([act, said(act, on(METER))]).toEqual([act, "unnamed"]);
    expect(said(drag, on(METER, {}, { to: on(METER).target }))).toBe("unnamed");
    expect(said(choose("File", "x"), on(METER, { role: "AXMenuItem" }))).toBe("unnamed");
  });

  test("no kind of its own makes it known, by click, space or letters", () => {
    // The last one is no kind of macOS: no list of kinds decides it.
    for (const role of ["AXUnknown", "AXGroup", "AXImage", "AXCanvasOfItsOwn"]) for (const program of [GRAPHER, METER]) {
      for (const act of [click(), key("space"), type("sin(x)"), key("a")]) expect([role, act, said(act, on(program, { role }))]).not.toEqual([role, act, "go"]);
    }
    // A click on a scroll area presses nothing, in every program.
    expect([said(click(), on(GRAPHER, { role: "AXScrollArea" })), said(type("a"), on(GRAPHER, { role: "AXScrollArea" }))]).toEqual(["go", "shortcut"]);
  });

  test("11: asks when it has no kind, asks something itself, or its surroundings or program are not known", () => {
    for (const t of [{ role: "" }, { role: "AXSheet" }, { role: "AXDialog" }, { role: "AXGroup", subrole: "AXApplicationDialog" }, { context: [] }, { context: [" "] }]) expect([t, said(click(), on(METER, t))]).toEqual([t, "unnamed"]);
    expect(said(click(), on({ bundleId: "" }))).toBe("unnamed");
    expect(said(click(), on(METER, { context: undefined }))).toBe("helper");
    expect(said(click(), on(METER, { secure: true }))).toBe("secure");
  });
});

describe("letters where no text field is known", () => {
  const FORMULA = "y=x";

  test("5: nobody knows what they do, also in a native program", () => {
    for (const role of ["AXGroup", "AXImage", "AXWindow", "AXScrollArea"]) for (const act of [type(FORMULA), key("a"), key("shift+a")]) expect([role, act, said(act, on(GRAPHER, { role }))]).toEqual([role, act, "shortcut"]);
  });

  test("5: a line break goes back to the agent as a step of its own; other white space changes nothing", () => {
    const at = (effect?: string) => on(GRAPHER, { role: "AXGroup" }, { effect });
    expect(judge(type(`${FORMULA}\n`), at(), new Set(), A)).toEqual({ refuse: "bad-input", what: "End the text there and press enter as a step of its own." });
    expect(said(type(`${FORMULA}\n`), at("Delete"))).toBe("delete");
    for (const text of ["a\t", " ", "del ", " del", "a b", "a b"]) expect([text, said(type(text), at())]).toEqual([text, "shortcut"]);
    expect(said(type("y=x"), on(GRAPHER, { role: "AXGroup", id: "deleteButton" }))).toBe("shortcut");
  });

  test("5: ask in a page, a browser, mail, chat and a program nobody knows", () => {
    for (const p of ELSEWHERE) for (const role of ["AXGroup", "AXImage", "AXWindow", "AXWebArea"]) for (const act of [type("e"), key("e")]) expect([p.app, role, said(act, on(p, { role, context: ["Inbox"] }))]).toEqual([p.app, role, "shortcut"]);
    expect(said(type("e"), on(GRAPHER, { role: "AXWebArea" }))).toBe("shortcut");
    expect(said(type("e"), on(GRAPHER, { role: "AXGroup" }, { enterIn: { web: true, text: "" } }))).toBe("shortcut");
  });

  test("6: a list or control that takes no text is refused, and a single key asks there", () => {
    for (const role of ["AXList", "AXOutline", "AXRow", "AXButton", "AXPopUpButton", "AXSlider"]) expect([role, said(type("abc"), on(GRAPHER, { role })), said(key("a"), on(GRAPHER, { role }))]).toEqual([role, "bad-input", "shortcut"]);
  });

  test("11: ask when the place or its surroundings are not known, and where a window asks something", () => {
    for (const t of [{ role: "" }, { role: "AXSheet" },{ role: "AXWindow", subrole: "AXDialog" }, { role: "AXGroup", context: [] }, { role: "AXGroup", context: ["Delete this?"] }]) for (const act of [type("abc"), key("a")]) expect([t, act, said(act, on(GRAPHER, t))]).toEqual([t, act, "shortcut"]);
  });

  test("a single key follows typing in a text field too, and other shortcuts ask", () => {
    const field = (over: Partial<Target> = {}) => on({ app: "Mail", bundleId: "com.apple.mail" }, { role: "AXTextField", name: "Send to", ...over });
    expect([said(key("a"), field()), said(key("a"), field({ name: "Password" })), said(key("a"), field({ secure: true }))]).toEqual(["go", "login", "secure"]);
    for (const keys of ["cmd+k", "ctrl+k", "alt+k"]) expect([keys, said(key(keys), on(GRAPHER, { role: "AXGroup" }))]).toEqual([keys, "shortcut"]);
    expect(said(key("a", { ms: 500 }), on(GRAPHER, { role: "AXGroup" }))).toBe("shortcut");
  });

  test("a text field that is still coming is waited for before letters go elsewhere", () => {
    const waits = (act: Act, p: Probe) => missesField(act, p, new Set(), A);
    expect([waits(type("abc"), on(GRAPHER, { role: "AXGroup" })), waits(type("abc"), on(GRAPHER, { role: "AXTextField" }))]).toEqual([true, false]);
  });
});

describe("Enter where no default button is known", () => {
  const CONTACTS = { app: "Contacts", bundleId: "com.apple.AddressBook", title: "Contacts" };
  const field = (over: Partial<Target> = {}): Partial<Target> => ({ role: "AXTextField", name: "Company", ...over });

  test("nobody knows in the Mac's own programs either, as a key and at the end of a text", () => {
    for (const role of ["AXUnknown", "AXGroup", "AXTextField", "AXTextArea", "AXList", "AXButton"]) expect([role, said(key("enter"), on(GRAPHER, { role }))]).toEqual([role, "enter"]);
    expect([said(key("enter"), on(CONTACTS, field())), said(type("Bali\n"), on(CONTACTS, field())), said(key("enter"), on(CONTACTS, field(), { where: "behind" }))]).toEqual(["enter", "enter", "enter"]);
  });

  test("asks with a held key, held down, and pressed several times", () => {
    for (const act of [...["cmd", "alt", "ctrl", "shift"].map((m) => key(`${m}+enter`)), key("enter", { ms: 500 }), key("enter", { times: 3 })]) for (const p of [on(GRAPHER, { role: "AXUnknown" }), on(CONTACTS, field())]) expect([act, said(act, p)]).toEqual([act, "enter"]);
  });

  test("asks when a risky word or a question stands around it, or nothing does", () => {
    for (const t of [...RISKY, { context: [] }]) expect([t, said(key("enter"), on(CONTACTS, field(t)))]).not.toEqual([t, "go"]);
    expect(said(key("enter"), on(CONTACTS, field(), { effect: "Delete" }))).toBe("delete");
  });

  test("asks when nothing known has the keyboard, or a window that asks something", () => {
    for (const t of [{ role: "" }, { role: "AXWindow" }, { role: "AXApplication" }, { role: "AXSheet" }, { role: "AXDialog" }, { role: "AXGroup", subrole: "AXSystemDialog" }]) expect([t, said(key("enter"), on(GRAPHER, t))]).toEqual([t, "enter"]);
  });

  test("asks in a page, a browser, mail, chat, Siri and every other maker's program", () => {
    for (const p of ELSEWHERE) for (const role of ["AXTextField", "AXGroup", "AXUnknown"]) {
      expect([p.app, role, said(key("enter"), on(p, { role }))]).toEqual([p.app, role, "enter"]);
      expect([p.app, role, said(type("abc\n"), on(p, { role }))]).toEqual([p.app, role, role === "AXTextField" ? "enter" : "bad-input"]);
    }
    expect(said(key("enter"), on(GRAPHER, { role: "AXGroup" }, { web: true }))).toBe("enter");
    for (const p of [SETTINGS, { app: "Terminal", bundleId: "com.apple.Terminal" }]) for (const act of [key("enter"), key("space"), click()]) expect([p.app, said(act, on(p, { role: "AXUnknown" }))]).toEqual([p.app, "protected-app"]);
  });

  test("the windows in which macOS itself asks for something never go", () => {
    for (const bundleId of ["com.apple.CoreLocationAgent", "com.apple.UserNotificationCenter", "com.apple.SecurityAgent", "com.apple.coreservices.uiagent", "com.apple.BluetoothUIServer", "com.apple.LocalAuthentication.UIAgent"]) {
      const goes = (act: Act, role: string) => said(act, on({ app: "x", bundleId }, { role, context: ["Maps"] })) === "go";
      for (const role of ["AXUnknown", "AXGroup", "AXButton"]) for (const act of [key("enter"), key("space"), click()]) expect([bundleId, role, act, goes(act, role)]).toEqual([bundleId, role, act, false]);
      expect([bundleId, goes(key("enter"), "AXTextField")]).toEqual([bundleId, false]);
    }
  });
});

describe("a program that is not Apple's", () => {
  const BLENDER = { app: "Blender", bundleId: "org.blenderfoundation.blender", title: "Untitled", category: "public.app-category.graphics-design" };
  /** A click on a control without a name, and letters into the drawn window. */
  const both = (program: Partial<Probe>, t: Partial<Target> = {}, over: Partial<Probe> = {}) => [click(), type("abc"), key("g")].map((act) => said(act, on(program, { role: "AXImage", ...t }, over)));
  const ASKED = ["unnamed", "shortcut", "shortcut"];

  test("asks whatever it says of itself, also with harmless words around", () => {
    for (const category of ["finance", "shopping", "utilities", "graphics-design", "business"].map((c) => `public.app-category.${c}`)) for (const [app, bundleId] of [["Shop", "com.maker.shop"], ["Draw", "com.maker.draw"], ["Blender", BLENDER.bundleId], ["Apples", "com.applemaker.x"]] as const) {
      for (const role of ["AXButton", "AXImage", "AXGroup"]) expect([category, app, role, both({ app, bundleId, category }, { role, context: ["Aperture Size"] })]).toEqual([category, app, role, role === "AXButton" ? ["unnamed", "bad-input", "shortcut"] : ASKED]);
      expect(said(type("y=x"), on({ app, bundleId, category }, { role: "AXGroup" }))).toBe("shortcut");
    }
    for (const category of [undefined, ""]) expect(both({ ...BLENDER, category })).toEqual(ASKED);
  });

  test("one of Apple's programs is judged as any other, and so is a page within it", () => {
    expect([both(METER), both(METER, {}, { web: true })]).toEqual([ASKED, ASKED]);
  });

  test("the new field is read strictly, and two looks at one target do not differ", () => {
    for (const web of [false, "yes", 1, null]) expect(both(BLENDER, {}, { web } as object)).toEqual(["helper", "helper", "helper"]);
    const probe = () => on(BLENDER, {}, { web: true });
    expect(differing(probe(), probe())).toEqual(["nothing"]);
    expect(differing(probe(), on(BLENDER))).toEqual(["web"]);
  });
});

describe("what ends a program or process", () => {
  test("7: looking around in Activity Monitor goes", () => {
    const row: Partial<Target> = { role: "AXRow", row: ["Safari", "12"], context: ["Safari", "12"] }, search: Partial<Target> = { role: "AXTextField", subrole: "AXSearchField", name: "検索" };
    // The tabs come as radio buttons that say whether they are on.
    const steps: [Act, Partial<Target>, Partial<Probe>?][] = [
      [click(), { role: "AXRadioButton", name: "Memory" }, { on: false }], [click(), { role: "AXRadioButton", name: "メモリ" }, { on: false }], [click(), row], [click(), { subrole: "AXSortButton", name: "% CPU" }], [click(), { subrole: "AXSortButton", name: "プロセス名" }],
      [scroll, { role: "AXOutline" }], [scroll, row], [click(), search], [type("safari"), search], [fill("safari"), search], [key("s"), search],
    ];
    for (const [act, t, over] of steps) expect([t.name, act.verb, said(act, on(MONITOR, t, over))]).toEqual([t.name, act.verb, "go"]);
    // Only there: elsewhere such a control may be a setting.
    for (const t of [{ role: "AXRadioButton", name: "Memory" }, { subrole: "AXSortButton", name: "Name" }]) expect([t, said(click(), on(DISKS, t))]).toEqual([t, "protected-app"]);
  });

  test("7: everything else in Activity Monitor asks, in every language", () => {
    const steps: [Act, Partial<Target>, Partial<Probe>?][] = [
      ...["Quit", "Force Quit", "Sofort beenden", "強制終了", "Stop", "Sample Process", ""].flatMap((name): [Act, Partial<Target>][] => [[click(), { name }], [key("space"), { name }]]),
      [click(), { name: "", context: ["CPU", "Memory"] }], [key("enter"), { role: "AXSheet" }], [key("enter"), { role: "AXSheet" }, { effect: "強制終了" }], [click({ count: 2 }), { role: "AXRow", row: ["Safari"] }],
      [choose("View", "Columns"), { role: "AXMenuItem", name: "Columns" }], [type("x"), { role: "AXTextField" }], [type("safari\n"), { role: "AXTextField", subrole: "AXSearchField" }], [type("x"), { role: "AXGroup" }],
    ];
    for (const [act, t, over] of steps) expect([t, act.verb, said(act, on(MONITOR, t, over))]).toEqual([t, act.verb, "protected-app"]);
  });

  test("7: ending asks, by button, menu item and shortcut, in every program", () => {
    for (const program of [MONITOR, METER, { app: "Figma", bundleId: "com.figma.Desktop" }]) {
      for (const name of ["Quit", "Force Quit", "Quit Process", "Force Quit Safari…", "Kill process", "Terminate", "End task", "Paksa Keluar", "Paksa Berhenti", "Akhiri Proses", "Hentikan aplikasi"]) {
        for (const act of [click(), key("space")]) expect([name, act.verb, said(act, on(program, { name }))]).toEqual([name, act.verb, "protected-app"]);
        expect([name, said(choose("View", name), on(program, { role: "AXMenuItem", name }))]).toEqual([name, "protected-app"]);
        expect([name, said(key("cmd+k"), on(program, { role: "AXOutline" }, { effect: name }))]).toEqual([name, "protected-app"]);
        expect([name, said(key("enter"), on(program, { role: "AXSheet" }, { effect: name }))]).toEqual([name, "protected-app"]);
      }
      for (const effect of [undefined, "Quit Process", "Quit and Keep Windows"]) expect([effect, said(key("cmd+opt+q"), on(program, { role: "AXOutline" }, { effect }))]).toEqual([effect, "protected-app"]);
      expect(said(click(), on(program, { name: "OK", context: ["Do you want to quit this process?"] }))).toBe("protected-app");
    }
    expect(judge(click(), on(MONITOR, { name: "Quit" }), new Set(), A)).toEqual({ ask: "protected-app", name: "Quit" });
  });

  test("a bare Stop goes, unless its help, id or effect says that it stops a program or process", () => {
    const clock = { app: "Clock", bundleId: "com.apple.clock", title: "Clock" };
    for (const program of [clock, { app: "Blender", bundleId: "org.blenderfoundation.blender" }]) for (const name of ["Stop", "Berhenti", "Hentikan"]) for (const act of [click(), key("space")]) {
      for (const t of [{}, { help: "Stop the stopwatch" }, { id: "stopButton" }]) expect([name, t, said(act, on(program, { name, ...t }))]).toEqual([name, t, "go"]);
      for (const t of [{ help: "Quit the selected process" }, { help: "Force a process to quit" }, { id: "stopProcess" }, { id: "stopProcessButton" }, { id: "quit-app" }]) expect([name, t, said(act, on(program, { name, ...t }))]).toEqual([name, t, "protected-app"]);
    }
    expect(said(key("enter"), on(clock, { role: "AXSheet" }, { effect: "Stop process" }))).toBe("protected-app");
    expect(said(click(), on(clock, { name: "Force Quit" }))).toBe("protected-app");
  });

  test("7: a program's own quit and other stops go", () => {
    for (const name of ["Quit Safari", "Quit App Store", "Stop Recording", "Stopwatch"]) expect([name, said(click(), on(METER, { role: "AXMenuItem", name }))]).toEqual([name, "go"]);
  });
});

describe("8: System Settings and Disk Utility", () => {
  const PLACES = [SETTINGS, DISKS];
  const row: Partial<Target> = { role: "AXRow", name: "General", row: ["General"], context: ["General"] };
  const search: Partial<Target> = { role: "AXTextField", subrole: "AXSearchField" };

  test("looking around goes", () => {
    const steps: [Act, Partial<Target>][] = [
      [click(), row], [click(), { ...row, name: "" }], [click(), { role: "AXStaticText", name: "General", row: ["General"] }], [click(), { role: "AXTab", name: "Hardware" }], [click(), { role: "AXRadioButton", subrole: "AXTabButton", name: "Hardware" }],
      [scroll, { role: "AXScrollArea" }], [scroll, row], [type("sound"), search], [fill("sound"), search], [key("s"), search], [fill("sound"), { role: "AXTextField", name: "Search" }],
      [click(), search], [click(), { role: "AXTextField", name: "Search" }],
    ];
    for (const place of PLACES) for (const [act, t] of steps) expect([place.app, act, t, said(act, on(place, t))]).toEqual([place.app, act, t, "go"]);
  });

  test("everything else asks or is looked at", () => {
    const steps: [Act, Partial<Target>, Partial<Probe>?][] = [
      [click(), { role: "AXCheckBox", name: "Wi-Fi" }, { on: true }], [click(), { role: "AXCheckBox" }, { on: false }], [click(), { role: "AXSwitch", name: "Wi-Fi" }], [click(), row, { on: true }], [click(), row, { on: null }],
      ...["First Aid", "Details…", ""].map((name): [Act, Partial<Target>] => [click(), { name }]), [click(), { role: "AXPopUpButton" }], [click(), { role: "AXSlider" }], [scroll, { role: "AXSlider" }], [set("4"), { role: "AXSlider" }],
      [click(), { role: "AXMenuItem", name: "Show All" }], [choose("View", "Show All"), { role: "AXMenuItem", name: "Show All" }], [click(), { role: "AXRadioButton", name: "Dark" }], [click(), { role: "AXStaticText", name: "Dark" }],
      [key("enter"), search], [type("sound\n"), search], [type("x"), { role: "AXTextField", name: "Network name" }], [type("x"), { role: "AXGroup" }], [key("space"), row], [key("x"), row], [pick("General"), { role: "AXOutline" }],
      [click(), { role: "AXTextField", name: "Network name" }], [click({ button: "right" }), search], [click({ count: 2 }), row], [click({ button: "right" }), row], [click({ hold: ["cmd"] }), row], [click({ ms: 500 }), row], [drag, row, { to: on(SETTINGS, row).target }],
      [click(), row, { owner: { pid: 2, app: "Terminal", bundleId: "com.apple.Terminal" } }], [click(), row, { title: "claude-manager" }], [click(), { ...row, role: "" }], [scroll, { role: "" }],
    ];
    for (const place of PLACES) for (const [act, t, over] of steps) expect([place.app, act, t, said(act, on(place, t, over))]).toEqual([place.app, act, t, "protected-app"]);
    for (const place of PLACES) expect(judge(click(), on(place, { name: "Erase" }), new Set(), A)).toEqual({ ask: "delete", name: "Erase" });
  });

  test("a risky word on a row (its page only opens), a password field and a program known only by its name keep their rules", () => {
    expect(said(click(), on(SETTINGS, { ...row, name: "Sign in, with your Apple Account" }))).toBe("go");
    expect(said(type("x"), on(SETTINGS, { ...search, secure: true }))).toBe("secure");
    expect(said(click(), on({ ...SETTINGS, bundleId: "x" }, row))).toBe("protected-app");
  });
});

test("9: in programs that run commands only a scroll goes by the rules alone, password managers are refused", () => {
  const row = { role: "AXRow", name: "General", row: ["General"] };
  const asked = [["Terminal", "com.apple.Terminal"], ["iTerm2", "com.googlecode.iterm2"], ["Code", "com.microsoft.VSCode"], ["Script Editor", "com.apple.ScriptEditor2"], ["Automator", "com.apple.Automator"], ["Shortcuts", "com.apple.shortcuts"], ["Installer", "com.apple.installer"], ["claude-manager", "com.makuro.claude-manager"]] as const;
  const steps: [Act, Partial<Target>][] = [[click(), row], [click(), {}], [scroll, { role: "AXSlider" }], [type("ls"), { role: "AXGroup" }], [key("a"), { role: "AXTextField", subrole: "AXSearchField" }], [type("ls"), { role: "AXTextField", subrole: "AXSearchField" }]];
  for (const [app, bundleId] of asked) for (const [act, t] of steps) expect([app, act, said(act, on({ app, bundleId }, t))]).toEqual([app, act, "protected-app"]);
  for (const [app, bundleId] of asked) expect([app, said(scroll, on({ app, bundleId }, row))]).toEqual([app, app === "claude-manager" ? "protected-app" : "go"]);
  for (const bundleId of ["com.1password.1password", "com.apple.Passwords", "com.apple.UserNotificationCenter"]) for (const [act, t] of steps) expect([bundleId, act, said(act, on({ app: "x", bundleId }, t))]).toEqual([bundleId, act, "never"]);
});
