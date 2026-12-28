import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { badSteps } from "../src/desktop/desktop.gate.ts";
import type { ActResult, RunView, Step } from "../src/desktop/desktop.types.ts";
import { type AppsDeps, findApp, type FoundApp } from "../src/server/desktop.apps.ts";
import { A, makeRig, NEVER, probeOf, type Rig, settle, why } from "./desktop.rig.ts";
import { useTempHome } from "./test.home.ts";

// `app "Name"`: finding an app of this Mac and bringing it to the front. No test opens a program.

useTempHome();
const saved = { error: console.error, warn: console.warn };
let logged: string[] = [];
let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "cm-apps-"));
  logged = [];
  console.error = console.warn = (...a: unknown[]) => void logged.push(a.join(" "));
});
afterEach(() => {
  Object.assign(console, saved);
  rmSync(root, { recursive: true, force: true });
});

/** A bundle on the disk; its id is what the fake plutil reads. */
function bundle(path: string): string {
  mkdirSync(join(root, path, "Contents"), { recursive: true });
  writeFileSync(join(root, path, "Contents", "Info.plist"), "x");
  return join(root, path);
}
const asked: string[][] = [];
beforeEach(() => void (asked.length = 0));
const run: AppsDeps["run"] = async (cmd) => {
  asked.push(cmd);
  return { code: 0, out: "com.example.app\n", err: "" };
};
const tree = (): Partial<AppsDeps> => ({ folders: [{ path: join(root, "Applications"), deep: true }, { path: join(root, "System") }, { path: join(root, "none") }], apps: [], run });

// ---- findApp ----

test("finds by the name in any case, with or without .app, also one folder down", async () => {
  const safari = bundle("Applications/Safari.app"), nested = bundle("Applications/Tools/Paint Box.app");
  bundle("Applications/Tools/Deeper/Hidden.app");
  bundle("System/Tools/Flat.app");
  const found = { name: "Safari", path: safari, bundleId: "com.example.app" };
  for (const name of ["Safari", "safari", " SAFARI ", "Safari.app"]) expect(await findApp(name, tree())).toEqual(found);
  expect(asked[0]!.at(-1)).toBe(join(safari, "Contents", "Info.plist"));
  expect(await findApp("paint box", tree())).toMatchObject({ path: nested });
  for (const name of ["Hidden", "Flat"]) expect(await findApp(name, tree())).toEqual({ similar: [] });
});

test("a link to a bundle elsewhere counts, a hidden file does not", async () => {
  const real = bundle("elsewhere/Linked.app");
  mkdirSync(join(root, "Applications", "Tools"), { recursive: true });
  symlinkSync(real, join(root, "Applications", "Linked.app"));
  writeFileSync(join(root, "Applications", "Tools", "._Ghost.app"), "");
  expect(await findApp("linked", tree())).toMatchObject({ name: "Linked", path: join(root, "Applications", "Linked.app") });
  expect(await findApp("Ghost", tree())).toEqual({ similar: [] });
});

test("an app whose Info.plist cannot be read is an error with its path, not an unknown app", async () => {
  const broken = bundle("Applications/Broken.app");
  for (const ran of [{ code: 1, out: "", err: "no such key" }, { code: 0, out: "\n", err: "" }]) {
    await expect(findApp("Broken", { ...tree(), run: async () => ran })).rejects.toThrow(`read the bundle id of ${broken}`);
  }
});

test("an unknown name: up to five similar ones, and nothing is read or run", async () => {
  for (const n of ["Safari", "Safe", "Notes", "Safari Beta", "Saf1", "Saf2", "Saf3"]) bundle(`Applications/${n}.app`);
  expect(await findApp("safar", tree())).toEqual({ similar: ["Saf1", "Saf2", "Saf3", "Safari", "Safari Beta"] });
  for (const name of ["", " ", ".app"]) expect(await findApp(name, tree())).toEqual({ similar: [] });
  for (const name of ["../Applications/Safari", "-a", "/Applications/Safari"]) expect(await findApp(name, tree())).toHaveProperty("similar");
  expect(asked).toEqual([]);
});

test("Finder is known, the other programs of its folder are not", async () => {
  expect(await findApp("Finder", { run })).toEqual({ name: "Finder", path: "/System/Library/CoreServices/Finder.app", bundleId: "com.example.app" });
  expect(await findApp("CoreServicesUIAgent", { run })).toHaveProperty("similar");
});

// ---- the step ----

const app = (name: string, line = 1): Step => ({ line, text: `app "${name}"`, do: "app", name });
const press = (name: string, line: number): Step => ({ line, text: "click", do: "act", act: { verb: "click", at: { name } } });
const NOTES: FoundApp = { name: "Notes", bundleId: "com.apple.Notes", path: "/Applications/Notes.app" };
const notes = { pid: 9, app: "Notes", bundleId: "com.apple.Notes", title: "All", windowId: 5 };
const list = (r: Rig, ...steps: Step[]) => r.broker.agent({ agent: A, do: "run", steps });
function runOf(got: ActResult): RunView {
  if (!got.ok || !got.run) throw new Error(`no list: ${JSON.stringify(got)}`);
  return got.run;
}
const reason = (v: RunView) => (v.stop ? why(v.stop.why) : null);
const message = (v: RunView) => (v.stop!.why as { message: string }).message;
/** The opened app comes to the front at once. */
const comes = (r: Rig) => (r.rig.on.front = () => ({ front: r.rig.opened.length ? notes : r.rig.front }));

test("a path, an option or an empty name never gets as far as the broker", () => {
  for (const name of ["../x", "-a", "", "/Applications/Notes.app"]) expect(badSteps([app(name)])).toMatchObject({ line: 1, what: expect.stringContaining("An app is given by its name") });
});

test("the step does not turn a bad name into a path either; similar names are told", async () => {
  bundle("Applications/Notes.app");
  const r = makeRig({ findApp: (name) => findApp(name, tree()) });
  for (const name of ["../x", "-a", "", "Nope"]) expect(reason(runOf(await list(r, app(name))))).toBe("bad-input");
  expect(message(runOf(await list(r, app("Note"))))).toBe('There is no app "Note" on this Mac. Similar: Notes.');
  expect(r.rig.opened).toEqual([]);
});

test("any case, with or without .app: the same program; the steps after it work there", async () => {
  bundle("Applications/Notes.app");
  for (const name of ["notes", "Notes.app"]) {
    const r = makeRig({ findApp: (n) => findApp(n, { ...tree(), run: async () => ({ code: 0, out: "com.apple.Notes", err: "" }) }) });
    comes(r);
    r.rig.probe = probeOf("New", { pid: 9, app: "Notes", bundleId: "com.apple.Notes" });
    const got = runOf(await list(r, app(name), press("New", 2)));
    expect(got.stop).toBeUndefined();
    expect(r.rig.opened).toEqual([join(root, "Applications/Notes.app")]);
    expect(r.rig.last("find")).toMatchObject({ pid: 9 });
  }
});

test("already in front: nothing is opened, also when only its bundle says so", async () => {
  const r = makeRig();
  r.rig.apps["Mail App"] = { name: "Mail App", bundleId: "com.apple.mail", path: "/Applications/Mail App.app" };
  for (const name of ["mail", "Mail.app", "com.apple.mail", "Mail App"]) expect(runOf(await list(r, app(name))).done).toEqual([{ line: 1, note: "already in front" }]);
  expect(r.rig.opened).toEqual([]);
});

test("an app agents may not touch: never, whether it has to be opened or is in front", async () => {
  const r = makeRig();
  const guarded = { name: "SecurityAgent", bundleId: "com.apple.securityagent", path: "/x/SecurityAgent.app" };
  r.rig.apps.SecurityAgent = guarded;
  expect(reason(runOf(await list(r, app("SecurityAgent"))))).toBe("never");
  r.rig.front = { ...r.rig.front, app: guarded.name, bundleId: guarded.bundleId };
  expect(reason(runOf(await list(r, app("SecurityAgent"))))).toBe("never");
  expect(r.rig.opened).toEqual([]);
  expect(r.rig.audits.filter((a) => a.verb !== "see")).toEqual([1, 2].map(() => ({ verb: "app", decision: "deny", agent: A, app: "SecurityAgent", note: "never" })));
});

test("an opened app that does not come to the front within 5 s: other-app, and its rest can go on", async () => {
  const r = makeRig();
  r.rig.apps.Notes = NOTES;
  const going = list(r, app("Notes"), press("New", 2));
  await settle();
  await r.rig.advance(4_000);
  expect(r.broker.view().action).toEqual({ verb: "app", name: "Notes", app: "Notes", step: { n: 1, of: 2 } });
  await r.rig.advance(2_000);
  const got = runOf(await going);
  expect([reason(got), message(got)]).toEqual(["other-app", "Notes did not come to the front within 5 s."]);
  expect(r.rig.opened).toHaveLength(1);
  comes(r);
  r.rig.probe = probeOf("New", { pid: 9 });
  expect(runOf(await r.broker.agent({ agent: A, do: "rest" })).done).toEqual([{ line: 1, note: "already in front" }, { line: 2 }]);
});

test("an app that cannot be read or opened: the reason with its path in the log, and nothing is said to have happened", async () => {
  const r = makeRig({ findApp: async () => Promise.reject(new Error("read the bundle id of /Applications/Broken.app: exit 1")) });
  const got = runOf(await list(r, app("Broken")));
  expect(got.stop!.why).toEqual({ ok: false, refused: "other-app", message: "The app could not be looked up: read the bundle id of /Applications/Broken.app: exit 1." });
  const s = makeRig({ openApp: async () => Promise.reject(new Error("open /Applications/Notes.app: exit 1")) });
  s.rig.apps.Notes = NOTES;
  expect(message(runOf(await list(s, app("Notes"))))).toBe("Notes could not be opened.");
  expect(logged).toEqual(["desktop: read the bundle id of /Applications/Broken.app: exit 1", "desktop: open /Applications/Notes.app: exit 1"]);
});

test("Stop while an app is looked up or opened ends the list at once, and the queue goes on", async () => {
  for (const over of [{ findApp: () => NEVER }, { findApp: async () => NOTES, openApp: () => NEVER }]) {
    const r = makeRig(over);
    const going = list(r, app("Notes"));
    await settle();
    r.broker.stop();
    expect(reason(runOf(await going))).toBe("stopped");
    await r.broker.allow(true);
    expect(why(await r.broker.agent({ agent: A, do: "see", image: false }))).toBe("ok");
  }
});

test("another program comes to the front: other-app, unless the next step is an app", async () => {
  const r = makeRig();
  r.rig.apps.Notes = NOTES;
  // The first press brings Safari to the front.
  const safari = { ...r.rig.front, pid: 2, app: "Safari", bundleId: "com.apple.Safari" };
  const mail = r.rig.front;
  let on = mail;
  r.rig.on.act = () => ((on = safari), {});
  r.rig.on.front = () => ({ front: on });
  r.rig.on.probe = () => ({ probe: probeOf("Reload", { pid: on.pid, app: on.app, bundleId: on.bundleId }) });
  const got = runOf(await list(r, press("Name", 1), press("Close", 2)));
  expect([reason(got), got.done.length, r.rig.count("act")]).toEqual(["other-app", 1, 1]);
  on = mail;
  r.rig.on.front = () => ({ front: (on = r.rig.opened.length ? notes : on) });
  const then = runOf(await list(r, press("Name", 1), app("Notes", 2)));
  expect(then.stop).toBeUndefined();
  expect(r.rig.opened).toEqual([NOTES.path]);
});
