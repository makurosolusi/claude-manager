// All that touches this Mac, so that a test can stand in for it.
export interface Ran { code: number; out: string; err: string }
export interface Mac {
  run(argv: string[]): Promise<Ran>;
  /** Starts a process that outlives this one; returns its id. */
  spawn(argv: string[]): number;
  kill(pid: number): void;
  alive(pid: number): boolean;
  idleMs(): Promise<number>;
  locked(): Promise<boolean>;
  sleep(ms: number): Promise<void>;
  say(text: string): void;
}

/** It could not be judged or prepared; the message is the reason. */
export class Unjudged extends Error {}

export async function must(mac: Mac, argv: string[]): Promise<string> {
  const { code, out, err } = await mac.run(argv);
  if (code !== 0) throw new Unjudged(`${argv[0]!.split("/").pop()} ended with ${code}: ${err.trim()}`);
  return out;
}

export interface Process { pid: number; command: string }
/** column: "comm" is the program's path alone, "command" has its arguments too. */
export async function processes(mac: Mac, column: "comm" | "command"): Promise<Process[]> {
  const out = await must(mac, ["/bin/ps", "-axww", "-o", `pid=,${column}=`]);
  return out.split("\n").flatMap((line) => {
    const found = /^\s*(\d+)\s+(.*)$/.exec(line);
    return found ? [{ pid: Number(found[1]), command: found[2]! }] : [];
  });
}

export async function pidsOf(mac: Mac, program: string): Promise<number[]> {
  return (await processes(mac, "comm")).filter((p) => p.command.includes(`/${program}.app/Contents/MacOS/`)).map((p) => p.pid);
}

/** The main process of the Chrome that was started with this profile, never his own. */
export async function chromePids(mac: Mac, profile: string): Promise<number[]> {
  const flag = `--user-data-dir=${profile} `;
  return (await processes(mac, "command")).filter((p) => `${p.command} `.includes(flag) && !p.command.includes("--type=") && p.command.includes("/Contents/MacOS/Google Chrome ")).map((p) => p.pid);
}

const jxa = (mac: Mac, script: string) => must(mac, ["/usr/bin/osascript", "-l", "JavaScript", "-e", script]);
const ADDITIONS = "var app = Application.currentApplication(); app.includeStandardAdditions = true;";

export async function loudness(mac: Mac): Promise<number> {
  const out = (await jxa(mac, `${ADDITIONS} app.getVolumeSettings().outputVolume`)).trim();
  if (!/^\d+$/.test(out)) throw new Unjudged("macOS tells no loudness for the sound output");
  return Number(out);
}

export async function setLoudness(mac: Mac, value: number): Promise<void> {
  await jxa(mac, `${ADDITIONS} app.setVolume(null, { outputVolume: ${value} })`);
}

/** The programs whose documents clean can close one by one. */
export const DOCUMENT_PROGRAMS = ["TextEdit", "Preview", "Numbers"];
export interface Doc { name: string; path: string | null; modified: boolean }

// An unsaved document has no file: asking for it may throw, and then it is known by its name alone.
// TextEdit and Preview call the file "path", Numbers calls it "file". running() starts nothing.
// When "modified" cannot be read the document counts as modified, so that no text is thrown away.
const documentsScript = (program: string, then: string) => `var app = Application(${JSON.stringify(program)});
function read(d) {
  var path = null;
  try { var found = ${program === "Numbers" ? "d.file()" : "d.path()"}; if (found) path = String(found); } catch (e) { path = null; }
  var modified = true;
  try { modified = d.modified() !== false; } catch (e) { modified = true; }
  return { name: String(d.name()), path: path, modified: modified };
}
var count = app.running() ? app.documents.length : 0;
${then}`;

export async function documents(mac: Mac, program: string): Promise<Doc[]> {
  return JSON.parse(await jxa(mac, documentsScript(program, "var all = []; for (var i = 0; i < count; i++) all.push(read(app.documents[i])); JSON.stringify(all)"))) as Doc[];
}

/** Without saving. From the last one down, so that closing one does not move those still to be looked at. */
export async function closeDocuments(mac: Mac, program: string, docs: Doc[]): Promise<void> {
  const then = `var close = ${JSON.stringify(docs)};
for (var i = count - 1; i >= 0; i--) {
  var one = read(app.documents[i]);
  if (close.some(function (c) { return c.name === one.name && c.path === one.path && c.modified === one.modified; })) app.documents[i].close({ saving: "no" });
}`;
  await jxa(mac, documentsScript(program, then));
}

export interface Rect { x: number; y: number; w: number; h: number }
export interface Screen { windows: (Rect & { pid: number })[]; screens: Rect[] }
// Screens are given as their usable part, counted from the top left like the windows.
const WINDOWS = `ObjC.import("AppKit"); ObjC.import("CoreGraphics");
var list = ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo($.kCGWindowListOptionOnScreenOnly, 0)));
var all = $.NSScreen.screens.js, top = all[0].frame.size.height;
JSON.stringify({
  windows: list.filter(function (w) { return w.kCGWindowLayer === 0; }).map(function (w) { var b = w.kCGWindowBounds; return { pid: w.kCGWindowOwnerPID, x: b.X, y: b.Y, w: b.Width, h: b.Height }; }),
  screens: all.map(function (s) { var v = s.visibleFrame; return { x: v.origin.x, y: top - v.origin.y - v.size.height, w: v.size.width, h: v.size.height }; }),
})`;

export async function screen(mac: Mac): Promise<Screen> {
  const seen = JSON.parse(await jxa(mac, WINDOWS)) as Screen;
  return { ...seen, windows: seen.windows.filter((w) => w.w > 100 && w.h > 100) };
}

export async function frontApp(mac: Mac): Promise<string> {
  const asn = (await must(mac, ["/usr/bin/lsappinfo", "front"])).trim();
  const id = /="([^"]+)"/.exec(await must(mac, ["/usr/bin/lsappinfo", "info", "-only", "bundleid", asn]))?.[1];
  if (!id) throw new Unjudged("lsappinfo does not say which program is in front");
  return id;
}

/** The real Mac. idleMs and locked are copied from scripts/desktop.sweep.ts, which does not export them. */
export const thisMac: Mac = {
  async run(argv) {
    const p = Bun.spawn(argv, { stdin: "ignore", stdout: "pipe", stderr: "pipe" });
    const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
    return { code, out, err };
  },
  spawn(argv) {
    const p = Bun.spawn(argv, { stdin: "ignore", stdout: "ignore", stderr: "ignore", detached: true });
    p.unref();
    return p.pid;
  },
  kill(pid) {
    try {
      process.kill(pid, "SIGTERM");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ESRCH") throw new Error(`process ${pid} could not be ended: ${(e as Error).message}`);
    }
  },
  alive(pid) {
    try {
      process.kill(pid, 0);
      return true;
    } catch (e) {
      return (e as NodeJS.ErrnoException).code === "EPERM";
    }
  },
  async idleMs() {
    const ns = /"HIDIdleTime" = (\d+)/.exec(await Bun.$`ioreg -c IOHIDSystem -d 4`.text())?.[1];
    if (!ns) throw new Error("ioreg does not say when this Mac was last used (HIDIdleTime)");
    return Number(ns) / 1e6;
  },
  async locked() {
    const users = JSON.parse(await Bun.$`ioreg -n Root -d1 -a | plutil -extract IOConsoleUsers json -o - -`.text()) as { CGSSessionScreenIsLocked?: boolean }[];
    return users.some((u) => u.CGSSessionScreenIsLocked === true);
  },
  sleep: Bun.sleep,
  say: (text) => console.log(text),
};
