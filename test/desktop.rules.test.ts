import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { withNeeds } from "../src/desktop/desktop.controls.ts";
import { askKey, judge, neverApp, protectedApp } from "../src/desktop/desktop.gate.ts";
import { pathRule } from "../src/desktop/desktop.saves.ts";
import { parseSteps } from "../src/desktop/desktop.steps.ts";
import type { Act, Opens, Probe, Target } from "../src/desktop/desktop.types.ts";
import { A, act, makeRig, probeOf, see, target, why } from "./desktop.rig.ts";
import { useTempHome } from "./test.home.ts";

// What goes, asks or is refused: files and their places, files that run, password managers, pasted files, words, addresses, the Dock. The numbers are the cases of the brief (task #438).

const ctx = useTempHome();
const saved = { error: console.error, warn: console.warn };
let logged: string[] = [];
beforeEach(() => {
  logged = [];
  console.error = console.warn = (...a: unknown[]) => void logged.push(a.join(" "));
});
afterEach(() => void Object.assign(console, saved));

const PROGRAMS = {
  TextEdit: { app: "TextEdit", bundleId: "com.apple.TextEdit", title: "Letter" },
  Finder: { app: "Finder", bundleId: "com.apple.finder", title: "Downloads" },
  Chrome: { app: "Google Chrome", bundleId: "com.google.Chrome", title: "Downloads", category: "public.app-category.productivity" },
  Mail: { app: "Mail", bundleId: "com.apple.mail", title: "Inbox" },
  Pages: { app: "Pages", bundleId: "com.apple.iWork.Pages", title: "Letter", category: "public.app-category.productivity" },
  Figma: { app: "Figma", bundleId: "com.figma.Desktop", title: "Design", category: "public.app-category.graphics-design" },
  Safari: { app: "Safari", bundleId: "com.apple.Safari", title: "Page" },
} satisfies Record<string, Partial<Probe>>;

const on = (program: Partial<Probe>, name: string, over: Partial<Probe> = {}, t: Partial<Target> = {}): Probe => probeOf(name, { ...program, target: target(name, t), ...over });
const verdict = (a: Act, p: Probe) => judge(a, p, new Set(), A);
/** "go", the risk asked, or the refusal. */
const said = (a: Act, p: Probe): string => {
  const v = verdict(a, p);
  return "go" in v ? "go" : "ask" in v ? v.ask : v.refuse;
};
const click = (count: 1 | 2 | 3 = 1, over: object = {}): Act => ({ verb: "click", snap: "s", at: { ref: 1 }, count, ...over });
const key = (keys: string): Act => ({ verb: "key", snap: "s", keys });
const choose = (...path: string[]): Act => ({ verb: "choose", snap: "s", path });
const file = (path: string): Act => ({ verb: "file", snap: "s", path });
const drag: Act = { verb: "drag", snap: "s", at: { ref: 1 }, to: { ref: 2 } };
const GO = { go: true } as const;

describe("where a file lies", () => {
  const inPanel = (program: Partial<Probe>, kind: "open" | "save" = "save") => on(program, "", { panel: { kind, button: "Save" } }, { role: "AXSheet" });
  const ASK = ["~/Library/LaunchAgents/x.plist", "~/.zshrc", "~/Documents/../.ssh/authorized_keys", "~/LIBRARY/x", "/etc/hosts",
    "~/library", "~//Library/x", "~/./Library/x", "~/Documents/.git/hooks/pre-commit", "~/Library/Mobile Documents/.x/a", "~/Library/CloudStorage/../LaunchAgents/x", "/Users/somebody-else/a.txt",
    "/Library/LaunchDaemons/x", "/tmp/../etc/hosts", "/private/etc/hosts", "/tmpfoo/a", "/usr/local/bin/x", "/tmp/.x"];
  const NEVER = ["~/.claude/settings.json", "~/Documents/../.Claude-Manager/x", "~/.CLAUDE", "~/.claude/../.claude-manager/config.json", "~/.clau​de/x"];
  const FREE = ["~/Documents/a.txt", "~/Desktop/x.pages", "~/Library/Mobile Documents/com~apple~CloudDocs/a.txt", "~/Library/CloudStorage/Dropbox/a.txt", "/Volumes/USB/a.png", "/tmp/a.txt", "/private/tmp/a.txt",
    "/var/folders/ab/a.txt", "/private/var/folders/ab/a.txt", "~/Librarybooks/a.txt", "~/.ssh/../a.txt"];

  test("1, 2, 3: Save and Open alike", () => {
    for (const kind of ["save", "open"] as const) {
      for (const path of ASK) expect([path, verdict(file(path), inPanel(PROGRAMS.TextEdit, kind))]).toEqual([path, { ask: "protected-app", name: "TextEdit" }]);
      for (const path of NEVER) expect([path, verdict(file(path), inPanel(PROGRAMS.TextEdit, kind))]).toEqual([path, { refuse: "never" }]);
      for (const path of FREE) expect([path, verdict(file(path), inPanel(PROGRAMS.TextEdit, kind))]).toEqual([path, GO]);
    }
  });

  test("the home folder written out, by its other names and with an accent", () => {
    for (const home of [ctx.home, `/System/Volumes/Data${ctx.home}`, `/Volumes/Macintosh HD${ctx.home}`]) {
      expect([".claude/x", ".Claude-Manager/x", "Library/x", ".zshrc", "Documents/a"].map((p) => pathRule(`${home}/${p}`))).toEqual(["never", "never", "ask", "ask", "go"]);
    }
    process.env.HOME = "/Users/José";
    expect([pathRule("/users/josé/.claude/x"), pathRule("/Users/josé/a.txt"), pathRule("/Users/jose/a.txt")]).toEqual(["never", "go", "ask"]);
  });

  test("a browser is still asked for sending, and no yes opens the settings", () => {
    expect(said(file("~/Documents/a.txt"), inPanel(PROGRAMS.Chrome, "open"))).toBe("send");
    expect(said(file("~/.zshrc"), inPanel(PROGRAMS.Chrome, "open"))).toBe("send");
    expect(said(file("~/.zshrc"), inPanel(PROGRAMS.Chrome))).toBe("protected-app");
    const p = inPanel(PROGRAMS.TextEdit), never = file("~/.claude/settings.json"), asked = file("~/.zshrc");
    expect(judge(never, p, new Set([askKey(A, never, p)]), A)).toEqual({ refuse: "never" });
    expect(judge(asked, p, new Set([askKey(A, asked, p)]), A)).toEqual(GO);
    expect(said(file("~/.zprofile"), p)).toBe("protected-app");
    expect(askKey(A, asked, p)).not.toBe(askKey(A, file("~/.zprofile"), p));
  });
});

describe("files that run", () => {
  const opens = (over: Partial<Opens> = {}): Opens => ({ kind: "other", app: "setup thing", runs: true, ...over });
  const inFinder = (name: string, over: Partial<Probe> = {}, t: Partial<Target> = {}) => on(PROGRAMS.Finder, name, over, { role: "AXTextField", subrole: "", ...t });
  const row = { role: "AXRow", row: ["run.command", "4 KB"] };

  test("4: a double click in Finder, with and without what the helper says", () => {
    const icon = { role: "AXImage" };
    for (const o of [{}, { opens: opens({ app: "run.command" }) }]) {
      expect(verdict(click(2), inFinder("run.command", o, icon))).toEqual({ ask: "install", name: "run.command" });
      expect(verdict(click(2), inFinder("", o, row))).toEqual({ ask: "install", name: "run.command" });
      expect(verdict(click(2), inFinder("run.command", { ...o, where: "desktop" }, icon))).toEqual({ ask: "install", name: "run.command" });
    }
    expect(verdict(click(2), inFinder("setup thing", { opens: opens() }, icon))).toEqual({ ask: "install", name: "setup thing" });
    const known: [string, Partial<Probe>][] = [["Letter.pages", {}], ["Letter.pages", { opens: { kind: "file" } }], ["Photos", { opens: { kind: "folder" } }], ["Passwords", { opens: { kind: "folder", app: "Passwords" } }],
      ["old.sh", { opens: { kind: "folder" } }], ["Pages", { opens: { kind: "program", app: "Pages", bundleId: "com.apple.iWork.Pages" } }]];
    for (const [name, over] of known) expect([name, verdict(click(2), inFinder(name, over, icon))]).toEqual([name, GO]);
  });

  test("the keys and menus that open the selected items", () => {
    const item = (name: string, o?: Opens) => inFinder(name, o ? { opens: o } : {}, { role: "AXMenuItem" });
    for (const a of [key("cmd+o"), key("cmd+down")]) {
      expect(verdict(a, inFinder("Downloads", { opens: opens(), effect: "Open" }, { role: "AXList" }))).toEqual({ ask: "install", name: "setup thing" });
      expect(said(a, inFinder("Downloads", { opens: { kind: "file" }, effect: "Open" }, { role: "AXList" }))).toBe("go");
    }
    for (const last of ["Open", "Open With", "Buka", "Buka Dengan"]) {
      expect([last, verdict(choose("File", last), item(last, opens()))]).toEqual([last, { ask: "install", name: "setup thing" }]);
      expect([last, verdict(click(), item(last, opens()))]).toEqual([last, { ask: "install", name: "setup thing" }]);
      expect([last, said(click(), item(last, { kind: "folder" }))]).toEqual([last, "go"]);
    }
    for (const last of ["Get Info", "Opening", "Copy"]) expect([last, said(choose("File", last), item(last, opens()))]).toEqual([last, "go"]);
  });

  test("5: a single click selects in Finder and opens elsewhere", () => {
    const pkg = { role: "AXLink" };
    expect(said(click(), on(PROGRAMS.Finder, "setup.pkg", { opens: opens() }, pkg))).toBe("go");
    expect(verdict(click(), on(PROGRAMS.Chrome, "setup.pkg", {}, pkg))).toEqual({ ask: "install", name: "setup.pkg" });
    expect(verdict(click(), on(PROGRAMS.Chrome, "", {}, { role: "AXRow", row: ["Setup.PKG", "Done"] }))).toEqual({ ask: "install", name: "Setup.PKG" });
    expect(said(click(1, { button: "right" }), on(PROGRAMS.Chrome, "setup.pkg", {}, pkg))).toBe("go");
    for (const name of ["photo.png", "Letter.pdf", "pkg", "run.command history"]) expect([name, said(click(), on(PROGRAMS.Chrome, name, {}, pkg))]).toEqual([name, "go"]);
  });

  test("a link to a script is a page, one to an installer is a download", () => {
    const link = { role: "AXLink" };
    for (const count of [1, 2, 3] as const) {
      for (const name of ["main.py", "setup.sh", "allegro.pl", "tool.rb"]) {
        expect([name, count, verdict(click(count), on(PROGRAMS.Chrome, name, {}, { ...link, row: [name, "2 days ago"] }))]).toEqual([name, count, GO]);
        for (const role of ["AXRow", "AXCell", "AXButton", "AXImage"]) expect([name, role, verdict(click(count), on(PROGRAMS.Chrome, name, {}, { role }))]).toEqual([name, role, { ask: "install", name }]);
      }
      for (const name of ["setup.pkg", "run.command", "x.terminal", "a.workflow", "b.scpt", "c.mobileconfig", "d.fileloc"]) expect([name, verdict(click(count), on(PROGRAMS.Chrome, name, {}, link))]).toEqual([name, { ask: "install", name }]);
    }
    for (const role of ["AXLink", "AXImage"]) expect(verdict(click(2), on(PROGRAMS.Finder, "main.py", { opens: opens({ app: "main.py" }) }, { role }))).toEqual({ ask: "install", name: "main.py" });
  });

  test("a text field and picking a row stay as they were", () => {
    for (const count of [1, 2, 3] as const) expect(said(click(count), on(PROGRAMS.TextEdit, "run.command", {}, { role: "AXTextArea" }))).toBe("go");
    expect(said({ verb: "pick", snap: "s", at: { ref: 1 }, rows: ["run.command"] }, inFinder("Files", { opens: opens() }, { role: "AXOutline" }))).toBe("go");
  });
});

describe("password managers", () => {
  const ALL = [["1Password", "com.1password.1password"], ["1Password 7", "com.agilebits.onepassword7"], ["Bitwarden", "com.bitwarden.desktop"], ["Passwords", "com.apple.Passwords"], ["Keychain Access", "com.apple.keychainaccess"],
    ["KeePassXC", "org.keepassxc.keepassxc"], ["LastPass", "com.lastpass.lastpassmacdesktop"], ["Dashlane", "com.dashlane.dashlanephonefinal"], ["Proton Pass", "me.proton.pass.electron"], ["Enpass", "in.sinew.Enpass-Desktop"],
    ["NordPass", "com.nordpass.macos.NordPass"], ["Strongbox", "com.markmcguill.strongbox"], ["MacPass", "com.hicknhacksoftware.MacPass"]] as const;

  test("6: every act is refused, wherever the program stands", () => {
    for (const [app, bundleId] of ALL) {
      expect([app, neverApp(bundleId, "x"), neverApp("x", app)]).toEqual([app, true, true]);
      const front = { pid: 3, app, bundleId, title: "Vault", windowId: 3 };
      for (const a of [click(), key("cmd+c"), { verb: "hover", snap: "s", at: { ref: 1 } }, { verb: "window", snap: "s", op: "left" }] as Act[]) expect([app, said(a, on({ app, bundleId }, "Copy"))]).toEqual([app, "never"]);
      expect(said(click(), on(PROGRAMS.Finder, app, { opens: { kind: "program", app, bundleId } }))).toBe("never");
      expect(said(key("a"), on(PROGRAMS.TextEdit, "x", { owner: front }))).toBe("never");
      expect(said(drag, on(PROGRAMS.TextEdit, "x", { to: target("y"), end: front }))).toBe("never");
    }
  });

  test("6: a page with that word is a page, and a like name is no such program", () => {
    expect(said(click(), on(PROGRAMS.Safari, "Pricing", { title: "1Password pricing" }))).toBe("go");
    expect([neverApp("com.1passwordx.app", "1Passwordx"), neverApp("com.apple.finder", "Finder"), neverApp("com.bitwardenfan", "Bitwarden notes")]).toEqual([false, false, false]);
  });

  const run = async (r: ReturnType<typeof makeRig>, text: string) => {
    const got = parseSteps(text, { readSvg: () => "" });
    if (!got.ok) throw new Error(got.error);
    const going = r.broker.agent({ agent: A, do: "run", steps: withNeeds(got.steps) });
    await r.rig.advance(12_000);
    return going;
  };

  test("6: app, a look and a list are refused also while the helper does not know the program", async () => {
    const r = makeRig();
    r.rig.apps.Bitwarden = { name: "Bitwarden", bundleId: "com.bitwarden.desktop", path: "/Applications/Bitwarden.app" };
    const opened = await run(r, 'app "Bitwarden"');
    expect(opened).toMatchObject({ run: { done: [], stop: { why: { refused: "never" } } } });
    expect(r.rig.opened).toEqual([]);

    const vault = { app: "Bitwarden", bundleId: "com.bitwarden.desktop" };
    const s = makeRig();
    s.rig.on.see = () => ({ snap: { id: "x", ...vault, windowId: 1, title: "Vault", display: {}, nodes: [], image: "cGlj" } });
    s.rig.front = { pid: 1, ...vault, title: "Vault", windowId: 1 };
    const looked = await s.broker.agent({ agent: A, do: "see", image: true });
    expect([why(looked), "snap" in looked]).toEqual(["never", false]);
    expect(await run(s, 'click "Copy password"')).toMatchObject({ run: { done: [], stop: { why: { refused: "never" } } } });
    expect([s.rig.count("find"), s.rig.count("act")]).toEqual([0, 0]);
  });
});

describe("pasted files", () => {
  test("7: they ask where they may leave the Mac, also in a text field", () => {
    const paste = (program: Partial<Probe>, over: Partial<Probe> = { pastes: "files" }, t: Partial<Target> = { role: "AXTextArea" }) => on(program, "Message", over, t);
    const menu = { role: "AXMenuItem" };
    for (const program of [PROGRAMS.Chrome, PROGRAMS.Mail, { app: "Thing", bundleId: "org.thing", title: "" }]) {
      expect(verdict(key("cmd+v"), paste(program))).toEqual({ ask: "send", name: program.app });
      expect(said(choose("Edit", "Paste"), paste(program, { pastes: "files" }, menu))).toBe("send");
      expect(said(click(), paste(program, { pastes: "files" }, menu))).toBe("send");
      expect(said(key("cmd+v"), paste(program, {}))).toBe("go");
    }
    for (const program of [PROGRAMS.Finder, PROGRAMS.Pages, PROGRAMS.Figma]) expect(said(key("cmd+v"), paste(program))).toBe("go");
    const text = paste(PROGRAMS.Mail, {}), files = paste(PROGRAMS.Mail);
    expect(askKey(A, key("cmd+v"), text)).not.toBe(askKey(A, key("cmd+v"), files));
  });
});

test("8: words that ask, and those that only look like them", () => {
  const ASKED = { sign: ["Approve"], send: ["Comment", "Add comment", "Komentar", "Call", "Call now", "Video call", "Audio call", "Voice call", "Panggil", "Telepon", "Merge pull request", "Confirm merge", "Squash and merge", "Rebase and merge"], pay: ["Book now", "Reserve now", "Book"] };
  for (const [risk, names] of Object.entries(ASKED)) for (const name of names) expect([name, verdict(click(), on(PROGRAMS.Safari, name))]).toEqual([name, { ask: risk, name } as never]);
  for (const name of ["Comments", "Call log", "Facebook", "Merge Cells", "Address book", "Merge", "Upload", "Done", "Komentar terbaru", "Notebook"]) expect([name, said(click(), on(PROGRAMS.Safari, name))]).toEqual([name, "go"]);
});

test("9: a number to call is no address", () => {
  const enter = (text: string) => said(key("enter"), on(PROGRAMS.Safari, "Address and search", { enterIn: { web: false, text } }, { role: "AXTextField" }));
  for (const text of ["tel:112", "sms:0812", "javascript:1/alert(1)", "facetime:1", "example.com:123456", "a.b:1@x"]) expect([text, enter(text)]).toEqual([text, "enter"]);
  for (const text of ["localhost:3000", "LOCALHOST:3000/x", "192.168.1.4:8080", "example.com:8443/x", "example.com:8443?q=1", "[::1]:3000", "https://example.com", "weather today"]) expect([text, enter(text)]).toEqual([text, "go"]);
});

test("programs that build, script or change the Mac are asked", () => {
  for (const id of ["com.apple.dt.Xcode", "com.jetbrains.intellij.ce", "com.google.android.studio", "com.sublimetext.4", "com.vscodium", "com.exafunction.windsurf", "co.zeit.hyper", "org.tabby", "com.raycast.macos", "com.runningwithcrayons.Alfred",
    "com.apple.installer", "com.apple.DiskUtility", "com.apple.ActivityMonitor"]) expect([id, protectedApp(id, "x"), said(click(), on({ app: "x", bundleId: id }, "Reload"))]).toEqual([id, true, "protected-app"]);
  for (const name of ["Xcode", "Android Studio", "Sublime Text", "VSCodium", "Windsurf", "Hyper", "Tabby", "Raycast", "Alfred", "Installer", "Disk Utility", "Activity Monitor", "PyCharm"]) expect([name, protectedApp("x", name)]).toEqual([name, true]);
  expect(protectedApp("com.apple.finder", "Hyperlink")).toBe(false);
});

test("a menu item that sleeps, locks or ends by force asks in any program", () => {
  const item = (name: string) => on(PROGRAMS.TextEdit, name, {}, { role: "AXMenuItem" });
  for (const name of ["Sleep", "Lock Screen", "Force Quit…", "Force Quit...", "Tidur", "Tidurkan", "Kunci Layar", "Paksa Keluar…"]) {
    expect([name, verdict(click(), item(name))]).toEqual([name, { ask: "protected-app", name: name.replace("…", "...") }]);
    expect([name, said(choose("App", name), item(name))]).toEqual([name, "protected-app"]);
  }
  for (const name of ["Quit Safari", "Sleep Timer", "Quit TextEdit"]) expect([name, said(click(), item(name))]).toEqual([name, "go"]);
  expect(said(click(), on(PROGRAMS.TextEdit, "Sleep"))).toBe("go"); // a button, such as a song
});

test("10: a drop on a Dock icon goes once its program is known and sends nothing", () => {
  const drop = (o?: Opens, role = "AXDockItem") => on(PROGRAMS.Finder, "photo.png", { to: target("Icon", { role }), end: { pid: 5, app: "Dock", bundleId: "com.apple.dock", title: "", windowId: 5 }, ...(o ? { opens: o } : {}) }, { role: "AXImage" });
  const program = (app: string, bundleId?: string, category?: string): Opens => ({ kind: "program", app, bundleId, category });
  const productivity = "public.app-category.productivity";
  expect(said(drag, drop(program("Pages", "com.apple.iWork.Pages", productivity)))).toBe("go");
  expect(said(drag, drop(program("Slack", "com.tinyspeck.slackmacgap", "public.app-category.business")))).toBe("send");
  expect(said(drag, drop(program("Chatty", "org.chatty", "public.app-category.social-networking")))).toBe("send");
  for (const o of [undefined, program("Pages", "com.apple.iWork.Pages"), program("Thing", undefined, productivity), { kind: "folder", category: productivity } as Opens]) expect([o, said(drag, drop(o))]).toEqual([o, "send"]);
  expect(said(drag, drop(program("Pages", "com.apple.iWork.Pages", productivity), "AXMenuBarItem"))).toBe("send");
  expect(said(drag, drop(program("Terminal", "com.apple.Terminal", "public.app-category.utilities")))).toBe("protected-app");
});

test("a yes covers none of the other cases, and what cannot be read is refused", () => {
  const p = (o: object) => on(PROGRAMS.Finder, "x", { opens: { kind: "other", app: "x", ...o } }, { role: "AXImage" });
  const keys = [p({}), p({ runs: true }), p({ category: "a" }), p({ category: "b" })].map((q) => askKey(A, click(2), q));
  expect(new Set(keys).size).toBe(4);
  for (const over of [{ pastes: "text" }, { pastes: 1 }, { opens: { kind: "file", runs: "yes" } }, { opens: { kind: "program", category: 5 } }]) expect([over, verdict(click(), on(PROGRAMS.Finder, "x", over as never))]).toEqual([over, { refuse: "helper" }]);
});

test("the path of a file is asked with it, and kept nowhere", async () => {
  const r = makeRig({});
  r.rig.probe = on(PROGRAMS.TextEdit, "", { panel: { kind: "save", button: "Save" } }, { role: "AXSheet" });
  r.rig.on.hello = () => ({ version: "1", grants: { ax: true, screen: true }, speaks: 2 });
  const got = [];
  for (const path of ["~/.claude/geheim.json", "~/.geheim"]) got.push(await act(r, { verb: "file", snap: await see(r), path }));
  expect(why(got[0]!)).toBe("never");
  expect(JSON.stringify(got[0])).not.toContain("geheim");
  expect(got[1]).toMatchObject({ held: { risk: "protected-app", name: "TextEdit" } });
  expect(JSON.stringify([r.rig.audits, r.rig.note, logged])).not.toContain("geheim");
  expect(r.rig.count("act")).toBe(0);
});
