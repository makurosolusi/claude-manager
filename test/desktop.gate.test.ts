import { describe, expect, test } from "bun:test";
import { askKey, badInput, detailOf, judge, nameOf, parseKeys } from "../src/desktop/desktop.gate.ts";
import type { Act, Agent, Probe, Target } from "../src/desktop/desktop.types.ts";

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

describe("refusals and protected windows", () => {
  test("a password field", () => {
    expect(run(type("x"), probe({ role: "AXTextField", secure: true }))).toEqual({ refuse: "secure" });
  });

  test.each([
    { app: "SecurityAgent", bundleId: "com.apple.SecurityAgent" },
    { app: "UserNotificationCenter", bundleId: "com.apple.UserNotificationCenter" },
    { app: "claude-manager", bundleId: "com.makuro.claude-manager.desktop" },
    { app: "Google Chrome", bundleId: "com.google.Chrome", title: "Mouse & keyboard - claude-manager" },
    { app: "Safari", bundleId: "com.apple.Safari", title: "Mouse dan keyboard - claude-manager" },
  ])("never: $app", (over) => {
    expect(run(click, probe({ name: "Allow" }, over))).toEqual({ refuse: "never" });
  });

  test.each([
    ["Terminal", "com.apple.Terminal"], ["System Settings", "com.apple.systempreferences"], ["Code", "com.microsoft.VSCode"],
  ])("%s asks for clicking, typing and scrolling", (app, bundleId) => {
    const p = probe({ name: "Body" }, { app, bundleId });
    for (const act of [click, type("ls"), { verb: "scroll", snap: "s1", at: { ref: 1 }, dx: 0, dy: 3 } as Act]) expect(run(act, p)).toEqual({ ask: "protected-app", name: "Body" });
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
    const term = probe({ name: "Body" }, { bundleId: "com.apple.Terminal" });
    const typed = new Set([askKey(A, type("ls"), term)]);
    expect(run(type("ls"), term, typed)).toEqual(go);
    expect(run(type("rm -rf x"), term, typed)).toMatchObject({ ask: "protected-app" });
  });

  test("two unnamed buttons do not share a yes", () => {
    const one = probe({}, { spot: "one" });
    expect(run(click, probe({}, { spot: "two" }), new Set([askKey(A, click, one)]))).toMatchObject({ ask: "unnamed" });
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
    expect(run(key("enter"), probe({ role: "AXTextArea" }))).toEqual({ ask: "enter", name: "Enter" });
    expect(run(key("cmd+enter"), probe({ role: "AXTextArea" }, textEdit))).toMatchObject({ ask: "enter" });
  });

  test("a newline in typed text is Enter", () => {
    expect(run(type("hi\n"), probe({ role: "AXTextArea" }))).toMatchObject({ ask: "enter" });
    expect(run(type("hi\n"), probe({ role: "AXTextArea" }, textEdit))).toEqual(go);
    expect(run(type("hi\r"), probe({ role: "AXTextArea" }, { effect: "Send" }))).toMatchObject({ ask: "send" });
    expect(run(type("hi"), probe({ role: "AXTextArea" }))).toEqual(go);
  });

  test("shortcuts go, ask by their menu command, or ask as unknown", () => {
    const p = probe({ role: "AXWindow" });
    for (const k of ["tab", "esc", "up", "shift+left", "pagedown","cmd+c", "cmd+a", "cmd+f"]) expect(run(key(k), p)).toEqual(go);
    expect(run(key("cmd+q"), probe({}, { effect: null }))).toEqual({ ask: "shortcut", name: "cmd+q" });
    expect(run(key("cmd+backspace"), p)).toMatchObject({ ask: "shortcut" });
    expect(run(key("space"), p)).toMatchObject({ ask: "shortcut" });
    expect(run(key("cmd+shift+d"), probe({}, { effect: "Send" }))).toEqual({ ask: "send", name: "Send" });
    expect(run(key("cmd+n"), probe({}, { effect: "New Message" }))).toEqual(go);
  });
});

describe("Enter in a browser's address bar", () => {
  const bar = (enterIn: unknown, over: Partial<Probe> = {}, name = "Address and search bar") =>
    probe({ role: "AXTextField", name }, { app: "Google Chrome", bundleId: "com.google.Chrome", enterIn: enterIn as Probe["enterIn"], ...over });
  const own = (text: string) => bar({ web: false, text });
  const asked = { ask: "enter", name: "Enter" } as const;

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
    expect(run(type("abc"), calc())).toMatchObject({ ask: "shortcut" });
    expect(run(key("a"), calc())).toMatchObject({ ask: "shortcut" });
    expect(run(key("cmd+7"), calc())).toMatchObject({ ask: "shortcut" });
    expect(run(key("cmd+q"), calc({}, { effect: "Quit Calculator" }))).toEqual(go);
    expect(run(key("7"), probe({ role: "AXWindow" }))).toMatchObject({ ask: "shortcut" });
  });

  test("risky words still win", () => {
    expect(run(key("7"), calc({ name: "Delete" }))).toEqual({ ask: "delete", name: "Delete" });
    expect(run(key("enter"), calc({}, { effect: "Delete" }))).toEqual({ ask: "delete", name: "Delete" });
    expect(run(type("7"), calc({ role: "AXTextField", name: "Password" }))).toEqual({ ask: "login", name: "Password" });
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
    expect(run(type("a\nb"), webArea)).toEqual({ ask: "enter", name: "Enter" });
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
    expect(run(click, probe())).toMatchObject({ ask: "unnamed" });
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

  test("protected apps and unnamed controls still ask", () => {
    const term = probe({ role: "AXTextArea" }, { app: "Terminal", bundleId: "com.apple.Terminal" });
    for (const act of [scroll, click, type("ls"), key("up"), key("cmd+c")]) expect(run(act, term)).toMatchObject({ ask: "protected-app" });
    expect(run(click, probe())).toMatchObject({ ask: "unnamed" });
  });

  test.each(["AXList", "AXButton", "AXWebArea"])("outside a text field (%s) typing asks and delete keys delete", (role) => {
    const p = probe({ role, name: "Inbox" });
    expect(run(type("e"), p)).toEqual({ ask: "shortcut", name: "Inbox" });
    for (const k of ["backspace", "delete"]) expect(run(key(k), p)).toEqual({ ask: "delete", name: "Inbox" });
  });

  test("a default button does not let letters through outside a text field", () => {
    expect(run(type("a\n"), probe({ role: "AXList" }, { effect: "OK" }))).toMatchObject({ ask: "shortcut" });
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

  test("keys are left out when the question already names them", () => {
    expect(detailOf(key("cmd+enter"), probe({ role: "AXWindow" }, { effect: "Send" }))).toEqual({ kind: "keys", text: "cmd+enter" });
    expect(detailOf(key("cmd+q"), probe({ role: "AXWindow" }))).toBeUndefined();
    expect(detailOf(key("return"), probe({ role: "AXWindow" }))).toBeUndefined();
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
  const terminal = probe({ name: "Body" }, { app: "Terminal", bundleId: "com.apple.Terminal" });
  const asked = { ask: "protected-app", name: "Body" } as const;
  const tooLong = { refuse: "bad-input", what: "The owner must be able to read what he allows. Type at most 500 characters at a time here." } as const;

  test("500 characters are asked about, 501 are refused without a question", () => {
    const text = "é".repeat(500);
    expect(run(type(text), terminal)).toEqual(asked);
    expect(detailOf(type(text), terminal)).toEqual({ kind: "text", text });
    expect(run(type(`${text}x`), terminal)).toEqual(tooLong);
  });

  test("the shown form counts: invisible characters do not, a drawn line break does", () => {
    expect(run(type("a".repeat(498) + "​".repeat(40)), terminal)).toEqual(asked);
    expect(run(type(`${"a".repeat(500)}\n`), probe({ role: "AXTextField" }, { effect: "Send" }))).toEqual(tooLong);
  });

  test("without a question a long text goes", () => {
    expect(run(type("a".repeat(1900)), probe({ role: "AXTextArea" }, { app: "Notes", bundleId: "com.apple.Notes" }))).toEqual(go);
  });

  test("a Yes already given for a long text still goes", () => {
    const act = type("a".repeat(900));
    expect(run(act, terminal, new Set([askKey(A, act, terminal)]))).toEqual(go);
  });
});

describe("bad input and errors", () => {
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
