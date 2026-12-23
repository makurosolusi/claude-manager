// `claude-manager open --app`: which app, browser window or plain browser is used on each system, and what happens when the service is off.
import { describe, expect, test } from "bun:test";
import { CliError } from "../src/cli.error.ts";
import { runOpen } from "../src/commands/open.command.ts";
import { appIdOf, appWay, type AppIo } from "../src/commands/open.app.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const URL_ = "http://127.0.0.1:5757/";
const ID = appIdOf(URL_);
const io = (over: Partial<AppIo>): AppIo => ({
  platform: "darwin", env: {}, home: "/h", list: () => [], read: () => null, exists: () => false, which: () => null,
  findApp: () => null, defaultBrowser: async () => "com.apple.safari", ...over,
});
/** A folder tree as `list` reads it. */
const tree = (dirs: Record<string, string[]>) => (dir: string) => dirs[dir] ?? [];

test("the app id is the one Chromium makes from the app's address", () => {
  expect(appIdOf("http://127.0.0.1:5891/")).toBe("kdccngphhfjcnkncddbnoagiomefofoo"); // what Chrome 159 gave the app installed from there
  expect(appIdOf("http://localhost:5757/")).not.toBe(ID);
  expect(appIdOf("http://127.0.0.1:5758/")).not.toBe(ID);
});

describe("macOS", () => {
  const apps = "/h/Applications";
  const chromeApps = `${apps}/Chrome Apps.localized`;
  test("an installed Chrome, Edge or Brave app of this address is opened, whatever it is called", async () => {
    const plists: Record<string, string> = { [`${chromeApps}/Other.app`]: "com.google.Chrome.app.aaaa", [`${chromeApps}/My manager.app`]: `com.google.Chrome.app.${ID}` };
    const way = await appWay(URL_, io({ list: tree({ [apps]: ["Chrome Apps.localized"], [chromeApps]: ["Other.app", "My manager.app"] }), read: (f) => plists[f.replace("/Contents/Info.plist", "")] ?? null }));
    expect(way).toEqual({ way: "installed", argv: ["open", "-a", `${chromeApps}/My manager.app`] });
  });
  test("a Safari app of this address too; one for another port is not it", async () => {
    const at = (port: number) => io({ list: tree({ [apps]: ["Manager.app"] }), read: () => `<string>com.apple.Safari.WebApp.1</string><string>http://127.0.0.1:${port}/</string>` });
    expect((await appWay(URL_, at(5757))).argv).toEqual(["open", "-a", `${apps}/Manager.app`]);
    expect((await appWay(URL_, at(57570))).way).toBe("browser");
  });
  test("our own macOS app is no web app", async () => {
    const own = io({ list: tree({ [apps]: ["claude-manager.app"] }), read: () => `<string>dev.makurosolusi.claude-manager</string><string>${URL_}</string>` });
    expect((await appWay(URL_, own)).way).toBe("browser");
  });
  test("else a window without browser bars: the default browser when it can, then Chrome, Edge, Brave", async () => {
    const both = (id: string) => (id === "com.google.chrome" ? "/Applications/Google Chrome.app" : id === "com.brave.browser" ? "/Applications/Brave Browser.app" : null);
    expect(await appWay(URL_, io({ findApp: both }))).toEqual({ way: "window", argv: ["open", "-na", "/Applications/Google Chrome.app", "--args", `--app=${URL_}`] });
    expect((await appWay(URL_, io({ findApp: both, defaultBrowser: async () => "com.brave.browser" }))).argv![2]).toBe("/Applications/Brave Browser.app");
  });
  test("an unreadable default browser is no reason to stop", async () => {
    const way = await appWay(URL_, io({ findApp: (id) => (id === "com.microsoft.edgemac" ? "/Applications/Microsoft Edge.app" : null), defaultBrowser: async () => { throw new Error("no plist"); } }));
    expect(way.argv![2]).toBe("/Applications/Microsoft Edge.app");
  });
  test("else the normal browser, with the reason", async () => {
    expect(await appWay(URL_, io({}))).toEqual({ way: "browser", why: "No Chrome, Edge or Brave here to open a window without browser bars; opened in your browser." });
  });
});

describe("Windows", () => {
  const env = { APPDATA: "C:\\R", LOCALAPPDATA: "C:\\L", ProgramFiles: "C:\\P", "ProgramFiles(x86)": "C:\\X" };
  const programs = "C:\\R\\Microsoft\\Windows\\Start Menu\\Programs";
  const win = (over: Partial<AppIo>) => io({ platform: "win32", env, ...over });
  test("the installed app's shortcut is opened, found by the app id inside it", async () => {
    const dirs = { [programs]: ["Edge thing.lnk", "Chrome Apps"], [`${programs}\\Chrome Apps`]: ["claude-manager.lnk"] };
    const way = await appWay(URL_, win({ list: tree(dirs), read: (f) => (f.endsWith("claude-manager.lnk") ? `--profile-directory=Default --app-id=${ID}` : "--app-id=zzz") }));
    expect(way).toEqual({ way: "installed", argv: ["explorer", `${programs}\\Chrome Apps\\claude-manager.lnk`] });
  });
  test("else Chrome, Edge or Brave where they are", async () => {
    const at = (path: string) => appWay(URL_, win({ exists: (p) => p === path }));
    for (const path of ["C:\\L\\Google\\Chrome\\Application\\chrome.exe", "C:\\X\\Microsoft\\Edge\\Application\\msedge.exe", "C:\\P\\BraveSoftware\\Brave-Browser\\Application\\brave.exe"]) {
      expect(await at(path)).toEqual({ way: "window", argv: [path, `--app=${URL_}`] });
    }
    expect((await at("nothing")).way).toBe("browser");
  });
});

describe("Linux", () => {
  const linux = (over: Partial<AppIo>) => io({ platform: "linux", env: { DISPLAY: ":0" }, ...over });
  test("the installed app's entry, else a browser on PATH", async () => {
    const entry = `chrome-${ID}-Default.desktop`;
    expect((await appWay(URL_, linux({ list: tree({ "/h/.local/share/applications": ["x.desktop", entry] }), which: (n) => `/usr/bin/${n}` }))).argv).toEqual(["/usr/bin/gtk-launch", entry.replace(".desktop", "")]);
    expect((await appWay(URL_, linux({ which: (n) => (n === "microsoft-edge" ? "/usr/bin/microsoft-edge" : null) }))).argv).toEqual(["/usr/bin/microsoft-edge", `--app=${URL_}`]);
    expect((await appWay(URL_, linux({}))).way).toBe("browser");
  });
});

describe("open --app", () => {
  const entry = (port: number) => ({ pid: process.pid, port, startedAt: "2026-12-23T00:00:00Z", version: "t", agentSession: null });
  async function app(args: string[], over: { port: number | null; way?: "installed" | "window" | "browser"; answers?: () => Promise<boolean> }) {
    const seen: string[] = [];
    const lines: string[] = [];
    let port = over.port;
    const way = over.way ?? "window";
    try {
      const code = await runOpen(["--app", ...args], {
        out: (t) => void lines.push(t), running: () => (port === null ? null : entry(port)), start: async () => { seen.push("start"); port = 5757; },
        answers: async (u) => { seen.push(`ask ${u}`); return (over.answers ?? (async () => true))(); },
        way: async (u) => { seen.push(`way ${u}`); return way === "browser" ? { way, why: "No browser." } : { way, argv: ["app", u] }; },
        launch: (argv) => void seen.push(argv.join(" ")), browse: (u) => { seen.push(`browse ${u}`); return true; }, isHeadless: () => false,
      });
      return { code, seen, text: lines.join("\n") };
    } catch (err) {
      if (!(err instanceof CliError)) throw err;
      return { code: err.exitCode, seen, text: err.message };
    }
  }
  test("a running dashboard: waits for its page, opens one window, says how", async () => {
    expect(await app([], { port: 5757 })).toEqual({ code: 0, seen: [`ask ${URL_}`, `way ${URL_}`, `app ${URL_}`], text: "Opened in its own window." });
    expect((await app([], { port: 5757, way: "installed" })).text).toBe("Opened the installed app.");
  });
  test("the service is off: it is started first", async () => {
    const r = await app([], { port: null });
    expect(r.seen).toEqual(["start", `ask ${URL_}`, `way ${URL_}`, `app ${URL_}`]);
    expect(r.text).toBe("The dashboard was not running; started it.\nOpened in its own window.");
  });
  test("only another copy runs on another port: the app keeps its one address", async () => {
    expect((await app([], { port: 5799 })).seen).toEqual(["start", `ask ${URL_}`, `way ${URL_}`, `app ${URL_}`]);
  });
  test("a page that never answers opens nothing", async () => {
    const r = await app([], { port: 5757, answers: async () => false });
    expect([r.code, r.seen]).toEqual([1, [`ask ${URL_}`]]);
    expect(r.text).toContain("claude-manager service status");
  });
  test("no such browser: the normal one, with one line why", async () => {
    const r = await app([], { port: 5757, way: "browser" });
    expect([r.seen.at(-1), r.text]).toEqual([`browse ${URL_}`, "No browser."]);
  });
  test("--json says which way; a page, --print or --list with --app is refused", async () => {
    expect(JSON.parse((await app(["--json"], { port: 5757 })).text)).toEqual({ ok: true, url: URL_, running: true, opened: true, way: "window" });
    for (const args of [["machine"], ["--print"], ["--list"], ["--tab", "x"]]) expect((await app(args, { port: 5757 })).code).toBe(2);
  });
});
