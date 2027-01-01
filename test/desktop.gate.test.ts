import { describe, expect, test } from "bun:test";
import { askKey, badInput, badSteps, CLIPBOARD_BEHIND, detailOf, differing, judge, leansOnAround, missesField, nameOf, neverApp, parseKeys, protectedApp, tooLong } from "../src/desktop/desktop.gate.ts";
import type { Act, Agent, Probe, Step, Target } from "../src/desktop/desktop.types.ts";
import { DESKTOP_NAME } from "../src/desktop/desktop.name.ts";

const A: Agent = { id: "a-1", name: "Ana" };
const target = (over: Partial<Target> = {}): Target => ({ role: "AXButton", subrole: "", name: "", help: "", context: [], secure: false, trash: false, ...over });
const probe = (t: Partial<Target> = {}, over: Partial<Probe> = {}): Probe => ({ hash: "h1", spot: "p1", pid: 1, app: "Mail", bundleId: "com.apple.mail", title: "Inbox", target: target(t), ...over });
const click: Act = { verb: "click", snap: "s1", at: { ref: 1 } };
const type = (text: string): Act => ({ verb: "type", snap: "s1", text });
const key = (keys: string): Act => ({ verb: "key", snap: "s1", keys });
const run = (act: Act, p: Probe, yes = new Set<string>()) => judge(act, p, yes, A);
const go = { go: true } as const;

describe("risky words", () => {
  test.each([
    ["Send", "send"], ["Kirim", "send"], ["Dikirim", "send"], ["Pay now", "pay"], ["Bayar", "pay"], ["Berlangganan", "pay"], ["Donate", "pay"],
    ["Hapus akun", "delete"], ["Menghapus", "delete"], ["Move to Trash", "delete"], ["Atur ulang", "delete"],
    ["Balas", "send"], ["Bagikan", "send"], ["Reply", "send"], ["Publish", "publish"], ["Deploy", "publish"], ["Tayangkan", "publish"],
    ["Tanda tangan", "sign"], ["Setuju", "sign"], ["I accept", "sign"], ["Install", "install"], ["Perbarui", "install"], ["Copot", "install"],
    ["Sign in", "login"], ["Log in", "login"], ["Kata sandi", "login"], ["Izinkan", "login"], ["Unlock", "login"], ["Confirm", "send"],
  ] as const)("%s asks %s", (name, risk) => {
    expect(run(click, probe({ name }))).toEqual({ ask: risk, name });
  });

  test("whole words only", () => {
    for (const name of ["Sender settings", "Payload", "Signals", "Installed apps"]) expect(run(click, probe({ name }))).toEqual(go);
  });

  test("several words: pay before delete before send", () => {
    expect(run(click, probe({ name: "Send and pay" }))).toMatchObject({ ask: "pay" });
    expect(run(click, probe({ name: "Send", help: "Delete after" }))).toMatchObject({ ask: "delete" });
  });

  test("help text counts; context only for vague buttons", () => {
    expect(run(click, probe({ name: "Arrow", help: "Send message" }))).toMatchObject({ ask: "send" });
    expect(run(click, probe({ name: "OK", context: ["Delete 3 files?"] }))).toEqual({ ask: "delete", name: "OK" });
    expect(run(click, probe({ name: "Lanjutkan", context: ["Hapus semua?"] }))).toMatchObject({ ask: "delete" });
    expect(run(click, probe({ name: "OK", context: ["Saved"] }))).toEqual(go);
    expect(run(click, probe({ name: "Cancel", context: ["Delete 3 files?"] }))).toEqual(go);
  });
});

describe("a menu item that only opens a window", () => {
  const item = (name: string, over: Partial<Target> = {}) => probe({ name, role: "AXMenuItem", ...over });
  const choose = (path: string): Act => ({ verb: "choose", snap: "s1", path: path.split(" > ") });
  const menu = (path: string, real = path.split(" > ").at(-1)!) => run(choose(path), item(real));

  test("its words for replacing do not count, by menu or by a click", () => {
    for (const path of ["Edit > Find > Find and Replace…", "Edit > Find > Find and Replace...", "Edit > Replace… ", "Edit > Ganti…", "Edit > Ganti semua…", "File > Timpa…"]) expect([path, menu(path)]).toEqual([path, go]);
    for (const name of ["Replace…", "Replace...", "Replace… ", "Ganti…", "Ganti semua…", "Timpa…"]) expect([name, run(click, item(name))]).toEqual([name, go]);
    expect(run(click, item("Find and Replace…", { help: "Replace text" }))).toEqual(go);
  });

  test("without the dots, on a button and for every other word it asks as before", () => {
    expect(menu("Edit > Replace All")).toEqual({ ask: "delete", name: "Replace All" });
    expect(run(click, item("Replace All"))).toMatchObject({ ask: "delete" });
    expect(run(click, probe({ name: "Replace…" }))).toMatchObject({ ask: "delete" });
    expect(run(click, probe({ name: "Overwrite" }))).toMatchObject({ ask: "delete" });
    expect(menu("File > Delete Account…")).toMatchObject({ ask: "delete" });
    expect(menu("Message > Send…")).toMatchObject({ ask: "send" });
    expect(menu("File > Replace and Delete…")).toMatchObject({ ask: "delete" });
    expect(menu("File > Replace and Send…")).toMatchObject({ ask: "send" });
    expect(run({ ...click, hold: ["alt"] } as Act, item("Replace…"))).toMatchObject({ ask: "delete" }); // alt may turn it into another item
  });

  test("dots in the path alone prove nothing: they also mean how a name begins", () => {
    expect(menu("Edit > Replace…", "Replace All")).toMatchObject({ ask: "delete" });
    expect(menu("Edit > Replace…", "")).toMatchObject({ ask: "delete" }); // a menu filled only once it opens: the name is not known yet
  });
});

describe("what is around the target", () => {
  const leans = (act: Act, p: Probe, yes = new Set<string>()) => leansOnAround(act, p, yes, A);

  test("a verdict leans on it after a Yes, and for a vague name, risky or not", () => {
    const send = probe({ name: "Send" });
    expect(leans(click, send)).toBe(false);
    expect(leans(click, send, new Set([askKey(A, click, send)]))).toBe(true);
    expect(leans(click, probe({ name: "OK", context: ["Close tab"] }))).toBe(true);
    expect(leans(click, probe({ name: "OK" }))).toBe(true); // a risky text may come
    expect(leans(key("enter"), probe({ role: "AXTextField" }, { effect: "OK" }))).toBe(true); // the default button
    expect(leans(click, probe({ name: "Reload", context: ["Pay 200"] }))).toBe(false);
    expect(leans(type("Rina"), probe({ role: "AXTextField", name: "OK" }))).toBe(false); // its name presses nothing
    expect(leans({ verb: "drag", snap: "s", at: { ref: 1 }, to: { ref: 2 } }, probe({ name: "a" }, { to: target({ name: "OK" }) }))).toBe(true);
    expect(leans(click, {} as Probe)).toBe(true);
  });

  test("a Yes for a drag covers only the end he saw, with the texts around it", () => {
    const drag: Act = { verb: "drag", snap: "s", at: { ref: 1 }, to: { ref: 2 } };
    const into = (account: string) => probe({ name: "Send" }, { to: target({ name: "Work", context: [account] }) });
    const yes = new Set([askKey(A, drag, into("A"))]);
    expect(run(drag, into("A"), yes)).toEqual(go);
    expect(run(drag, into("B"), yes)).toMatchObject({ ask: "send" });
  });

  test("a row that cannot be read is refused", () => {
    expect(run(click, probe({ name: "Open", row: [1] as unknown as string[] }))).toEqual({ refuse: "helper" });
  });

  test("only the names of what differs, never what it holds", () => {
    const a = probe({ name: "OK", context: ["Close tab"] }, { crop: "A", to: target({ name: "x" }) });
    expect(differing(a, { ...a, hash: "h2", title: "Other", crop: "B", target: { ...a.target, context: ["Pay 200"] }, to: target({ name: "y" }) })).toEqual(["title", "target.context", "to.name"]);
    expect(differing(a, { ...a, enterIn: { web: false, text: "secret" } })).toEqual(["enterIn"]);
    expect(differing(a, { ...a, hash: "h2" })).toEqual(["place"]);
    expect(differing(a, { ...a, around: "x" })).toEqual(["nothing"]);
  });
});

describe("what a hand does", () => {
  const at = { verb: "click", snap: "s1", at: { ref: 1 } } as const;
  const scroll = { verb: "scroll", snap: "s1", at: { ref: 1 } } as const;
  const drag = { verb: "drag", snap: "s1", at: { ref: 1 }, to: { ref: 2 } } as const;
  const field = probe({ role: "AXTextField", name: "Send" });

  test("ctrl-click is judged and told like a right click", () => {
    const ctrl: Act = { ...at, hold: ["ctrl"] }, right: Act = { ...at, button: "right" };
    for (const p of [probe({ name: "Delete" }), probe({ role: "AXTextField", name: "Delete" })]) {
      expect(run(ctrl, p)).toEqual(run(right, p));
      expect(run(ctrl, p)).toEqual({ ask: "delete", name: "Delete" });
    }
    expect(detailOf(ctrl, probe({ name: "Delete" }))).toEqual({ kind: "keys", text: "ctrl+click" });
    const calculator = probe({ name: "AC" }, { bundleId: "com.apple.calculator", app: "Calculator" });
    expect(run(at, calculator)).toEqual(go);
    expect(run(ctrl, calculator)).toEqual(run(right, calculator));
  });

  test("triple, middle and press and hold go by the element's words; in a text field middle and hold do", () => {
    for (const act of [{ ...at, count: 3 }, { ...at, button: "middle" }, { ...at, ms: 2000 }] as Act[]) expect(run(act, probe({ name: "Send" }))).toEqual({ ask: "send", name: "Send" });
    expect(run(at, field)).toEqual(go);
    expect(run({ ...at, count: 3 }, field)).toEqual(go);
    expect(run({ ...at, button: "middle" }, field)).toEqual({ ask: "send", name: "Send" });
    expect(run({ ...at, ms: 2000 }, field)).toEqual({ ask: "send", name: "Send" });
  });

  test("the question says what kind of click, how often and how long", () => {
    const p = probe({ name: "Send" });
    for (const [act, text] of [
      [{ ...at, count: 3 }, "triple click"], [{ ...at, button: "middle" }, "middle click"], [{ ...at, ms: 2000 }, "click, 2 s"],
      [{ ...at, count: 3, hold: ["shift"] }, "shift+triple click"], [{ ...key("delete"), times: 5 }, "delete ×5"], [{ ...key("space"), ms: 2000 }, "space, 2 s"],
      [{ ...key("cmd+s"), times: 3 }, "cmd+s ×3"],
    ] as [Act, string][]) expect(detailOf(act, p)).toEqual({ kind: "keys", text });
    expect(detailOf({ ...drag, pauseMs: 500 }, probe({ name: "a" }, { to: target({ name: "Work" }) }))).toEqual({ kind: "to", text: "Work" });
  });

  test("a yes for one act covers no other", () => {
    const p = probe({ name: "Delete" });
    const acts = [
      key("delete"), { ...key("delete"), times: 5 }, { ...key("delete"), times: 6 }, { ...key("delete"), ms: 2000 }, { ...key("delete"), ms: 3000 },
      at, { ...at, ms: 2000 }, { ...at, count: 3 }, { ...at, button: "middle" }, { ...at, hold: ["ctrl"] },
      drag, { ...drag, pauseMs: 500 },
      { ...scroll, dx: 0, dy: 1 }, { ...scroll, edge: "top" }, { ...scroll, edge: "bottom" }, { ...scroll, until: { name: "a" } }, { ...scroll, until: { name: "b" } }, { ...scroll, edge: "top", hold: ["cmd"] },
    ] as Act[];
    expect(new Set(acts.map((a) => askKey(A, a, p))).size).toBe(acts.length);
    const yes = new Set([askKey(A, key("delete"), p)]);
    expect(run(key("delete"), p, yes)).toEqual(go);
    expect(run({ ...key("delete"), times: 5 } as Act, p, yes)).toMatchObject({ ask: "delete" });
  });

  test("scrolling goes without a question, whatever is held", () => {
    for (const more of [{ edge: "bottom", hold: ["ctrl"] }, { until: { name: "Delete" }, hold: ["cmd"] }, { dx: 0, dy: 9, hold: ["shift", "alt"] }])
      expect(run({ ...scroll, ...more } as Act, probe({ name: "Delete" }))).toEqual(go);
  });

  test("what a call may hold", () => {
    for (const bad of [
      { ...at, count: 4 }, { ...at, button: "middle", count: 2 }, { ...at, button: "right", count: 3 }, { ...at, button: "right", ms: 500 }, { ...at, count: 2, ms: 500 }, { ...at, ms: 10_001 },
      { ...at, button: "middle", hold: ["cmd"] }, { ...drag, pauseMs: 0 }, { ...drag, pauseMs: 5001 }, { ...key("a"), times: 1 }, { ...key("a"), times: 2.5 }, { ...key("a"), ms: 99 },
      { ...key("a"), times: 2, ms: 500 }, { ...key("a"), hold: ["cmd"] }, scroll, { ...scroll, dx: 0, dy: 1, edge: "top" }, { ...scroll, edge: "top", until: { name: "a" } },
      { ...scroll, edge: "middle" }, { ...scroll, until: { name: "" } }, { ...scroll, until: "a" },
    ]) expect([bad, typeof badInput(bad)]).toEqual([bad, "string"]);
  });
});

describe("refusals and protected windows", () => {
  test("a password field", () => {
    expect(run(type("x"), probe({ role: "AXTextField", secure: true }))).toEqual({ refuse: "secure" });
  });

  test.each([
    { app: "SecurityAgent", bundleId: "com.apple.SecurityAgent" },
    { app: "UserNotificationCenter", bundleId: "com.apple.UserNotificationCenter" },
    { app: "claude-manager", bundleId: "com.makuro.claude-manager.desktop" },
    { app: "Google Chrome", bundleId: "com.google.Chrome", title: `${DESKTOP_NAME} (mouse & keyboard) - claude-manager` },
    { app: "Safari", bundleId: "com.apple.Safari", title: `${DESKTOP_NAME} (mouse dan keyboard) - claude-manager` },
  ])("never: $app", (over) => {
    expect(run(click, probe({ name: "Allow" }, over))).toEqual({ refuse: "never" });
  });

  test.each([
    ["Terminal", "com.apple.Terminal"], ["Installer", "com.apple.installer"], ["Code", "com.microsoft.VSCode"],
  ])("%s: clicking and typing need a witness, a scroll does not", (app, bundleId) => {
    const p = probe({ role: "AXTextArea", name: "Body" }, { app, bundleId });
    for (const act of [click, type("ls")]) expect(run(act, p)).toEqual({ unknown: "protected-app", name: "Body" });
    expect(run({ verb: "scroll", snap: "s1", at: { ref: 1 }, dx: 0, dy: 3 }, p)).toEqual({ go: true });
  });

  test("a claude-manager window asks", () => {
    expect(run(click, probe({ name: "Body" }, { app: "Safari", bundleId: "com.apple.Safari", title: "Tasks - claude-manager" }))).toMatchObject({ ask: "protected-app" });
  });

  test("drag to the Trash", () => {
    const drag: Act = { verb: "drag", snap: "s1", at: { ref: 1 }, to: { ref: 2 } };
    expect(run(drag, probe({ name: "a.txt", role: "AXRow" }, { to: target({ name: "Bin", trash: true }) }))).toEqual({ ask: "delete", name: "a.txt" });
    expect(run(drag, probe({ name: "a.txt", role: "AXRow" }, { to: target({ name: "Folder" }) }))).toEqual(go);
  });
});

describe("yes keys", () => {
  const p = probe({ name: "Send" });
  const yes = new Set([askKey(A, click, p)]);

  test("the same target goes", () => {
    expect(run(click, p, yes)).toEqual(go);
  });

  test("another agent, app, role, name, context, button or text asks again", () => {
    expect(judge(click, p, yes, { id: "b-2", name: "Ben" })).toMatchObject({ ask: "send" });
    expect(run(click, probe({ name: "Send" }, { bundleId: "com.other.app" }), yes)).toMatchObject({ ask: "send" });
    expect(run(click, probe({ name: "Send", role: "AXMenuItem" }), yes)).toMatchObject({ ask: "send" });
    expect(run(click, probe({ name: "Send all" }), yes)).toMatchObject({ ask: "send" });
    expect(run(click, probe({ name: "Send", context: ["to everyone"] }), yes)).toMatchObject({ ask: "send" });
    expect(run({ ...click, button: "right" } as Act, p, yes)).toMatchObject({ ask: "send" });
    const term = probe({ role: "AXTextArea", name: "Body" }, { bundleId: "com.apple.Terminal" });
    const typed = new Set([askKey(A, type("ls"), term)]);
    expect(run(type("ls"), term, typed)).toEqual(go);
    expect(run(type("rm -rf x"), term, typed)).toMatchObject({ unknown: "protected-app" });
    expect(run(type("ls\n"), term, typed)).toMatchObject({ ask: "protected-app" });
  });

  test("two unnamed buttons do not share a yes", () => {
    const one = probe({}, { spot: "one" });
    expect(run(click, probe({}, { spot: "two" }), new Set([askKey(A, click, one)]))).toMatchObject({ unknown: "unnamed" });
  });

  test("a yes for an unnamed button holds in a new look", () => {
    const asked = probe({}, { hash: "look-1" });
    expect(run(click, probe({}, { hash: "look-2" }), new Set([askKey(A, click, asked)]))).toEqual(go);
  });

  test("two buttons with one name at two places do not share a yes", () => {
    const one = probe({ name: "Pay" }, { spot: "left" });
    const yesOne = new Set([askKey(A, click, one)]);
    expect(run(click, probe({ name: "Pay" }, { spot: "right" }), yesOne)).toMatchObject({ ask: "pay" });
    expect(run(click, probe({ name: "Pay" }, { spot: "left", hash: "new" }), yesOne)).toEqual(go);
  });

  test("a yes never opens a password field or a never window", () => {
    const secure = probe({ secure: true });
    expect(run(click, secure, new Set([askKey(A, click, secure)]))).toEqual({ refuse: "secure" });
    const never = probe({}, { bundleId: "com.apple.SecurityAgent" });
    expect(run(click, never, new Set([askKey(A, click, never)]))).toEqual({ refuse: "never" });
  });
});

describe("Enter and shortcuts", () => {
  const textEdit = { app: "TextEdit", bundleId: "com.apple.TextEdit" };

  test("Enter is judged by the default button, else by where it is", () => {
    expect(run(key("enter"), probe({ role: "AXWindow" }, { effect: "Delete" }))).toEqual({ ask: "delete", name: "Delete" });
    expect(run(key("return"), probe({ role: "AXWindow", context: ["Delete it?"] }, { effect: "OK" }))).toMatchObject({ ask: "delete" });
    expect(run(key("enter"), probe({ role: "AXTextArea" }, textEdit))).toEqual(go);
    expect(run(key("enter"), probe({ role: "AXTextField", subrole: "AXSearchField" }))).toEqual(go);
    expect(run(key("enter"), probe({ role: "AXTextArea" }))).toEqual({ unknown: "enter", name: "" });
    expect(run(key("cmd+enter"), probe({ role: "AXTextArea" }, textEdit))).toMatchObject({ unknown: "enter" });
  });

  test("a newline in typed text is Enter", () => {
    expect(run(type("hi\n"), probe({ role: "AXTextArea" }))).toMatchObject({ unknown: "enter" });
    expect(run(type("hi\n"), probe({ role: "AXTextArea" }, textEdit))).toEqual(go);
    expect(run(type("hi\r"), probe({ role: "AXTextArea" }, { effect: "Send" }))).toMatchObject({ ask: "send" });
    expect(run(type("hi"), probe({ role: "AXTextArea" }))).toEqual(go);
  });

  test("shortcuts go, ask by their menu command, or ask as unknown", () => {
    const p = probe({ role: "AXWindow" });
    for (const k of ["tab", "esc", "up", "shift+left", "pagedown","cmd+c", "cmd+a", "cmd+f"]) expect(run(key(k), p)).toEqual(go);
    expect(run(key("cmd+q"), probe({}, { effect: null }))).toEqual({ unknown: "shortcut", name: "" });
    expect(run(key("cmd+backspace"), p)).toMatchObject({ unknown: "shortcut" });
    expect(run(key("space"), p)).toMatchObject({ unknown: "shortcut" });
    expect(run(key("cmd+shift+d"), probe({}, { effect: "Send" }))).toEqual({ ask: "send", name: "Send" });
    expect(run(key("cmd+n"), probe({}, { effect: "New Message" }))).toEqual(go);
  });
});

describe("the space bar", () => {
  const space = key("space");
  const shortcut = { unknown: "shortcut" } as const;
  const unnamed = { unknown: "unnamed", name: "" } as const;

  test.each<[string, Partial<Target>, object]>([
    ["a text field", { role: "AXTextField", name: "Message" }, go],
    ["a text field with a risky name", { role: "AXTextField", name: "Send to" }, go],
    ["a password field", { role: "AXTextField", secure: true }, { refuse: "secure" }],
    ["a harmless button", { name: "Play" }, go],
    ["Send", { name: "Send" }, { ask: "send", name: "Send" }],
    ["Delete", { name: "Delete" }, { ask: "delete", name: "Delete" }],
    ["OK in a question about deleting", { name: "OK", context: ["Delete this file?"] }, { ask: "delete", name: "OK" }],
    ["a named group", { role: "AXGroup", name: "Talk" }, go],
    ["a window", { role: "AXWindow", name: "Untitled" }, shortcut],
    ["an application", { role: "AXApplication", name: "Mail" }, shortcut],
    ["a sheet", { role: "AXSheet" }, shortcut],
    ["a web dialog", { role: "AXGroup", subrole: "AXApplicationDialog", name: "Settings" }, shortcut],
    ["an empty role", { role: "" }, shortcut],
    ["an unknown role", { role: "AXUnknown" }, shortcut],
    ["an unnamed button", {}, unnamed],
    ["an unnamed checkbox", { role: "AXCheckBox" }, unnamed],
    ["an unnamed table", { role: "AXTable" }, go],
    ["an unnamed list", { role: "AXList" }, go],
    ["an unnamed outline", { role: "AXOutline" }, go],
    ["an unnamed row", { role: "AXRow" }, go],
    ["an unnamed scroll area", { role: "AXScrollArea" }, go],
    ["an unnamed web area", { role: "AXWebArea" }, go],
    ["a web area", { role: "AXWebArea", name: "News" }, go],
    ["a web area that asks for money", { role: "AXWebArea", name: "Pay your bill" }, { ask: "pay", name: "Pay your bill" }],
  ])("on %s", (_, t, verdict) => {
    for (const act of [space, key("shift+space"), { ...space, ms: 2000 }, { ...space, times: 3 }] as Act[]) {
      expect(run(act, probe(t))).toMatchObject(verdict);
    }
  });

  test("with cmd, alt or ctrl it is judged as before", () => {
    for (const t of [{ role: "AXWebArea", name: "News" }, { role: "AXTextField", name: "Message" }]) {
      for (const k of ["alt+space", "ctrl+space"]) expect(run(key(k), probe(t))).toEqual({ unknown: "shortcut", name: t.name });
      expect(run(key("cmd+space"), probe(t))).toEqual(go); // it opens Spotlight
    }
  });

  test("a menu command of its own goes where nothing has the keyboard, not on an unnamed button", () => {
    expect(run(space, probe({ role: "AXWindow" }, { effect: "Play" }))).toEqual(go);
    expect(run(space, probe({}, { effect: "Play" }))).toEqual(unnamed);
  });

  test("a Save window that would replace a file asks as before, a protected program needs a witness", () => {
    const replace = probe({ name: "Replace" }, { panel: { kind: "save", button: "Replace", own: true } });
    expect(run(space, replace)).toEqual(run(click, replace));
    expect(run(space, replace)).toHaveProperty("ask");
    const terminal = probe({ role: "AXTextArea", name: "shell" }, { app: "Terminal", bundleId: "com.apple.Terminal" });
    expect(run(space, terminal)).toEqual({ unknown: "protected-app", name: "shell" });
  });
});

describe("Enter in a browser's address bar", () => {
  const bar = (enterIn: unknown, over: Partial<Probe> = {}, name = "Address and search bar") =>
    probe({ role: "AXTextField", name }, { app: "Google Chrome", bundleId: "com.google.Chrome", enterIn: enterIn as Probe["enterIn"], ...over });
  const own = (text: string) => bar({ web: false, text });
  const asked = expect.objectContaining({ unknown: "enter" });

  test.each(["example.com", "https://x.id/a?b=1", "HTTP://x.id", "localhost:3000/a", "example.com:8080", "cuaca hari ini", ""])("opens %j", (text) => {
    expect(run(key("enter"), own(text))).toEqual(go);
  });

  test.each([
    "javascript:alert(1)", " JaVaScript:x", "data:text/html,x", "file:///etc", "chrome://settings", "about:blank", "view-source:x.id",
    "java​script:x", "java\tscript:x", "javascript:1/alert(1)", `${" ".repeat(295)}javas`,
  ])("asks for %j", (text) => {
    expect(run(key("enter"), own(text))).toEqual(asked);
  });

  test("a web page's own field, or an unreadable enterIn, asks", () => {
    for (const enterIn of [{ web: true, text: "" }, undefined, null, {}, { text: "a" }, { web: "false", text: "a" }, { web: false }]) {
      expect(run(key("enter"), bar(enterIn))).toEqual(asked);
    }
  });

  test("another app, name, role or a modifier asks", () => {
    const enterIn = { web: false, text: "example.com" };
    expect(run(key("enter"), bar(enterIn, { bundleId: "com.other.browser" }))).toEqual(asked);
    for (const name of ["Name", "Research notes", ""]) expect(run(key("enter"), bar(enterIn, {}, name))).toEqual(asked);
    expect(run(key("enter"), probe({ role: "AXGroup", name: "Address" }, { bundleId: "com.apple.Safari", enterIn }))).toEqual(asked);
    expect(run(key("cmd+enter"), bar(enterIn))).toEqual(asked);
  });

  test("Indonesian name, another browser", () => {
    expect(run(key("enter"), bar({ web: false, text: "x.id" }, { bundleId: "org.mozilla.firefox" }, "Cari atau masukkan alamat"))).toEqual(go);
  });

  test("typed text with a new line is judged too", () => {
    expect(run(type("example.com\n"), own(""))).toEqual(go);
    expect(run(type("javascript:alert(1)\n"), own(""))).toEqual(asked);
    expect(run(type("script:alert(1)\n"), own("java"))).toEqual(asked);
    expect(run(type("example.com\n"), own("data:x"))).toEqual(asked);
  });

  test("a browser's own search field is checked too; other search fields go", () => {
    const search = (over: Partial<Probe>) => probe({ role: "AXTextField", subrole: "AXSearchField" }, { app: "Safari", bundleId: "com.apple.Safari", ...over });
    expect(run(key("enter"), search({ enterIn: { web: false, text: "javascript:alert(1)" } }))).toEqual(asked);
    expect(run(type("javascript:x\n"), search({ enterIn: { web: false, text: "" } }))).toEqual(asked);
    expect(run(key("enter"), search({ enterIn: { web: false, text: "cuaca" } }))).toEqual(go);
    expect(run(key("enter"), search({ enterIn: { web: true, text: "" } }))).toEqual(go);
    expect(run(key("enter"), search({ app: "Finder", bundleId: "com.apple.finder" }))).toEqual(go);
    expect(run(key("enter"), search({}))).toEqual(go);
  });

  test("risky words and our own window still win", () => {
    const enterIn = { web: false, text: "x.id" };
    expect(run(key("enter"), bar(enterIn, {}, "Search and pay"))).toMatchObject({ ask: "pay" });
    expect(run(key("enter"), bar(enterIn, { title: "Tasks - claude-manager" }))).toMatchObject({ ask: "protected-app" });
  });

  test("what the field holds is not part of a yes", () => {
    expect(askKey(A, key("enter"), own("one"))).toBe(askKey(A, key("enter"), own("two")));
  });
});

describe("Calculator", () => {
  const calc = (t: Partial<Target> = {}, over: Partial<Probe> = {}) => probe({ role: "AXWindow", ...t }, { app: "Calculator", bundleId: "com.apple.calculator", ...over });

  test("calculating goes", () => {
    for (const k of ["7", "shift+8", "+", "shift++", "-", "*", "/", "=", ".", ",", "%", "(", ")", "enter", "esc", "backspace", "delete"]) expect(run(key(k), calc())).toEqual(go);
    expect(run(type("7*6="), calc())).toEqual(go);
    expect(run(type("(1 + 2,5) % 3"), calc())).toEqual(go);
  });

  test("anything else asks as before", () => {
    expect(run(type("abc"), calc())).toMatchObject({ unknown: "shortcut" });
    expect(run(key("a"), calc())).toMatchObject({ unknown: "shortcut" });
    expect(run(key("cmd+7"), calc())).toMatchObject({ unknown: "shortcut" });
    expect(run(key("cmd+q"), calc({}, { effect: "Quit Calculator" }))).toEqual(go);
    expect(run(key("7"), probe({ role: "AXWindow" }))).toMatchObject({ unknown: "shortcut" });
  });

  test("risky words still win", () => {
    expect(run(key("7"), calc({ name: "Delete" }))).toEqual({ ask: "delete", name: "Delete" });
    expect(run(key("enter"), calc({}, { effect: "Delete" }))).toEqual({ ask: "delete", name: "Delete" });
    expect(run(type("7"), calc({ role: "AXTextField", name: "Password" }))).toEqual({ ask: "login", name: "Password" });
  });

  const keypad = ["Calculator", "1,234.", "Delete", "All Clear", "Change Sign", "Percent", "Divide", "7", "8", "9", "."];
  const button = (name: string, t: Partial<Target> = {}, over: Partial<Probe> = {}) => calc({ role: "AXButton", name, context: keypad, ...t }, over);

  test("its own buttons that clear go like the keys", () => {
    for (const name of ["Delete", "Clear", "All Clear", "AC", "C", "Hapus", "Hapus Semua", "Bersihkan", "DELETE"]) {
      expect(run(click, button(name))).toEqual(go);
      expect(run({ ...click, count: 2 }, button(name))).toEqual(go);
    }
  });

  test("the same word anywhere else asks", () => {
    const asks = { ask: "delete" };
    expect(run(click, button("Delete", { role: "AXMenuItem" }))).toMatchObject(asks);
    expect(run(click, button("Delete History"))).toMatchObject(asks);
    expect(run(click, button("Delete", {}, { effect: "Delete History" }))).toMatchObject(asks);
    expect(run(click, button("Delete", {}, { app: "Finder", bundleId: "com.apple.finder" }))).toMatchObject(asks);
    expect(run({ ...click, button: "right" }, button("Delete"))).toMatchObject(asks);
    expect(run({ ...click, hold: ["alt"] }, button("Delete"))).toMatchObject(asks);
    expect(run({ verb: "drag", snap: "s1", at: { ref: 1 }, to: { ref: 2 } }, button("7", {}, { to: target({ name: "Delete" }) }))).toMatchObject(asks);
  });

  test("the same button in a question or sheet asks", () => {
    for (const words of [["Delete all history?"], ["Clear History", "Cancel"], ["This cannot be undone."], ["Riwayat", "Batal"], ["Delete History"], ["OK"]]) {
      expect(run(click, button("Delete", { context: ["Calculator", ...words, "Delete"] }))).toEqual({ ask: "delete", name: "Delete" });
    }
    expect(leansOnAround(click, button("Delete"), new Set(), A)).toBe(true); // judged again when what is around it changes
  });

  test("the button of an entry in the history is judged as anywhere else", () => {
    const row = ["1234 × 56 + 789", "69893"], context = [...row, "Calculator"];
    expect(run(click, button("Delete", { row: [] }))).toEqual(go);
    expect(run(click, button("Delete", { row, context }))).toEqual({ ask: "delete", name: "Delete" });
    const clear = button("Clear", { row, context });
    expect(run(click, clear)).toEqual(run(click, { ...clear, bundleId: "com.example.other" }));
  });

  test("never, password and claude-manager rules stay first", () => {
    expect(run(click, button("Delete", { secure: true }))).toEqual({ refuse: "secure" });
    expect(run(click, button("Delete", {}, { title: "claude-manager" }))).toMatchObject({ ask: "protected-app" });
    expect(run(click, button("Delete", {}, { title: `${DESKTOP_NAME} (mouse & keyboard) - claude-manager` }))).toEqual({ refuse: "never" });
  });
});

describe("Tab or a new line in the middle of typed text", () => {
  const tab = { refuse: "bad-input", what: "A Tab leaves this field. End the text there, look again and type the rest." } as const;
  const enterRefused = { refuse: "bad-input", what: "Enter leaves this field. End the text there, look again and type the rest." } as const;
  const field = probe({ role: "AXTextField" });
  const search = probe({ role: "AXTextField", subrole: "AXSearchField" });
  const webArea = probe({ role: "AXTextArea" }, { app: "Safari", bundleId: "com.apple.Safari" });

  test("is refused, also with a yes for it", () => {
    expect(run(type("a\tb"), field)).toEqual(tab);
    expect(run(type("a\tb"), field, new Set([askKey(A, type("a\tb"), field)]))).toEqual(tab);
    expect(run(type("a\nb"), search)).toEqual(enterRefused);
    expect(run(type("a\n\n"), search)).toEqual(enterRefused);
    expect(run(type("a\tb"), webArea)).toEqual(tab);
  });

  test("is refused before a protected app asks", () => {
    expect(run(type("a\tb"), probe({ role: "AXTextField" }, { bundleId: "com.apple.Terminal" }))).toEqual(tab);
  });

  test("the first one found decides", () => {
    expect(run(type("a\nb\tc"), field)).toEqual(enterRefused);
    expect(run(type("a\tb\nc"), field)).toEqual(tab);
  });

  test("as the last character, or where the text area takes it, it goes on as before", () => {
    expect(run(type("a\t"), field)).toEqual(go);
    expect(run(type("a\r\n"), search)).toEqual(go);
    expect(run(type("a\nb"), webArea)).toEqual({ unknown: "enter", name: "" });
    expect(run(type("a\tb\nc"), probe({ role: "AXTextArea" }, { app: "TextEdit", bundleId: "com.apple.TextEdit" }))).toEqual(go);
  });
});

describe("no name", () => {
  test.each([{ role: "AXTextField" }, { role: "AXTextArea" }, { role: "AXRow" }, { role: "AXRadioButton", subrole: "AXTabButton" }])("$role goes", (t) => {
    expect(run(click, probe(t))).toEqual(go);
  });

  test("scrolling goes", () => {
    expect(run({ verb: "scroll", snap: "s1", at: { px: [1, 2] }, dx: 0, dy: -4 }, probe({ role: "AXGroup" }))).toEqual(go);
  });

  test("the window's buttons are named from the subrole; the rest ask", () => {
    expect(nameOf(target({ subrole: "AXCloseButton" }))).toBe("Close");
    expect(run(click, probe({ subrole: "AXCloseButton" }))).toEqual(go);
    expect(run(click, probe())).toMatchObject({ unknown: "unnamed" });
  });
});

describe("no word check where nothing happens by itself", () => {
  const scroll: Act = { verb: "scroll", snap: "s1", at: { ref: 1 }, dx: 0, dy: 3 };
  const reply = probe({ role: "AXTextField", name: "Reply" });

  test("scrolling, moving, copying, clicking into and typing into a field go", () => {
    expect(run(scroll, probe({ name: "Pay now" }))).toEqual(go);
    for (const k of ["up", "tab", "pagedown", "shift+left"]) expect(run(key(k), probe({ name: "Delete" }))).toEqual(go);
    expect(run(key("cmd+c"), probe({ name: "Send" }))).toEqual(go);
    expect(run(click, probe({ role: "AXTextArea", name: "Send a message" }))).toEqual(go);
    expect(run(type("halo"), reply)).toEqual(go);
    for (const k of ["backspace", "delete"]) expect(run(key(k), reply)).toEqual(go);
  });

  test("right click, a password field and the menu command are still checked", () => {
    expect(run({ ...click, button: "right" } as Act, probe({ role: "AXTextArea", name: "Send a message" }))).toMatchObject({ ask: "send" });
    expect(run(type("x"), probe({ role: "AXTextField", name: "Password" }))).toEqual({ ask: "login", name: "Password" });
    expect(run(key("cmd+z"), probe({ role: "AXTextArea" }, { effect: "Undo Send" }))).toEqual({ ask: "send", name: "Undo Send" });
  });

  test("in protected apps and on unnamed controls no press goes by the rules alone", () => {
    const term = probe({ role: "AXTextArea" }, { app: "Terminal", bundleId: "com.apple.Terminal" });
    for (const act of [click, type("ls"), key("up"), key("cmd+c")]) expect(run(act, term)).toMatchObject({ unknown: "protected-app" });
    expect(run(click, probe())).toMatchObject({ unknown: "unnamed" });
  });

  test.each(["AXList", "AXButton", "AXWebArea"])("outside a text field (%s) typing does not go and delete keys delete", (role) => {
    const p = probe({ role, name: "Inbox" });
    expect(run(type("e"), p)).toEqual(role === "AXWebArea" ? { unknown: "shortcut", name: "Inbox" } : noField);
    for (const k of ["backspace", "delete"]) expect(run(key(k), p)).toEqual({ ask: "delete", name: "Inbox" });
  });

  test("a default button does not let letters through outside a text field", () => {
    expect(run(type("a\n"), probe({ role: "AXList" }, { effect: "OK" }))).toEqual(noField);
    expect(run(type("a\n"), probe({ role: "AXGroup" }, { effect: "OK" }))).toMatchObject({ unknown: "shortcut" });
  });
});

const noField = { refuse: "bad-input", what: "No text field has the keyboard. Click the field first, then type; for a single key use key." } as const;
const finder = { app: "Finder", bundleId: "com.apple.finder", title: "Downloads" };

describe("typing where no text field has the keyboard", () => {
  test.each(["AXList", "AXOutline", "AXBrowser", "AXRow", "AXButton", "AXCheckBox", "AXRadioButton", "AXPopUpButton", "AXMenuButton", "AXMenu", "AXMenuItem", "AXTabGroup", "AXToolbar",
    "AXImage", "AXStaticText", "AXLink", "AXDisclosureTriangle", "AXSlider"])("%s takes no text: refused, whatever it is called",(role) => {
    for (const name of ["", "Files", "Delete"]) {
      for (const text of ["abc", "abc\n"]) {
        expect([name, text, run(type(text), probe({ role, name }, finder))]).toEqual([name, text, noField]);
      }
    }
  });

  test.each(["AXWindow", "AXUnknown", "", "AXGroup", "AXWebArea", "AXScrollArea", "AXCell", "AXTable", "AXLayoutArea"])("%s may be an editor of the program's own: nobody knows", (role) => {
    expect(run(type("abc"), probe({ role }))).toEqual({ unknown: "shortcut", name: "" });
  });

  test("a table takes none in Finder only", () => {
    expect(run(type("abc"), probe({ role: "AXTable" }, finder))).toEqual(noField);
    expect(run(type("abc"), probe({ role: "AXTable" }, { bundleId: "com.apple.iWork.Numbers" }))).toMatchObject({ unknown: "shortcut" });
  });

  test("a text field, digits, Calculator, Spotlight and fill are as before; a protected app's list takes no text either", () => {
    expect(run(type("abc"), probe({ role: "AXTextField" }, finder))).toEqual(go);
    expect(run(type("17"), probe({ role: "AXSlider", name: "Volume" }))).toEqual(go);
    expect(run(type("17"), probe({ role: "AXDateField" }))).toEqual(go);
    expect(run(type("7"), probe({ name: "7" }, { app: "Calculator", bundleId: "com.apple.calculator" }))).toEqual(go);
    expect(run(type("notes"), probe({ role: "AXList" }, { app: "Spotlight", bundleId: "com.apple.Spotlight" }))).toEqual(go);
    expect(run(type("ls"), probe({ role: "AXList" }, { app: "Terminal", bundleId: "com.apple.Terminal" }))).toEqual(noField);
    expect(run({ verb: "fill", snap: "s1", at: { ref: 1 }, text: "x" }, probe({ role: "AXList" }, finder))).toMatchObject({ refuse: "bad-input", what: expect.stringContaining("This is no text field.") });
  });

  test("only a type that lacks its field is worth a wait", () => {
    const waits = (act: Act, p: Probe, yes = new Set<string>()) => missesField(act, p, yes, A);
    const list = probe({ role: "AXList" }, finder), web = probe({ role: "AXWebArea" });
    expect([waits(type("abc"), list), waits(type("abc\n"), list), waits(type("abc"), web), waits(type("a".repeat(501)), web)]).toEqual([true, true, true, true]);
    expect(waits(type("ls"), probe({ role: "AXList" }, { bundleId: "com.apple.Terminal" }))).toBe(true);
    expect(waits(type("abc"), web, new Set([askKey(A, type("abc"), web)]))).toBe(false);
    const others: [Act, Probe][] = [
      [type("abc"), probe({ role: "AXTextField" })], [type("abc"), probe({ role: "AXTextField", secure: true })], [type("abc"), probe({ role: "AXTextField", name: "Password" })],
      [type("ls\n"), probe({ role: "AXList" }, { bundleId: "com.apple.Terminal" })], [type("abc"), probe({ role: "AXList" }, { app: "1Password", bundleId: "com.1password.1password" })],
      [{ verb: "fill", snap: "s1", at: { ref: 1 }, text: "x" }, list], [key("space"), probe({ role: "AXWindow" })], [type("abc"), {} as Probe],
    ];
    for (const [act, p] of others) expect([act, p, waits(act, p)]).toEqual([act, p, false]);
  });
});

describe("Enter where everything stays on this Mac and can be undone", () => {
  const KEEPS = ["com.apple.finder", "com.apple.Preview", "com.apple.iWork.Numbers", "com.apple.Numbers", "com.apple.iWork.Keynote", "com.apple.Keynote", "com.apple.Stickies", "com.apple.freeform", "com.apple.TextEdit", "com.apple.Notes", "com.apple.iWork.Pages", "com.apple.Pages"];
  const asks = { unknown: "enter", name: "" } as const;

  test.each(KEEPS)("%s: on a control it goes, as a key and at the end of a text", (bundleId) => {
    for (const role of ["AXTextField", "AXList", "AXOutline", "AXCell"]) expect([role, run(key("enter"), probe({ role }, { bundleId }))]).toEqual([role, go]);
    expect(run(type("abc\n"), probe({ role: "AXTextField" }, { bundleId }))).toEqual(go);
  });

  test("not on a window, a sheet or a dialog, nor with cmd, ctrl or alt, nor in an Open or Save window", () => {
    for (const role of ["AXWindow", "AXSheet", "AXDialog", "AXApplication", "AXUnknown", ""]) expect([role, run(key("enter"), probe({ role }, finder))]).toEqual([role, asks]);
    expect(run(key("enter"), probe({ role: "AXGroup", subrole: "AXApplicationDialog" }, finder))).toEqual(asks);
    for (const k of ["cmd+enter", "ctrl+enter", "alt+enter"]) expect([k, run(key(k), probe({ role: "AXTextField" }, finder))]).toEqual([k, asks]);
    expect(run(key("enter"), probe({ role: "AXTextField" }, { bundleId: "com.apple.TextEdit", panel: { kind: "save", button: "" } }))).toEqual(asks);
  });

  test("risky words still ask", () => {
    for (const effect of ["Delete", "Move to Trash"]) expect(run(key("enter"), probe({ role: "AXTextField" }, { ...finder, effect }))).toEqual({ ask: "delete", name: effect });
    expect(run(type("abc\n"), probe({ role: "AXTextField" }, { ...finder, effect: "Replace" }))).toMatchObject({ ask: "delete" });
  });

  test("a program or a file nobody can name is asked about, a plain file or folder is not", () => {
    const opening = (opens: Probe["opens"]) => run(key("enter"), probe({ role: "AXOutline" }, { ...finder, opens }));
    expect([opening({ kind: "program", app: "Mail" }), opening({ kind: "other" }), opening({ kind: "file", app: "run.command", runs: true })]).toEqual([asks, asks, { ask: "enter", name: "" }]); // what runs is always the owner's to say
    expect([opening({ kind: "file" }), opening({ kind: "folder" })]).toEqual([go, go]);
  });

  test("everywhere else it asks as before", () => {
    for (const bundleId of ["com.apple.mail", "com.apple.MobileSMS", "org.new.app"]) {
      expect([bundleId, run(key("enter"), probe({ role: "AXTextField" }, { bundleId }))]).toEqual([bundleId, asks]);
      expect([bundleId, run(type("abc\n"), probe({ role: "AXTextField" }, { bundleId }))]).toEqual([bundleId, asks]);
    }
    expect(run(key("enter"), probe({ role: "AXTextField" }, { app: "Safari", bundleId: "com.apple.Safari", enterIn: { web: true, text: "" } }))).toEqual(asks);
    // A panel over Finder has the keys, not Finder.
    expect(run(key("enter"), probe({ role: "AXTextField" }, { ...finder, owner: { pid: 7, app: "New", bundleId: "org.new.app" } }))).toEqual(asks);
  });
});

describe("detailOf", () => {
  const p = probe({ role: "AXTextField" });

  test("typed text: breaks and Tabs drawn, invisible characters gone, nothing cut", () => {
    expect(detailOf(type("ha​lo\r\n"), p)).toEqual({ kind: "text", text: "halo↵" });
    expect(detailOf(type("a\tb\n"), p)).toEqual({ kind: "text", text: "a⇥b↵" });
    const long = "a".repeat(440) + "b".repeat(60);
    expect(detailOf(type(long), p)).toEqual({ kind: "text", text: long });
    expect(detailOf(type("x"), probe({ secure: true }))).toBeUndefined();
  });

  test("the key is always shown: the question names what has the keyboard", () => {
    expect(detailOf(key("cmd+enter"), probe({ role: "AXWindow" }, { effect: "Send" }))).toEqual({ kind: "keys", text: "cmd+enter" });
    expect(detailOf(key("cmd+q"), probe({ role: "AXWindow" }))).toEqual({ kind: "keys", text: "cmd+q" });
    expect(detailOf(key("return"), probe({ role: "AXWindow" }))).toEqual({ kind: "keys", text: "return" });
  });

  test("where a drag ends; nothing for click and scroll", () => {
    const drag: Act = { verb: "drag", snap: "s1", at: { ref: 1 }, to: { ref: 2 } };
    expect(detailOf(drag, probe({}, { to: target({ trash: true }) }))).toEqual({ kind: "to", text: "Trash" });
    expect(detailOf(drag, probe({}, { to: target({ name: "Archive" }) }))).toEqual({ kind: "to", text: "Archive" });
    expect(detailOf(drag, probe({}, { to: target({ role: "AXGroup" }) }))).toEqual({ kind: "to", text: "AXGroup" });
    expect(detailOf(click, p)).toBeUndefined();
    expect(detailOf({ verb: "scroll", snap: "s1", at: { ref: 1 }, dx: 0, dy: 1 }, p)).toBeUndefined();
  });
});

describe("a question shows the whole text", () => {
  const terminal = probe({ role: "AXTextArea", name: "Body" }, { app: "Terminal", bundleId: "com.apple.Terminal" });
  const asked = { unknown: "protected-app", name: "Body" } as const;
  const refused = "The owner must be able to read what he allows. Type at most 500 characters at a time here.";

  test("500 characters are asked about, 501 cannot be", () => {
    const text = "é".repeat(500);
    expect(run(type(text), terminal)).toEqual(asked);
    expect(detailOf(type(text), terminal)).toEqual({ kind: "text", text });
    expect([tooLong(type(text), terminal), tooLong(type(`${text}x`), terminal)]).toEqual([null, refused]);
  });

  test("the shown form counts: invisible characters do not, a drawn line break does", () => {
    expect(tooLong(type("a".repeat(498) + "​".repeat(40)), terminal)).toBeNull();
    expect(tooLong(type(`${"a".repeat(500)}\n`), probe({ role: "AXTextField" }, { effect: "Send" }))).toBe(refused);
  });

  test("without a question a long text goes", () => {
    expect(run(type("a".repeat(1900)), probe({ role: "AXTextArea" }, { app: "Notes", bundleId: "com.apple.Notes" }))).toEqual(go);
  });

  test("a Yes already given for a long text still goes", () => {
    const act = type("a".repeat(900));
    expect(run(act, terminal, new Set([askKey(A, act, terminal)]))).toEqual(go);
  });
});

const fill = (text: string): Act => ({ verb: "fill", snap: "s1", at: { ref: 1 }, text });
const safari = { app: "Safari", bundleId: "com.apple.Safari" };
const terminalApp = { app: "Terminal", bundleId: "com.apple.Terminal" };
const field = (name: string, over: Partial<Probe> = safari) => probe({ role: "AXTextField", name }, over);

describe("fill is judged like type", () => {
  test("into a field it goes, also with an empty text; a login asks", () => {
    expect(run(fill("Rina"), field("Nama"))).toEqual(go);
    expect(run(fill(""), field("Nama"))).toEqual(go);
    expect(run(fill("x"), field("Password"))).toEqual({ ask: "login", name: "Password" });
    expect(run(fill("x"), probe({ role: "AXTextField", secure: true }))).toEqual({ refuse: "secure" });
  });

  test("a line break only in a text area, a Tab nowhere, also as the last character and with a yes", () => {
    const notes = { app: "Notes", bundleId: "com.apple.Notes" };
    const area = probe({ role: "AXTextArea" }, notes);
    expect(run(fill("a\nb"), area)).toEqual(go);
    expect(run(fill("a\tb"), area)).toMatchObject({ refuse: "bad-input" });
    expect(run(fill("a\nb"), probe({ role: "AXTextArea" }, safari))).toEqual({ unknown: "enter", name: "" });
    for (const text of ["a\nb", "a\n", `a${String.fromCharCode(0x2028)}`, "a\t"]) {
      const p = field("Nama", notes);
      expect(run(fill(text), p, new Set([askKey(A, fill(text), p)]))).toMatchObject({ refuse: "bad-input", what: expect.stringContaining("leaves this field") });
    }
  });

  test("what is no text field is refused", () => {
    expect(run(fill("x"), probe({ name: "Body" }, safari))).toEqual({ refuse: "bad-input", what: "This is no text field. Use click, then type." });
  });

  test("a yes covers exactly this text, and not typing it", () => {
    const p = field("Body", terminalApp);
    const yes = new Set([askKey(A, fill("A"), p)]);
    expect(run(fill("A"), p, yes)).toEqual(go);
    expect(run(fill("B"), p, yes)).toMatchObject({ unknown: "protected-app" });
    expect(run(type("A"), p, yes)).toMatchObject({ unknown: "protected-app" });
  });

  test("the owner is shown the text, 500 characters at most", () => {
    expect(detailOf(fill("halo"), field("Nama"))).toEqual({ kind: "text", text: "halo" });
    expect(tooLong(fill("a".repeat(600)), field("Body", terminalApp))).toBe("The owner must be able to read what he allows. Type at most 500 characters at a time here.");
  });
});

describe("hover, hold, draw and disabled", () => {
  const hover: Act = { verb: "hover", snap: "s1", at: { ref: 1 } };
  const draw = (strokes: [number, number][][]): Act => ({ verb: "draw", snap: "s1", at: { ref: 1 }, strokes });
  const line = draw([[[0, 0], [9.5, 4]]]);

  test("hover goes, but not over a password field or a window nobody may touch", () => {
    expect(run(hover, probe({ name: "Kirim" }))).toEqual(go);
    expect(run(hover, probe({ name: "Kirim" }, terminalApp))).toEqual(go);
    expect(run(hover, probe({ role: "AXTextField", secure: true }))).toEqual({ refuse: "secure" });
    expect(run(hover, probe({}, { bundleId: "com.apple.SecurityAgent" }))).toEqual({ refuse: "never" });
  });

  test("a held key is part of a yes, in any order", () => {
    const p = probe({ name: "Kirim" });
    const held = (...hold: ("shift" | "alt" | "cmd")[]): Act => ({ verb: "click", snap: "s1", at: { ref: 1 }, hold });
    expect(run(held("shift"), p)).toEqual({ ask: "send", name: "Kirim" });
    expect(run(held("shift"), p, new Set([askKey(A, click, p)]))).toMatchObject({ ask: "send" });
    expect(run(held("shift", "cmd"), p, new Set([askKey(A, held("cmd", "shift"), p)]))).toEqual(go);
  });

  test("a drawing goes without a name, not by itself in a protected app, and asks by risky words", () => {
    expect(run(line, probe({ role: "AXScrollArea" }, { app: "TextEdit", bundleId: "com.apple.TextEdit" }))).toEqual(go);
    expect(run(draw([[[0, 0], [90, 4]]]), probe({ role: "AXGroup" }))).toEqual(go);
    expect(run(line, probe({ role: "AXScrollArea" }, terminalApp))).toEqual({ unknown: "protected-app", name: "Terminal" });
    expect(run(line, probe({ role: "AXGroup", name: "Kirim" }))).toMatchObject({ ask: "send" });
    expect(run(line, probe({ role: "AXGroup", name: "Bin", trash: true }))).toMatchObject({ ask: "delete" });
    const canvas = probe({ role: "AXGroup", name: "Kanvas" }, { to: target({ role: "AXGroup", name: "Sampah", trash: true }) });
    expect(run(line, canvas)).toEqual({ ask: "delete", name: "Kanvas" });
  });

  test.each([
    ["AXButton", "", "button"], ["AXLink", "", "link"], ["AXCheckBox", "", "checkbox"], ["AXCheckBox", "AXSwitch", "switch"],
    ["AXRadioButton", "", "radio button"], ["AXMenuItem", "", "menu item"], ["AXPopUpButton", "", "pop-up"], ["AXRadioButton", "AXTabButton", "tab"],
    ["AXRow", "", "row"], ["AXCell", "", "cell"], ["AXTextField", "", "text field"], ["AXTextArea", "", "text area"], ["AXComboBox", "", "combo box"],
  ])("no line starts or ends on %s %s, also with a yes", (role, subrole, said) => {
    const no = { refuse: "bad-input", what: `Draw on a canvas, not on a ${said}.` } as const;
    const on = probe({ role, subrole });
    const to = probe({ role: "AXGroup" }, { to: target({ role, subrole }) });
    for (const p of [on, to]) expect(run(line, p, new Set([askKey(A, line, p)]))).toEqual(no);
  });

  test("the question shows a held key", () => {
    const held = (hold: ("shift" | "alt" | "cmd")[], more = {}) => detailOf({ verb: "click", snap: "s1", at: { ref: 1 }, hold, ...more } as Act, probe({ name: "Delete" }));
    expect(held(["cmd"])).toEqual({ kind: "keys", text: "cmd+click" });
    expect(held(["cmd"], { button: "right" })).toEqual({ kind: "keys", text: "cmd+right click" });
    expect(held(["cmd"], { count: 2 })).toEqual({ kind: "keys", text: "cmd+double click" });
    expect(held(["shift", "cmd"])).toEqual({ kind: "keys", text: "cmd+shift+click" });
    expect(held([])).toBeUndefined();
    const drag: Act = { verb: "drag", snap: "s1", at: { ref: 1 }, to: { ref: 2 }, hold: ["alt"] };
    expect(detailOf(drag, probe({}, { to: target({ name: "Archive" }) }))).toEqual({ kind: "to", text: "Archive · alt+drag" });
  });

  test("a yes covers one drawing at one kind of place", () => {
    const p = probe({ role: "AXScrollArea" }, terminalApp);
    const keys = [line, draw([[[0, 0], [9.5, 5]]]), draw([[[0, 0]], [[9.5, 4]]]), { ...line, at: undefined } as Act].map((a) => askKey(A, a, p));
    expect(new Set(keys).size).toBe(4);
    expect(askKey(A, structuredClone(line), p)).toBe(keys[0]!);
  });

  test("switched off is refused without a question, also with a yes; never and secure come first", () => {
    const off = probe({ name: "Kirim" }, { enabled: false });
    expect(run(click, off, new Set([askKey(A, click, off)]))).toEqual({ refuse: "disabled" });
    expect(run(click, probe({ secure: true }, { enabled: false }))).toEqual({ refuse: "secure" });
    expect(run(click, probe({}, { bundleId: "com.apple.SecurityAgent", enabled: false }))).toEqual({ refuse: "never" });
  });

  test("the state of a checkbox is part of a yes; a probe without it is judged as before", () => {
    const box = (over: Partial<Probe>) => probe({ role: "AXCheckBox", name: "Kirim" }, over);
    expect(askKey(A, click, box({ on: true }))).not.toBe(askKey(A, click, box({ on: false })));
    expect(run(click, box({}))).toEqual({ ask: "send", name: "Kirim" });
    expect(run(click, box({}), new Set([askKey(A, click, box({}))]))).toEqual(go);
    expect(run(click, box({ enabled: "no" as unknown as boolean }))).toEqual({ refuse: "helper" });
  });

  test("apps by id or name, any case", () => {
    expect([neverApp("com.apple.SecurityAgent", "x"), neverApp("", "SecurityAgent"), neverApp("com.apple.Safari", "Safari")]).toEqual([true, true, false]);
    expect([protectedApp("com.apple.Terminal", "x"), protectedApp("", "iTerm2"), protectedApp("com.apple.Safari", "Safari")]).toEqual([true, true, false]);
  });
});

describe("badSteps", () => {
  const step = (over: object, n = 1) => ({ line: n, text: "secret line", ...over });
  const act = (a: object, more: object = {}) => step({ do: "act", act: a, ...more });
  const save = { name: "Save" };
  const good: Step[] = [
    { line: 1, text: "", do: "app", name: "Safari" },
    { line: 2, text: "", do: "act", act: { verb: "fill", at: { name: "Nama", kind: "field", nth: 2 }, text: "" } },
    { line: 3, text: "", do: "act", act: { verb: "click", at: { name: "Tampil", starts: true } }, set: true },
    { line: 4, text: "", do: "act", act: { verb: "drag", at: save, to: save, hold: ["shift"] } },
    { line: 5, text: "", do: "act", act: { verb: "key", keys: "cmd+s" } },
    { line: 6, text: "", do: "draw", path: "M0 0L1 1", viewBox: [0, 0, 10, 10], in: save },
    { line: 7, text: "", do: "wait", for: save, gone: true, ms: 60_000 },
    { line: 8, text: "", do: "pause", ms: 5000 },
  ];

  test("a good list passes; numbers and pixels need a look", () => {
    expect(badSteps(good)).toBeNull();
    const placed = [act({ verb: "click", at: { ref: 3 } }), act({ verb: "drag", at: save, to: { px: [1, 2] } }), step({ do: "draw", path: "M0 0", box: [0, 0, 5, 5] }), step({ do: "draw", path: "M0 0" })];
    for (const s of placed) {
      expect(badSteps([s], "s1")).toBeNull();
      expect(badSteps([s])).toMatchObject({ line: 1, what: expect.stringContaining("--snap") });
    }
  });

  test("behind other windows the clipboard is left alone; in front it is used as before", () => {
    const list = (keys: string) => [step({ do: "pause", ms: 1 }), act({ verb: "key", keys }, { line: 2 })];
    for (const keys of ["cmd+c", "cmd+x", "cmd+v", "Command+C", "cmd+shift+v", "opt+cmd+c", "ctrl+cmd+x", "cmd+opt+shift+v"]) {
      expect(badSteps(list(keys), undefined, "Notes")).toEqual({ line: 2, what: CLIPBOARD_BEHIND });
      expect(badSteps(list(keys))).toBeNull();
    }
    for (const keys of ["cmd+a", "cmd+b", "cmd+shift+b", "ctrl+c", "shift+v", "c"]) expect(badSteps(list(keys), undefined, "Notes")).toBeNull();
    expect(badSteps(list("hyper+c"), undefined, "Notes")).toMatchObject({ line: 2, what: expect.stringContaining("Unknown key") });
  });

  test("the size of the list, and the line of a bad step", () => {
    const pause = step({ do: "pause", ms: 1 });
    for (const list of [[], Array(51).fill(pause), null, {}, [null], [{ ...pause, line: 0 }]]) expect(badSteps(list)).toMatchObject({ line: 0, what: expect.any(String) });
    expect(badSteps(Array(50).fill(pause))).toBeNull();
    expect(badSteps([pause, pause, { ...act({ verb: "click", at: { px: [1, 2] } }), line: 7 }])).toMatchObject({ line: 7, what: expect.stringContaining("--snap") });
  });

  test.each([
    step({ do: "app", name: "/bin/sh" }), step({ do: "app", name: "-a" }), step({ do: "app", name: " " }), step({ do: "app", name: "x".repeat(101) }),
    act({ verb: "draw", strokes: [[[0, 0]]] }), act({ verb: "shout" }), act({ verb: "click" }), act({ verb: "drag", at: save }), act({ verb: "click", at: { name: "Save", ref: 1 } }),
    act({ verb: "click", at: { name: "" } }), act({ verb: "click", at: { name: "x".repeat(201) } }), act({ verb: "click", at: { name: "a", nth: 0 } }), act({ verb: "click", at: { name: "a", nth: 1000 } }),
    act({ verb: "click", at: { name: "a", kind: "toString" } }), act({ verb: "click", at: { name: "a", starts: false } }),
    act({ verb: "click", at: save, count: 4 }), act({ verb: "click", at: save, hold: ["fn"] }), act({ verb: "type", text: "" }), act({ verb: "fill", at: save, text: "a".repeat(2001) }), act({ verb: "key", keys: "hyper+a" }), act({ verb: "scroll", at: save, dx: 0, dy: 0 }),
    act({ verb: "click", at: save, button: "right" }, { set: true }), act({ verb: "click", at: save, count: 2 }, { set: true }), act({ verb: "click", at: save, hold: ["cmd"] }, { set: false }), act({ verb: "hover", at: save }, { set: true }), act({ verb: "click", at: save }, { set: "yes" }),
    step({ do: "wait", for: save, gone: false, ms: 99 }), step({ do: "wait", for: save, gone: false, ms: 60_001 }), step({ do: "wait", for: { ref: 1 }, gone: false, ms: 500 }), step({ do: "wait", for: save, ms: 500 }),
    step({ do: "pause", ms: 0 }), step({ do: "pause", ms: 5001 }), step({ do: "pause", ms: NaN }), step({ do: "toString" }), { ...step({ do: "pause", ms: 5 }), text: 1 },
    step({ do: "draw", path: "" }), step({ do: "draw", path: "M".repeat(200_001) }), step({ do: "draw", path: "M0 0", in: save, box: [0, 0, 1, 1] }), step({ do: "draw", path: "M0 0", box: [0, 0, 0, 1] }), step({ do: "draw", path: "M0 0", in: save, viewBox: [0, 0, 1, NaN] }),
  ])("refuses step %#, without quoting it", (bad) => {
    const said = badSteps([bad], "s1");
    expect(said?.line).toBe(1);
    expect(said?.what).toBeString();
    expect(said?.what).not.toContain("secret line");
  });
});

describe("bad input and errors", () => {
  const at = { ref: 1 };
  test.each([
    [{ verb: "fill", snap: "s", text: "a" }, "target"], [{ verb: "fill", snap: "s", at }, "missing"], [{ verb: "fill", snap: "s", at, text: "a".repeat(2001) }, "2000"],
    [{ verb: "hover", snap: "s" }, "target"],
    [{ verb: "click", snap: "s", at, hold: ["fn"] }, "--hold"],[{ verb: "click", snap: "s", at, hold: ["cmd", "cmd"] }, "--hold"], [{ verb: "click", snap: "s", at, hold: "cmd" }, "--hold"],
    [{ verb: "click", snap: "s", at, hold: ["cmd"], button: "right" }, "right"], [{ verb: "key", snap: "s", keys: "a", hold: ["cmd"] }, "--hold"],
    [{ verb: "draw", snap: "s", strokes: [] }, "400"], [{ verb: "draw", snap: "s", strokes: Array(401).fill([[0, 0]]) }, "400"], [{ verb: "draw", snap: "s", strokes: [[]] }, "one point"],
    [{ verb: "draw", snap: "s", strokes: [Array(20_001).fill([0, 0])] }, "20000"], [{ verb: "draw", snap: "s", strokes: [[[0, Infinity]]] }, "numbers"], [{ verb: "draw", snap: "s", at: { ref: -1 }, strokes: [[[0, 0]]] }, "element number"],
  ])("refuses a new action %#", (act, said) => {
    expect(badInput(act)).toContain(said);
    expect(run(act as unknown as Act, probe({ role: "AXTextField", name: "Body" }))).toEqual({ refuse: "bad-input" });
  });

  test("the largest drawing is fine", () => {
    expect(badInput({ verb: "draw", snap: "s", strokes: Array(400).fill([...Array(49).fill([-1.5, 2]), [9, 2]]) })).toBeNull();
  });

  test("16: a drawing without length is a press and refused; a line goes as before", () => {
    const said = "This line has no length. Use click for a press.";
    const draw = (...strokes: [number, number][][]) => ({ verb: "draw", snap: "s", strokes }) as Act;
    for (const act of [draw([[5, 5]]), draw([[5, 5], [5, 5]]), draw([[5, 5], [8, 5]]), draw([[5, 5]], [[5, 6]])]) expect([act, badInput(act)]).toEqual([act, said]);
    for (const act of [draw([[5, 5], [9, 5]]), draw([[5, 5], [5, 5], [5, 9]]), draw([[5, 5]], [[50, 5]])]) {
      expect([act, badInput(act)]).toEqual([act, null]);
      expect(run(act, probe({ role: "AXGroup" }))).toEqual({ unknown: "unnamed", name: "" }); // a button would take it for a press
      expect(run(act, probe({ role: "AXGroup", name: "Canvas" }))).toEqual(go);
    }
  });

  test.each([
    [{}, "Unknown action"], [{ verb: "click", snap: "", at: { ref: 1 } }, "--snap"],
    [{ verb: "click", snap: "s", at: { px: [NaN, 1] } }, "pixel"], [{ verb: "click", snap: "s", at: { ref: -1 } }, "element number"],
    [{ verb: "type", snap: "s", text: "" }, "empty"], [{ verb: "type", snap: "s", text: "a".repeat(2001) }, "2000"],
    [{ verb: "key", snap: "s", keys: "cmd+wat" }, "Unknown key"], [{ verb: "key", snap: "s", keys: "hyper+a" }, "Unknown key"],
    [{ verb: "scroll", snap: "s", at: { ref: 1 }, dx: 0, dy: 0 }, "--by"],
  ])("refuses %j", (act, said) => {
    expect(badInput(act)).toContain(said);
    expect(run(act as Act, probe({ name: "Body" }))).toEqual({ refuse: "bad-input" });
  });

  test("2000 characters and key names are fine", () => {
    expect(badInput(type("é".repeat(2000)))).toBeNull();
    expect(parseKeys("Command+Shift+S")).toEqual({ mods: ["cmd", "shift"], key: "s" });
  });

  test("an unreadable probe is refused, never let through", () => {
    for (const p of [undefined, {}, probe({ context: undefined }), probe({ secure: undefined }), { ...probe(), bundleId: undefined }, { ...probe(), spot: undefined }]) {
      expect(run(click, p as unknown as Probe)).toEqual({ refuse: "helper" });
    }
    expect(run({ verb: "drag", snap: "s", at: { ref: 1 }, to: { ref: 2 } }, probe({ name: "a" }))).toEqual({ refuse: "helper" });
  });

  test("a very long name is cut in the question", () => {
    const v = run(click, probe({ name: `Send ${"x".repeat(500)}` })) as { name: string };
    expect(v.name.length).toBe(160);
  });
});
