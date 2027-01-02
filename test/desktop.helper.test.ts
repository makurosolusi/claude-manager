import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compileHelper, DESKTOP_BIN, DESKTOP_TRIAL, helperVersion, SWIFT_FLAGS, swiftFiles } from "../scripts/build.desktop.ts";
import { connectHelper, type HelperError, type HelperEvent } from "../src/desktop/desktop.client.ts";
import { CLIPBOARD_BEHIND } from "../src/desktop/desktop.gate.ts";
import { UNDER_OTHER_TEXT } from "../src/desktop/desktop.words.ts";
import { restOf } from "../src/server/desktop.away.ts";
import { refusal } from "../src/server/desktop.say.ts";
import { STILL_THERE } from "../src/server/desktop.step.ts";

const MARKER = "CM_TRIAL_BUILD_NEVER_SHIPPED"; // only in native/desktop/trial/Trial.swift

describe("the committed helper", () => {
  const read = (name: string) => readFileSync(join(DESKTOP_BIN, name));

  test("was built from the committed sources (else run `bun run build:desktop` on a Mac)", () => {
    expect(read("version").toString().trim()).toBe(helperVersion());
    expect(read("binary.sha256").toString().trim()).toBe(createHash("sha256").update(read("helper")).digest("hex"));
  });

  test("is universal, small and complete", () => {
    expect(readdirSync(DESKTOP_BIN).sort()).toEqual(["AppIcon.icns", "Info.plist", "binary.sha256", "helper", "version"]);
    expect(readdirSync(DESKTOP_BIN).reduce((sum, name) => sum + statSync(join(DESKTOP_BIN, name)).size, 0)).toBeLessThanOrEqual(4 * 1024 * 1024);
    const helper = read("helper");
    expect(helper.readUInt32BE(0)).toBe(0xcafebabe);
    const cpus = Array.from({ length: helper.readUInt32BE(4) }, (_, i) => helper.readUInt32BE(8 + i * 20));
    expect(cpus.sort()).toEqual([0x01000007, 0x0100000c]); // x86_64, arm64
    expect(statSync(join(DESKTOP_BIN, "helper")).mode & 0o111).not.toBe(0);
    const plist = read("Info.plist").toString();
    for (const [key, value] of Object.entries({ CFBundleIdentifier: "com.makuro.claude-manager.desktop", CFBundleName: "claude-manager", CFBundleExecutable: "helper", LSMinimumSystemVersion: "14.0" }))
      expect(plist).toContain(`<key>${key}</key>\n  <string>${value}</string>`);
    expect(plist).toContain("<key>LSUIElement</key>\n  <true/>");
  });

  test("has no trial path", () => {
    expect(read("helper").includes(MARKER)).toBe(false);
    expect(SWIFT_FLAGS.join(" ")).not.toMatch(/(^| )-D|CM_TRIAL/);
    expect(swiftFiles().filter((path) => path.includes("trial"))).toEqual([]);
    expect(readFileSync(join(import.meta.dir, "../scripts/build.desktop.ts"), "utf8")).not.toContain("CM_TRIAL");
  });

  test("asks for the program in front in one place only, since macOS may answer with an old one", () => {
    expect(swiftFiles().flatMap((path) => readFileSync(path, "utf8").match(/\bfrontmostApplication\b/g) ?? [])).toHaveLength(1);
  });

  test.skipIf(process.platform !== "darwin")("ends at once when launchd did not start it", () => {
    const p = Bun.spawnSync([join(DESKTOP_BIN, "helper")], { stderr: "pipe", timeout: 5000 });
    expect(p.exitCode).toBe(78);
    expect(p.stderr.toString()).toContain(`not started by launchd; version ${helperVersion()}`);
  });
});

// The same sources with a pretended Mac (native/desktop/trial/Trial.swift): no real input, tap, picture, window or question.
describe.skipIf(process.platform !== "darwin")("the helper's own logic", () => {
  let build = "", trial = "";
  beforeAll(async () => {
    build = mkdtempSync(join(tmpdir(), "cm-dt-"));
    trial = join(build, "trial");
    await compileHelper(trial, process.arch === "x64" ? "x86_64" : "arm64", build, "trialversion", [...swiftFiles(), ...swiftFiles(DESKTOP_TRIAL)], ["-Onone", "-D", "CM_TRIAL"]);
  }, 120_000);
  afterAll(() => rmSync(build, { recursive: true, force: true }));

  let dir = "", stop: (() => void)[] = [];
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "cm-ds-")); });
  afterEach(() => {
    for (const end of stop.splice(0)) end();
    rmSync(dir, { recursive: true, force: true });
  });

  const until = async (what: string, ok: () => boolean) => {
    for (let i = 0; i < 1000; i++) { if (ok()) return; await Bun.sleep(5); }
    throw new Error(`waited 5 s for: ${what}`);
  };
  const flag = (name: string) => writeFileSync(join(dir, name), "");
  const posted = (): any[] => (existsSync(join(dir, "posted.jsonl")) ? readFileSync(join(dir, "posted.jsonl"), "utf8").split("\n").slice(0, -1).map((line) => JSON.parse(line)) : []);
  const held = () => existsSync(join(dir, "held.json"));
  const path = () => join(dir, "h.sock");

  async function start(peer = String(process.pid)) {
    rmSync(path(), { force: true });
    const p = Bun.spawn([trial, `${MARKER}-serve`, path(), peer], { stderr: "pipe" });
    stop.push(() => p.kill(9));
    await until("the socket", () => existsSync(path()));
    return p;
  }
  async function dial() {
    const events: HelperEvent[] = [];
    // The trial is not signed; who may answer is tested in desktop.client.test.ts.
    const run = async () => ({ code: 0, out: `designated => certificate leaf = H"${"a".repeat(40)}"`, err: "" });
    const helper = await connectHelper((e) => events.push(e), { path: path(), run });
    stop.push(() => helper.close());
    const greeting = await helper.call<any>("hello");
    const code = (m: Parameters<typeof helper.call>[0], fields?: Record<string, unknown>) => helper.call(m, fields).then(() => "ok", (e: HelperError) => e.code);
    return { ...helper, events, code, greeting };
  }
  /** Sends raw bytes; resolves with what came back when the helper ended it, or after `ms` (long, for a busy Mac). */
  const raw = (bytes: Buffer, ms = 3000) => new Promise<{ closed: boolean; data: string }>((resolve) => {
    let data = "";
    const s = connect(path()), timer = setTimeout(() => { s.destroy(); resolve({ closed: false, data }); }, ms);
    s.on("connect", () => s.write(bytes));
    s.on("data", (d) => { data += d.toString("latin1"); });
    s.on("error", () => {});
    s.on("close", () => { clearTimeout(timer); resolve({ closed: true, data }); });
  });
  const frame = (body: string) => { const b = Buffer.from(body), head = Buffer.alloc(4); head.writeUInt32BE(b.length); return Buffer.concat([head, b]); };
  const drag = { act: { verb: "drag", snap: "s1", at: { ref: 0 }, to: { ref: 1 } }, expect: "h1" };
  const click = { act: { verb: "click", snap: "s1", at: { ref: 0 } }, expect: "h1" };
  const type = (text: string) => ({ act: { verb: "type", snap: "s1", text }, expect: "h1" });
  /** What a step answers: done once it went out, and a field or a box is read back. `worked`: a step behind, with the word for an older server. */
  const opened = { outcome: "done" }, worked = { ...opened, confirmed: true }, shown = { outcome: "done", proof: "text" }, sent = { outcome: "sent" }, other = { outcome: "other" };
  /** A click that is to leave a box ticked; the pretended box is, once the flag `ticked` is there. */
  const check = { ...click, set: true };

  test("every part does what it should", () => {
    const p = Bun.spawnSync([trial, `${MARKER}-self`], { timeout: 60_000 });
    const out = JSON.parse(p.stdout.toString()) as Record<string, boolean>;
    expect(Object.entries(out).filter(([, ok]) => !ok).map(([name]) => name)).toEqual([]);
    expect(Object.keys(out).length).toBeGreaterThanOrEqual(60);
    expect(readFileSync(trial).includes(MARKER)).toBe(true); // so its absence in the shipped one means something
  }, 65_000);

  test("places and windows are found, brought up and changed on a made-up Mac, and what is forbidden is never named", () => {
    const p = Bun.spawnSync([trial, `${MARKER}-place`], { timeout: 60_000 });
    const out = JSON.parse(p.stdout.toString()) as Record<string, boolean>;
    expect(Object.entries(out).filter(([, ok]) => !ok).map(([name]) => name)).toEqual([]);
    for (const i of [1, 2, 3, 4, 5, 6, 7, 8, 11, 14]) expect(Object.keys(out).some((name) => name.startsWith(`${i} `))).toBe(true); // each case of the plan
    expect(Object.keys(out).filter((name) => name.startsWith("several "))).toHaveLength(8); // one window of a program that has several
  }, 65_000);

  test("the whole text of a document, page, table or window is read, never a password or a window agents may not touch, on a made-up screen", () => {
    const p = Bun.spawnSync([trial, `${MARKER}-read`], { timeout: 60_000 });
    const out = JSON.parse(p.stdout.toString()) as Record<string, boolean>;
    expect(Object.entries(out).filter(([, ok]) => !ok).map(([name]) => name)).toEqual([]);
    for (const i of [7, 8, 9, 10, 11, 12]) expect(Object.keys(out).some((name) => name.startsWith(`${i} `))).toBe(true); // each case of the plan; 12: what has the keyboard
  }, 65_000);

  test("an Open or Save window is answered with a file, its default button once, and the path is said nowhere, on a made-up screen", () => {
    const p = Bun.spawnSync([trial, `${MARKER}-panel`], { timeout: 60_000 });
    const out = JSON.parse(p.stdout.toString()) as Record<string, boolean>;
    expect(Object.entries(out).filter(([, ok]) => !ok).map(([name]) => name)).toEqual([]);
    for (const i of [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 12, 13, 14, 15, 16, 17, 18, 19, 23, 24, 25, 26, 27, 28, 31, 32, 33, 34, 35, 40, 42, 43, 44, 45, 47]) expect(Object.keys(out).some((name) => name.startsWith(`${i} `))).toBe(true); // each case of the plan that is still the helper's
    expect(p.stderr.toString()).not.toContain("hidden-name");
  }, 65_000);

  test("a step in a page goes as if a person had done it, and a scroll goes to its end or to the only one of a name, on a made-up program", () => {
    const p = Bun.spawnSync([trial, `${MARKER}-page`], { timeout: 60_000 });
    const out = JSON.parse(p.stdout.toString()) as Record<string, boolean>;
    expect(Object.entries(out).filter(([, ok]) => !ok).map(([name]) => name)).toEqual([]);
    for (const i of [1, 3, 4, 6, 7, 8, 9, 10, 11, 12, 13, 14, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28]) expect(Object.keys(out).some((name) => name.startsWith(`${i} `))).toBe(true); // each case of the plan
  }, 65_000);

  test("a real page of WebKit hears of a date and a time, and its lists go to their ends, in an invisible window", () => {
    const p = Bun.spawnSync([trial, `${MARKER}-webkit`], { timeout: 60_000 });
    const out = JSON.parse(p.stdout.toString()) as Record<string, boolean>;
    if (out.untrusted || out.locked) return console.warn(`not checked: ${out.locked ? "the screen is locked" : "the program that runs the tests may not use Accessibility"}`);
    console.log(Object.entries(out).map(([name, ok]) => `${ok ? "right" : "WRONG"} ${name}`).join("\n")); // few Macs can run this: the log says what the page did
    expect(Object.entries(out).filter(([, ok]) => !ok).map(([name]) => name)).toEqual([]);
    for (const i of [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]) expect(Object.keys(out).some((name) => name.startsWith(`${i} `))).toBe(true);
  }, 65_000);

  test("the menu bar, the Dock, the desktop and notifications are worked in without raising anything, on a made-up screen", () => {
    const p = Bun.spawnSync([trial, `${MARKER}-zones`], { timeout: 60_000 });
    const out = JSON.parse(p.stdout.toString()) as Record<string, boolean>;
    expect(Object.entries(out).filter(([, ok]) => !ok).map(([name]) => name)).toEqual([]);
    for (const i of [3, 4, 5, 6, 7, 8, 9, 10, 12]) expect(Object.keys(out).some((name) => name.startsWith(`${i} `))).toBe(true); // each case of the plan
    for (const i of [1, 2, 4, 5, 6, 7, 8, 9, 10]) expect(Object.keys(out).some((name) => name.startsWith(`H${i} `))).toBe(true); // a Dock and menu bar that hide; a shown one is the cases above
  }, 65_000);

  test("all notifications are closed by their own action, and what stays is counted, on a made-up Notification Center", () => {
    const p = Bun.spawnSync([trial, `${MARKER}-clear`], { timeout: 60_000 });
    const out = JSON.parse(p.stdout.toString()) as Record<string, boolean>;
    expect(Object.entries(out).filter(([, ok]) => !ok).map(([name]) => name)).toEqual([]);
    for (const i of [1, 2, 3, 4, 5, 6, 7]) expect(Object.keys(out).some((name) => name.startsWith(`${i} `))).toBe(true); // each case of the plan that is the helper's
    expect(p.stderr.toString()).toBe("");
  }, 65_000);

  test("clear is judged first, goes on while the owner works, sends no input and leaves no word of a notification", async () => {
    flag("notifications"); // a made-up Notification Center: nothing here may reach the real one
    const p = await start(), h = await dial(), act = { verb: "clear", snap: "notifications" }, behind = { pid: 0, windowId: 0 };
    const probe = async () => (await h.call<any>("probe", { act, behind })).probe;
    const before = await probe();
    expect(before).toMatchObject({ app: "Notification Centre", bundleId: "com.apple.notificationcenterui", notifications: 3, title: "" });
    expect(JSON.stringify(before)).not.toContain("Secret");
    expect(await h.code("act", { act, behind })).toBe("bad-input");
    expect(await h.code("act", { act, behind, expect: "h1" })).toBe("changed");
    const cleared = h.call<any>("act", { act, behind, expect: before.hash });
    await Bun.sleep(200);
    p.kill("SIGUSR1"); // his hand
    expect(await cleared).toEqual({ outcome: "done", typed: 2 });
    expect(await probe()).toMatchObject({ hash: before.hash, spot: before.spot, notifications: 1 });
    expect(await h.call<any>("act", { act, behind, expect: before.hash })).toEqual({ outcome: "sent", typed: 0 });
    expect(posted()).toEqual([]);
    flag("locked");
    expect(await h.code("probe", { act, behind })).toBe("locked");
  }, 15_000);

  test("the badges in the Dock are read, and what could not be read is never told as no badge, on a made-up Dock", () => {
    const p = Bun.spawnSync([trial, `${MARKER}-badges`], { timeout: 60_000 });
    const out = JSON.parse(p.stdout.toString()) as Record<string, boolean>;
    expect(Object.entries(out).filter(([, ok]) => !ok).map(([name]) => name)).toEqual([]);
    for (const i of [1, 2, 3, 4, 5, 6, 7]) expect(Object.keys(out).some((name) => name.startsWith(`${i} `))).toBe(true); // each case of the plan; the next two tests have 8 and 9
  }, 65_000);

  // The dashboard's client does not know `badges` yet, so the time it may take is given here.
  const badges = (h: Awaited<ReturnType<typeof dial>>) => h.call<any>("badges" as "see", {}, 9000);
  const oneChat = { apps: [{ id: "com.example.chat", name: "Chat", badge: "3", social: false }], unread: [] };

  test("badges need Accessibility and nothing else, and leave no trace", async () => {
    const p = await start(), h = await dial();
    for (const name of ["locked", "no-tap", "no-screen", "secure"]) flag(name);
    expect(await h.code("stop")).toBe("ok");
    expect(await badges(h)).toEqual(oneChat);
    flag("no-ax");
    expect(await badges(h).catch((e: HelperError) => [e.code, e.message])).toEqual(["permission", "Accessibility is off."]);
    expect(posted()).toEqual([]);
    for (const name of ["asked", "looks", "renewed", "tree", "engine.jsonl"]) expect([name, existsSync(join(dir, name))]).toEqual([name, false]);
    expect(h.events).toEqual([]);
    h.close();
    await p.exited;
    expect(await new Response(p.stderr).text()).toBe("");
  });

  test("badges say that Accessibility is off only when it is, not when a program does not answer", async () => {
    await start();
    const h = await dial(), told = () => badges(h).catch((e: HelperError) => [e.code, e.message]);
    flag("front-hangs");
    expect(await h.code("see", { image: false })).toBe("permission"); // the check of all others stays
    expect(await told()).toEqual(oneChat);
    flag("dock-silent");
    expect(await told()).toEqual(["helper", "The program did not answer in time."]);
    flag("no-ax");
    expect(await told()).toEqual(["permission", "Accessibility is off."]);
  });

  test("badges and an agent's step do not wait for each other, and neither ends the other", async () => {
    await start();
    const h = await dial(), order: string[] = [];
    const dragging = h.code("act", drag).then((code) => (order.push("drag"), code));
    await until("the press", () => posted().some((e) => e.type === 1));
    expect(await badges(h)).toEqual(oneChat);
    expect(order).toEqual([]); // the drag still ran
    expect(await dragging).toBe("ok");
    expect(posted().at(-1).type).toBe(2);
    flag("dock-waits");
    const reading = badges(h).then((v) => (order.push("badges"), v));
    await until("the Dock to be asked", () => existsSync(join(dir, "dock-asked")));
    expect(await h.code("act", click)).toBe("ok");
    expect(order).toEqual(["drag"]);
    rmSync(join(dir, "dock-waits"));
    expect(await reading).toEqual(oneChat);
  });

  test("every road in an Open or Save window, Finder, Quick Look and a stack of the Dock says what it opens and where it goes, on a made-up screen", () => {
    const p = Bun.spawnSync([trial, `${MARKER}-roads`], { timeout: 60_000 });
    const out = JSON.parse(p.stdout.toString()) as Record<string, boolean>;
    const bad = Object.entries(out).filter(([, ok]) => !ok).map(([name]) => name);
    if (bad.length) console.error(p.stderr.toString());
    expect(bad).toEqual([]);
    // Each case of the plan the helper tells; C: what a click costs, S: the folder of a Save window, N: late answers, L: a stack shown as a list,
    // B: a window that does not tell its own button, R: a file told by a reference.
    for (const i of ["1", "4", "6", "9", "10", "11", "C", "S", "N", "L", "B", "R"]) expect(Object.keys(out).some((name) => name.startsWith(`${i} `))).toBe(true);
  }, 65_000);

  test("a drag into another window is let go only over the end that was judged, and else at its start, on a made-up screen", () => {
    const p = Bun.spawnSync([trial, `${MARKER}-across`], { timeout: 90_000 });
    const out = JSON.parse(p.stdout.toString()) as Record<string, boolean>;
    expect(Object.entries(out).filter(([, ok]) => !ok).map(([name]) => name)).toEqual([]);
    for (const i of [1, 2, 3, 4, 5, 8, 9, 10]) expect(Object.keys(out).some((name) => name.startsWith(`${i} `))).toBe(true); // each case of the plan that is the helper's
  }, 95_000);

  test("open menus, the menu bar and controls under their own parts are reached, and nothing that lies under something else, on a made-up screen", () => {
    const p = Bun.spawnSync([trial, `${MARKER}-reach`], { timeout: 60_000 });
    const out = JSON.parse(p.stdout.toString()) as Record<string, boolean>;
    expect(Object.entries(out).filter(([, ok]) => !ok).map(([name]) => name)).toEqual([]);
    for (const i of [1, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13]) expect(Object.keys(out).some((name) => name.startsWith(`${i} `))).toBe(true); // cases 2 and 3 are C18 and C17 of the engine
    // The server passes on only these very words.
    expect(readFileSync(join(import.meta.dir, "../native/desktop/Sight.swift"), "utf8")).toContain(`Refused(.covered, ${JSON.stringify(UNDER_OTHER_TEXT)})`);
  }, 65_000);

  test("the whole screen shows only windows that were judged, hides passwords, and names nothing it leaves out", () => {
    const p = Bun.spawnSync([trial, `${MARKER}-screen`], { timeout: 60_000 });
    const out = JSON.parse(p.stdout.toString()) as Record<string, boolean>;
    expect(Object.entries(out).filter(([, ok]) => !ok).map(([name]) => name)).toEqual([]);
    for (let i = 1; i <= 12; i++) expect(Object.keys(out).some((name) => name.startsWith(`${i} `))).toBe(true); // each case of the plan
  }, 65_000);

  test("the whole screen is refused without Accessibility and while the Mac is locked", async () => {
    await start();
    const h = await dial();
    flag("no-ax");
    expect(await h.code("screen")).toBe("permission");
    flag("locked");
    expect(await h.code("screen")).toBe("locked");
  });

  test("long lists and web pages are read by what the program says is in view, and nothing is left out unsaid", () => {
    const p = Bun.spawnSync([trial, `${MARKER}-listing`], { timeout: 60_000 });
    const out = JSON.parse(p.stdout.toString()) as Record<string, boolean>;
    expect(Object.entries(out).filter(([, ok]) => !ok).map(([name]) => name)).toEqual([]);
    for (let i = 1; i <= 12; i++) expect(Object.keys(out).some((name) => name.startsWith(`${i} `))).toBe(true); // each case of the plan
    for (let i = 1; i <= 9; i++) expect(Object.keys(out).some((name) => name.startsWith(`long ${i}: `))).toBe(true); // lists that do not say what is in view
  }, 65_000);

  test("the engine for windows behind others keeps its promises, first of all that nothing goes out after a cancel", () => {
    const p = Bun.spawnSync([trial, `${MARKER}-engine`], { timeout: 60_000 }), out = p.stdout.toString();
    if (p.exitCode !== 0) console.log(out, p.stderr.toString());
    expect(p.exitCode).toBe(0);
    expect(out.match(/^ok /gm)).toHaveLength(80);
  }, 65_000);

  test("a caller that is not the dashboard gets nothing, and does not keep the helper alive", async () => {
    const p = await start("real"); // the shipped peer check
    expect(await raw(frame('{"id":"1","m":"hello"}'))).toEqual({ closed: true, data: "" });
    expect(await p.exited).toBe(0);
    const lines = (await new Response(p.stderr).text()).trim().split("\n");
    expect(lines).toHaveLength(1);
    expect(lines[0]).toEndWith("refused a connection: not the dashboard");
  });

  test("answers hello, acts, and ends soon after the connection", async () => {
    const p = await start(), h = await dial();
    expect(h.greeting).toEqual({ version: "trialversion", speaks: 4, grants: { ax: true, screen: true }, stopped: false });
    expect(await h.call<any>("see", { image: false })).toEqual({ snap: { id: "s1", nodes: [] } });
    expect(await h.code("act", click)).toBe("ok");
    expect(posted().map((e) => e.type)).toEqual([5, 1, 2]);
    expect(await h.code("act", { act: { verb: "scroll", snap: "s1", at: { ref: 0 }, dx: 0, dy: 50 }, expect: "h1" })).toBe("ok");
    expect(posted().map((e) => [e.type, e.dy ?? null]).slice(3)).toEqual([[5, null], [22, -50]]);
    expect(posted().every((e) => e.mark && e.flags === 0)).toBe(true); // no modifier, not even the bit macOS puts into every new event
    h.close();
    expect(await p.exited).toBe(0);
  });

  describe("a part of a look, from the screen anew", () => {
    // `s1` shows all of a window at 100,50 of 1600x1000 points on a 2x display, in 1280x800 pixels: 1.25 points each.
    const part = (h: { call: any }, snap: string, px: unknown): Promise<any> => h.call("see", { image: true, area: { snap, px } }).then((r: any) => r.snap);

    test("is as sharp as the display, and a pixel of it is the right place on the screen", async () => {
      await start();
      const h = await dial(), snap = await part(h, "s1", [200, 100, 200, 100]);
      expect(snap.id).not.toBe("s1");
      expect(snap.view).toEqual({ frame: { x: 350, y: 175, w: 250, h: 125 }, px: [500, 250] });
      expect(await h.code("act", { act: { verb: "click", snap: snap.id, at: { px: [10, 10] } }, expect: "h1" })).toBe("ok");
      const press = posted().find((e) => e.type === 1);
      expect(Math.abs(press.x - 355.25)).toBeLessThanOrEqual(0.5);
      expect(Math.abs(press.y - 180.25)).toBeLessThanOrEqual(0.5);
      expect(await h.code("act", { act: { verb: "click", snap: snap.id, at: { px: [500, 10] } }, expect: "h1" })).toBe("bad-input");
      // A part of the part counts in the part's own pixels.
      expect((await part(h, snap.id, [100, 50, 200, 100])).view).toEqual({ frame: { x: 400, y: 200, w: 100, h: 50 }, px: [200, 100] });
    });

    test("has 1280 pixels at most on its longer side", async () => {
      await start();
      const h = await dial();
      expect((await part(h, "s1", [0, 0, 1280, 800])).view).toEqual({ frame: { x: 100, y: 50, w: 1600, h: 1000 }, px: [1280, 800] });
      expect((await part(h, "s1", [0, 0, 400, 800])).view).toEqual({ frame: { x: 100, y: 50, w: 500, h: 1000 }, px: [640, 1280] });
    });

    test("is cut to the picture, and refused when that leaves nothing", async () => {
      await start();
      const h = await dial();
      expect((await part(h, "s1", [1180, 760, 200, 100])).view).toEqual({ frame: { x: 1575, y: 1000, w: 125, h: 50 }, px: [250, 100] });
      for (const px of [[1280, 0, 100, 100], [5000, 5000, 10, 10], [1275, 0, 100, 100], [0, 0, 4, 4], [0, 0, 0, 0]])
        expect(await h.call("see", { image: true, area: { snap: "s1", px } }).then(() => "ok", (e: HelperError) => [e.code, e.message])).toEqual(["bad-input", "That leaves less than 8x8 pixels of the picture, which is 1280x800."]);
      for (const area of [{ snap: "s1", px: [-1, 0, 100, 100] }, { snap: "s1", px: [0, 0, -100, 100] }, { snap: "s1", px: [NaN, 0, 100, 100] }, { snap: "s1", px: [0, 0, 100] }, { snap: "s1" }, { px: [0, 0, 100, 100] }, "s1", null])
        expect([area, await h.code("see", { image: true, area })]).toEqual([area, "bad-input"]);
      expect(await h.code("see", { image: false, area: { snap: "s1", px: [0, 0, 100, 100] } })).toBe("bad-input");
    });

    test("of an old look or a window that moved: look again", async () => {
      await start();
      const h = await dial(), area = { snap: "s1", px: [0, 0, 100, 100] };
      expect(await h.code("see", { image: true, area: { ...area, snap: "gone" } })).toBe("see-first");
      flag("moved");
      expect(await h.code("see", { image: true, area })).toBe("changed");
      expect(await h.call<any>("see", { image: true })).toEqual({ snap: { id: "s1", nodes: [] } });
    });
  });

  test("bad frames and messages end in an error or a closed connection, never a crash", async () => {
    const p = await start();
    const big = Buffer.alloc(4); big.writeUInt32BE(8 * 1024 * 1024 + 1);
    for (const bytes of [big, Buffer.alloc(4), frame("{no json"), frame("[1]"), frame("\xff")]) expect(await raw(bytes)).toEqual({ closed: true, data: "" });
    expect((await raw(frame('{"m":"hello"}'), 1000)).data).toContain('"bad-input"');
    expect((await raw(frame('{"id":"1","m":"hell"}'), 1000)).data).toContain('"bad-input"');
    expect((await raw(Buffer.from([0, 0]), 300)).closed).toBe(false);
    const h = await dial();
    for (const [m, fields] of [["see", {}], ["see", { image: 1 }], ["read", { from: -1 }], ["read", { at: { px: [1, 1] }, snap: "s1" }], ["probe", {}], ["act", {}], ["act", { act: click.act }], ["ask-grant", { which: "all" }], ["card", {}], ["card", { ask: "a", kind: "ask", title: "T", lang: "en", until: 5 }], ["card-close", {}],
      ["act", { ...click, act: { ...click.act, at: { px: [1e300, 0] } } }], ["act", type("x".repeat(2001))], ["act", type("")]] as const) expect([m, await h.code(m as "see", fields)]).toEqual([m, "bad-input"]);
    for (const path of [undefined, "a.png", "/", "~/", "/a\nb", `/${"a".repeat(1024)}`]) expect(await h.code("act", { act: { verb: "file", snap: "s1", path }, expect: "h1" })).toBe("bad-input");
    expect(await h.code("act", { act: { verb: "file", snap: "s1", path: "/a" }, expect: "h1", behind: { pid: 4242, windowId: 7 } })).toBe("bad-input");
    expect(p.exitCode).toBe(null);
    expect(posted()).toEqual([]);
  });

  test("a Save window gets the folder and the name as keys, is pressed once, and answers what came of it; the path is in no file and no line", async () => {
    const p = await start(), h = await dial(), all: string[] = [];
    const file = { act: { verb: "file", snap: "s1", path: "~/Documents/hidden-name.txt" }, expect: "h1" };
    const keys = () => posted().filter((e) => e.type === 10).map((e) => (e.text && !(e.flags & 0x100000) ? e.text : e.key));
    const typed = ["~/Documents/", "hidden-name.txt"];
    const got = await h.call<any>("act", file);
    expect(got).toEqual({ outcome: "done", proof: "window-gone" });
    const text = keys().filter((k) => typeof k === "string" && k !== "\r").join("");
    expect(text).toBe(typed.join(""));
    expect(keys().filter((k) => k === 36 || k === "\r").length).toBe(1); // for the folder only
    flag("panel-asks");
    const asks = await h.call<any>("act", file);
    expect(asks).toEqual({ outcome: "sent", asks: { text: "It already exists. Replace it?", buttons: ["Cancel", "Replace"] } });
    rmSync(join(dir, "panel-asks"));
    flag("panel-stays");
    const before = posted().length, stopped = h.call("act", file).then(() => "ok", (e: HelperError) => { all.push(e.message); return e.code; });
    await until("the first key", () => posted().slice(before).some((e) => e.type === 10));
    expect(await h.code("stop")).toBe("ok");
    expect(await stopped).toBe("stopped");
    expect(await h.code("act", { ...file, expect: "h0" })).not.toBe("ok");
    const files = readdirSync(dir).filter((f) => f !== "posted.jsonl" && f !== "h.sock").map((f) => readFileSync(join(dir, f), "utf8")); // posted.jsonl is the trial's own record of the keys
    p.kill();
    for (const text of [...files, ...all, JSON.stringify([got, asks]), await new Response(p.stderr).text()]) expect(text).not.toMatch(/hidden-name|Documents/);
  });

  test("types 2,000 characters of every kind, complete and in order", async () => {
    await start();
    const h = await dial(), one = "é, 你好, 👨‍👩‍👧, a\n";
    const text = [...one.repeat(200)].slice(0, 2000).join("");
    expect(await h.call<any>("act", type(text))).toEqual({ ...opened, typed: 2000 });
    const downs = posted().filter((e) => e.type === 10);
    expect(downs.map((e) => (e.key === 36 ? "\n" : e.text)).join("")).toBe(text);
    expect(downs.every((e) => e.flags === 0 || e.flags === 256)).toBe(true);
  }, 15_000);

  test("lets go of the button when the connection drops", async () => {
    await start();
    const h = await dial();
    h.call("act", drag).catch(() => {});
    await until("the press", () => posted().some((e) => e.type === 1));
    expect(held()).toBe(true);
    h.close();
    await until("the release", () => !held());
    const all = posted();
    await Bun.sleep(100);
    expect(posted()).toEqual(all); // nothing after it
    expect(all.slice(-2).map((e) => [e.type, e.x, e.y])).toEqual([[6, 100, 100], [2, 100, 100]]); // back to its start, dropped on nothing
  });

  test("a killed helper's button is let go by the next one, before anything else", async () => {
    const p = await start(), h = await dial();
    h.call("act", drag).catch(() => {});
    await until("the press", () => posted().some((e) => e.type === 1));
    p.kill(9);
    await p.exited;
    expect(held()).toBe(true);
    const before = posted().length;
    await start();
    await dial(); // hello is answered only after the release
    expect(posted().slice(before).map((e) => [e.type, e.x, e.y])).toEqual([[6, 100, 100], [2, 100, 100]]);
    expect(held()).toBe(false);
    // Unreadable, too large, or a pipe that would never answer: every button and modifier key, and no waiting.
    const note = join(dir, "held.json");
    for (const make of [() => writeFileSync(note, "{broken"), () => writeFileSync(note, `{"button":"left"${" ".repeat(5000)}}`), () => { expect(Bun.spawnSync(["mkfifo", note]).exitCode).toBe(0); }]) {
      const count = posted().length;
      make();
      const from = performance.now();
      await start();
      await dial();
      expect(performance.now() - from).toBeLessThan(1000);
      expect(posted().slice(count).map((e) => e.type)).toEqual([2, 4, 26, ...Array(8).fill(12)]);
      expect(held()).toBe(false);
    }
  });

  test("an Esc nobody heard keeps the helper there until the next connection learned of it", async () => {
    const p = await start(), first = await dial();
    first.close();
    p.kill(31); // SIGUSR2
    await Bun.sleep(1500); // the trial leaves 1 s after the last connection
    expect(p.exitCode).toBe(null);
    const h = await dial();
    expect(h.greeting.stopped).toBe(true);
    expect((await h.call<any>("hello")).stopped).toBe(false);
    expect(await h.code("act", click)).toBe("stopped"); // heard is not allowed again
    p.kill(31);
    await until("the stop event", () => h.events.some((e) => e.ev === "stop"));
    expect(await h.code("stop")).toBe("ok"); // the dashboard's answer to it
    h.close();
    expect(await p.exited).toBe(0); // both were heard, so it ends by itself
    await start();
    expect((await dial()).greeting.stopped).toBe(false);
  }, 10_000);

  test("an Esc sent to a dashboard that never answers it was not heard", async () => {
    const p = await start(), h = await dial();
    p.kill(31); // SIGUSR2
    await until("the stop event", () => h.events.some((e) => e.ev === "stop"));
    h.close();
    await Bun.sleep(1500); // the trial leaves 1 s after the last connection
    expect(p.exitCode).toBe(null);
    expect((await dial()).greeting.stopped).toBe(true);
  }, 10_000);

  test("every question gets a new tap for its own time", async () => {
    await start();
    const h = await dial();
    flag("no-tap"); // so no window opens on this Mac
    for (const s of [60, 90]) expect(await h.code("card", { ask: "a", kind: "ask", title: "T", lang: "en", until: Date.now() + s * 1000 })).toBe("permission");
    const seconds = readFileSync(join(dir, "renewed"), "utf8").trim().split("\n").map(Number);
    expect(seconds).toHaveLength(2);
    [65, 95].forEach((most, i) => { // 5 more than the question
      expect(seconds[i]!).toBeLessThanOrEqual(most);
      expect(seconds[i]!).toBeGreaterThan(most - 4);
    });
  });

  test("a connection made while the last one is still ending keeps the helper there", async () => {
    const p = await start(), first = await dial();
    flag("hold-end");
    first.close();
    await until("the end to begin", () => existsSync(join(dir, "holding")));
    const h = await dial();
    rmSync(join(dir, "hold-end")); // only now the first one's end sets the timer
    await Bun.sleep(1500); // the trial leaves 1 s after the last connection
    expect(p.exitCode).toBe(null);
    expect(await h.code("act", click)).toBe("ok");
    h.close();
    expect(await p.exited).toBe(0);
  }, 10_000);

  test("a brake that does not see our own move allows nothing", async () => {
    await start();
    const h = await dial();
    flag("blind");
    expect(await h.code("act", click)).toBe("permission");
    expect(posted().map((e) => e.type)).toEqual([5, 5]); // tried once more with a new tap
    expect(existsSync(join(dir, "renewed"))).toBe(true);
    expect(await h.code("act", type("x"))).toBe("permission");
    expect(await h.code("act", { act: { verb: "key", snap: "s1", keys: "enter" }, expect: "h1" })).toBe("permission");
    expect(posted().every((e) => e.type === 5)).toBe(true);
  });

  test("typing ends when the keyboard goes elsewhere, and says how much went out", async () => {
    await start();
    const h = await dial();
    const typing = h.call("act", type("abcdefghij ".repeat(180))).then(() => null, (e: HelperError) => e);
    await until("letters", () => posted().length > 6);
    flag("changed");
    const e = await typing, out = posted().filter((x) => x.type === 10).map((x) => x.text).join("");
    expect([e?.code, e?.typed]).toEqual(["changed", out.length]);
    expect(out.length).toBeGreaterThan(0);
    expect(out.length).toBeLessThan(1980);
  });

  test("the owner's hand stops typing at once; Esc stops everything", async () => {
    const p = await start(), h = await dial();
    const typing = h.call("act", type("abcdefghij ".repeat(180))).then(() => null, (e: HelperError) => e);
    await until("letters", () => posted().length > 6);
    p.kill(30); // SIGUSR1; by name Bun 1.4.2 sends Linux's number
    const e = await typing;
    expect([e?.code, e?.message]).toEqual(["paused", "The owner has the mouse."]);
    expect(e!.typed!).toBeGreaterThan(0);
    expect(posted().filter((x) => x.type === 10).map((x) => x.text).join("")).toHaveLength(e!.typed!);
    await until("the owner event", () => h.events.some((x) => x.ev === "owner"));
    expect(await h.code("act", click)).toBe("paused");
    p.kill(31); // SIGUSR2
    await until("the stop event", () => h.events.some((x) => x.ev === "stop"));
    expect(await h.code("act", click)).toBe("stopped");
    expect(await h.code("resume")).toBe("ok");
    expect(await h.code("act", click)).toBe("paused"); // Esc is also the owner's hand
  }, 15_000);

  test("Stop does not wait for the action that runs", async () => {
    await start();
    const h = await dial();
    const dragging = h.code("act", drag);
    await until("the press", () => posted().some((e) => e.type === 1));
    expect(await h.code("stop")).toBe("ok");
    expect(await dragging).toBe("stopped");
    expect(posted().at(-1).type).toBe(2);
    expect(held()).toBe(false);
  });

  test("refuses by state, without any input and without asking macOS", async () => {
    await start();
    const h = await dial();
    const card = { ask: "a", kind: "ask", title: "T", lang: "en", until: Date.now() + 60_000 };
    const on = async (name: string, code: string, calls: [Parameters<typeof h.code>[0], object][]) => {
      flag(name);
      for (const [m, fields] of calls) expect([name, m, await h.code(m, fields as Record<string, unknown>)]).toEqual([name, m, code]);
      rmSync(join(dir, name));
    };
    await on("locked", "locked", [["see", { image: true }], ["read", {}], ["probe", click], ["act", click], ["frame", {}], ["card", card]]);
    await on("no-tap", "permission", [["act", click], ["card", card]]);
    await on("secure", "secure", [["act", click], ["act", type("x")]]);
    await on("no-ax", "permission", [["see", { image: true }], ["act", click], ["frame", {}]]);
    await until("the news", () => h.events.some((e) => e.ev === "grants" && !e.ax && e.screen));
    expect(await h.code("act", { ...click, expect: "h0" })).toBe("changed");
    expect(await h.code("act", { ...click, act: { ...click.act, snap: "old" } })).toBe("see-first");
    expect(posted()).toEqual([]);
    expect(existsSync(join(dir, "asked"))).toBe(false);
    expect(await h.code("ask-grant", { which: "ax" })).toBe("ok");
    await until("the question", () => existsSync(join(dir, "asked")));
  });

  test("a screen that changes during a drag ends it", async () => {
    await start();
    const h = await dial(), dragging = h.code("act", drag);
    await until("the press", () => posted().some((e) => e.type === 1));
    flag("changed");
    expect(await dragging).toBe("changed");
    expect(posted().at(-1).type).toBe(2);
  });

  describe("hover, hold and fill", () => {
    const at = { ref: 0 }, CMD = 1 << 20, SHIFT = 1 << 17;
    const act = (verb: string, more: object = {}) => ({ act: { verb, snap: "s1", at, ...more }, expect: "h1" });
    const open = async () => {
      const p = await start(), h = await dial();
      const run = (fields: Record<string, unknown>) => h.call<any>("act", fields).catch((e: HelperError) => ({ code: e.code, typed: e.typed, began: e.began, message: e.message }));
      return { p, h, run, fill: (text: string) => run(act("fill", { text })) };
    };
    const types = () => posted().map((e) => e.type);
    const keys = () => posted().filter((e) => e.type === 10).map((e) => (e.flags & CMD ? "all" : e.key === 51 ? "backspace" : e.text));
    const wasRead = () => existsSync(join(dir, "read"));

    test("hover only moves the pointer, and not over a window agents may not touch", async () => {
      const { h, run } = await open();
      expect(await run(act("hover"))).toEqual(opened);
      expect(posted().map((e) => [e.type, e.x, e.y])).toEqual([[5, 100, 100]]);
      flag("never");
      expect(await run(act("hover"))).toMatchObject({ code: "never", began: undefined });
      expect(posted()).toHaveLength(1);
      expect(await h.code("probe", act("hover"))).toBe("never");
    });

    test("a held key is a flag of the press alone", async () => {
      const { run } = await open();
      expect(await run(act("click", { hold: ["shift"] }))).toEqual(opened);
      expect(posted().map((e) => [e.type, e.flags])).toEqual([[5, 0], [1, SHIFT], [2, SHIFT]]);
      expect(await run(act("drag", { to: { ref: 1 }, hold: ["shift", "cmd"] }))).toEqual(opened);
      expect(posted().slice(3).every((e) => e.flags === (e.type === 5 ? 0 : SHIFT | CMD))).toBe(true);
      expect(types().some((t) => t === 10 || t === 12)).toBe(false);
    });

    const press = (keys: string, more: object) => ({ act: { verb: "key", snap: "s1", keys, ...more }, expect: "h1" });

    test("the owner's hand ends a press and hold at once, and it is not done", async () => {
      const { p, run } = await open(), holding = run(act("click", { ms: 2000 }));
      await until("the press", () => types().includes(1));
      expect(held()).toBe(true);
      await Bun.sleep(500);
      const from = performance.now();
      p.kill(30); // SIGUSR1
      expect(await holding).toMatchObject({ code: "paused", began: true });
      expect(performance.now() - from).toBeLessThan(300);
      expect(types()).toEqual([5, 1, 2]);
      expect(held()).toBe(false);
    });

    for (const [what, step, down, up] of [["a held key", press("cmd+right", { ms: 5000 }), 10, { type: 11, key: 124 }], ["a press and hold", act("click", { ms: 5000 }), 1, { type: 2, button: 0 }]] as const)
      test(`${what} of a killed helper is let go by the next one`, async () => {
        const { p, run } = await open();
        run(step);
        await until("the press", () => types().includes(down));
        p.kill(9);
        await p.exited;
        expect(held()).toBe(true);
        const before = posted().length;
        await start();
        await dial();
        expect(posted().slice(before)).toMatchObject([up]);
        expect(posted().at(-1).flags & (CMD | SHIFT)).toBe(0);
        expect(held()).toBe(false);
      });

    test("Stop ends a held key and a key pressed again and again, and the answer says how often it was pressed", async () => {
      const { h, run } = await open(), again = run(press("right", { times: 50 }));
      await until("two presses", () => types().filter((t) => t === 11).length >= 2);
      expect(await h.code("stop")).toBe("ok");
      const end = await again, downs = types().filter((t) => t === 10).length;
      expect(end).toMatchObject({ code: "stopped", typed: downs, began: true });
      expect(downs).toBeLessThan(50);
      expect(await h.code("resume")).toBe("ok");
      const before = posted().length, holding = run(press("space", { ms: 5000 }));
      await until("the key", () => posted().slice(before).some((e) => e.type === 10));
      expect(await h.code("stop")).toBe("ok");
      expect(await holding).toMatchObject({ code: "stopped", began: true });
      expect(types().at(-1)).toBe(11);
      expect(held()).toBe(false);
    });

    test("a drag that waits over its end goes back when that moves away", async () => {
      const { run } = await open();
      const dragging = run({ act: { ...drag.act, pauseMs: 5000 }, expect: "h1" });
      await until("the end", () => posted().some((e) => e.type === 6 && e.x === 300));
      flag("end-moved");
      expect(await dragging).toMatchObject({ code: "changed", began: true });
      expect(posted().slice(-2).map((e) => [e.type, e.x, e.y])).toEqual([[6, 100, 100], [2, 100, 100]]);
      expect(held()).toBe(false);
    });

    test("fill replaces what was there and reads it back", async () => {
      const { fill } = await open();
      expect(await fill("Rina")).toEqual({ ...shown, typed: 4, same: true });
      expect(types().slice(0, 3)).toEqual([5, 1, 2]);
      expect(keys()).toEqual(["all", "R", "i", "n", "a"]);
      expect(await fill("")).toEqual({ ...shown, typed: 0, same: true });
      expect(keys().slice(5)).toEqual(["all", "backspace"]);
      flag("formats");
      expect(await fill("0812 34")).toEqual({ ...sent, typed: 7, same: null });
      flag("no-value");
      expect(await fill("Rina")).toEqual({ ...sent, typed: 4, same: null });
      for (const name of ["formats", "no-value"]) rmSync(join(dir, name));
      flag("shows-other");
      expect(await fill("Rina")).toEqual({ ...other, typed: 4, same: false });
    });

    test("fill never presses the clear button of a field", async () => {
      await open();
      flag("clear-button");
      const h = await dial();
      const no = await h.call("act", { act: { verb: "fill", snap: "s1", at: { ref: 0 }, text: "Rina" }, expect: "h1" }).then(() => null, (e: HelperError) => e);
      expect([no?.code, no?.message]).toEqual(["bad-input", "This is a button in the field, not the field itself."]);
      expect(posted()).toEqual([]);
    });

    test("fill types nothing once the keyboard is elsewhere", async () => {
      const { fill } = await open();
      flag("moves-focus");
      expect(await fill("Rina")).toMatchObject({ code: "changed", typed: 0, began: true });
      expect(types()).toEqual([5, 1, 2]);
      rmSync(join(dir, "moves-focus"));
      flag("leaves"); // on Select all
      for (const text of ["", "Rina"]) expect(await fill(text)).toMatchObject({ code: "changed", typed: 0, began: true });
      expect(keys()).toEqual(["all", "all"]);
      expect(wasRead()).toBe(false);
    });

    test("fill leaves a password field alone, also one that became it by the click", async () => {
      const { fill } = await open();
      flag("secure");
      expect(await fill("Rina")).toMatchObject({ code: "secure", began: undefined });
      expect(posted()).toEqual([]);
      rmSync(join(dir, "secure"));
      flag("turns-secret");
      expect(await fill("Rina")).toMatchObject({ code: "secure", typed: 0, began: true });
      expect(types()).toEqual([5, 1, 2]);
      expect(wasRead()).toBe(false);
    });

    for (const [who, signal, code] of [["the owner's hand", 30, "paused"], ["Esc", 31, "stopped"]] as const) test(`${who} ends a fill at once`, async () => {
      const { p, fill } = await open(), long = "abcdefghij ".repeat(180);
      const filling = fill(long);
      await until("letters", () => keys().length > 4);
      p.kill(signal);
      const from = performance.now(), end = await filling;
      expect(performance.now() - from).toBeLessThan(200);
      const out = keys().slice(1).join("");
      expect(end).toMatchObject({ code, typed: out.length, began: true });
      expect(long.startsWith(out) && out.length > 0 && out.length < long.length).toBe(true);
      expect(end.message).not.toContain("abc");
      await Bun.sleep(100);
      expect(keys().slice(1).join("")).toBe(out);
      expect(wasRead()).toBe(false);
      p.kill();
      expect(await new Response(p.stderr).text()).not.toContain("abc");
    });

    test("began tells a press from a pointer that only moved", async () => {
      const { h, run } = await open();
      flag("turns"); // "Next" becomes "Delete" on the pointer's way
      expect(await h.code("probe", act("click"))).toBe("ok");
      expect(await run(act("click"))).toMatchObject({ code: "changed", began: undefined });
      expect(types()).toEqual([5]);
      rmSync(join(dir, "turns"));
      const dragging = run(drag);
      await until("the press", () => types().includes(1));
      flag("changed");
      expect(await dragging).toMatchObject({ code: "changed", began: true });
      rmSync(join(dir, "changed"));
      const typing = run(type("abcdefghij ".repeat(180)));
      await until("letters", () => keys().length > 4);
      flag("changed");
      expect(await typing).toMatchObject({ code: "changed", began: true });
    });
  });

  describe("find", () => {
    type Fake = { role?: string; subrole?: string; name: string; x?: number; y?: number; up?: number; enabled?: boolean; covered?: boolean; far?: boolean; turns?: true; late?: true };
    /** The pretended window (native/desktop/trial/FakeWindow.swift), swapped whole so no round reads half of it. */
    const show = (...nodes: Fake[]) => { writeFileSync(join(dir, "next.json"), JSON.stringify({ nodes })); renameSync(join(dir, "next.json"), join(dir, "window.json")); };
    const open = async () => {
      const p = await start(), h = await dial();
      const find = (name: string | object, more: object = {}) => h.call<any>("find", { named: typeof name === "string" ? { name } : name, wait: 0, scroll: false, ...more })
        .then((r) => r, (e: HelperError) => ({ code: e.code, message: e.message }));
      /** The whole answer: `near` and `end` too, whatever the client keeps of them. It dials anew, so it ends `h`: ask last. */
      const answer = async (fields: object) => {
        const { data } = await raw(frame(JSON.stringify({ id: "1", m: "find", wait: 0, scroll: false, ...fields })), 500);
        return JSON.parse(Buffer.from(data, "latin1").subarray(4).toString());
      };
      return { ...h, p, find, answer, node: async (name: string | object, more?: object) => (await find(name, more)).snap?.nodes[0] };
    };
    const field = "AXTextField", text = "AXStaticText", row = "AXRow";

    test("front says what is in front", async () => {
      const h = await open();
      expect(await h.call<any>("front" as "see")).toEqual({ front: { pid: 4242, app: "Trial", bundleId: "com.example.trial", title: "Trial", windowId: 7 } });
      flag("locked");
      expect(await h.code("front" as "see")).toBe("locked");
    });

    test("an act in a window does not say what was in front", async () => {
      const h = await open();
      for (const ask of [click, type("a")]) expect(await h.call<any>("act", ask)).not.toHaveProperty("was");
    });

    test("an act in a place of macOS says what was in front right before it, null for surely none, and nothing when that cannot be told", async () => {
      const h = await open(), there = { ...click, on: { at: "notifications", pid: 99, windowId: 0 } };
      expect((await h.call<any>("act", there)).was).toMatchObject({ pid: 4242, windowId: 7 });
      expect(await h.call<any>("act", click)).not.toHaveProperty("was"); // nothing is left of the one before
      flag("front-none");
      expect((await h.call<any>("act", there)).was).toBeNull();
      flag("front-untold");
      expect(await h.call<any>("act", there)).not.toHaveProperty("was");
    });

    test("finds a whole name only, and names what is near", async () => {
      show({ name: "Don't Save", x: 200 }, { name: "Save" }, { name: "Cancel", x: 400 });
      const h = await open();
      const got = await h.find("Save");
      expect(got).toEqual({ snap: { id: expect.stringMatching(/^[0-9a-f-]{36}$/), nodes: [{ ref: 0, role: "AXButton", name: "Save", frame: { x: 10, y: 10, w: 80, h: 20 }, secure: false }] }, bundleId: "com.example.trial" });
      show({ name: "Cancel" }, { name: "Don't Save", x: 200 });
      expect(await h.answer({ named: { name: "Save" } })).toEqual({ id: "1", ok: false, code: "not-found", message: expect.any(String), near: [{ kind: "button", name: "Don't Save" }, { kind: "button", name: "Cancel" }] });
    });

    test("two of one name: ambiguous, or the one asked for in reading order", async () => {
      show({ name: "Hapus", y: 300 }, { name: "Hapus", y: 100 }, { name: "Edit" });
      const h = await open();
      expect((await h.node({ name: "Hapus", nth: 2 })).frame.y).toBe(300);
      expect((await h.find({ name: "Hapus", nth: 3 })).code).toBe("not-found");
      expect(await h.answer({ named: { name: "Hapus" } })).toMatchObject({ code: "ambiguous", near: [{ kind: "button", name: "Hapus" }, { kind: "button", name: "Hapus" }] });
    });

    test("a label never makes its field ambiguous; case, spaces and a colon do not count", async () => {
      show({ role: text, name: "Nama:" }, { role: field, name: "Nama:", x: 200 }, { role: row, name: "Nama", y: 90 });
      const h = await open();
      expect((await h.node(" nama")).role).toBe(field);
      expect((await h.node({ name: "nama", kind: "text" })).role).toBe(text);
    });

    test("for: what can take the step goes first; without it, or when none can, as before", async () => {
      show({ name: "Search" }, { role: field, name: "Search", x: 200 });
      const h = await open();
      for (const use of ["fill", "set", "text"]) expect([use, (await h.node("Search", { for: use }))?.role]).toEqual([use, field]);
      for (const more of [{}, { for: "press" }, { for: "pick" }]) expect([more, (await h.find("Search", more)).code]).toEqual([more, "ambiguous"]);
      for (const use of ["dance", "", 1, null]) expect([use, (await h.find("Search", { for: use })).code]).toEqual([use, "bad-input"]);
      show({ name: "Name" });
      expect((await h.node("Name", { for: "set" })).role).toBe("AXButton");
    });

    test("says why it cannot be used", async () => {
      show({ name: "Next", enabled: false }, { name: "Under", covered: true }, { name: "Turning", turns: true });
      const h = await open(), from = performance.now();
      expect((await h.find("Next", { wait: 300 })).code).toBe("disabled");
      expect(performance.now() - from).toBeGreaterThanOrEqual(300);
      expect((await h.find("Under")).code).toBe("covered");
      expect((await h.find("Turning")).code).toBe("changed");
      expect((await h.find("Next", { pid: 1 })).code).toBe("other-app");
      expect((await h.find("Next", { wait: 2501 })).code).toBe("bad-input");
    });

    test("waits for what comes and for what goes", async () => {
      show({ name: "Other" });
      const h = await open(), coming = h.node("Selesai", { wait: 2500 });
      await Bun.sleep(800);
      show({ name: "Selesai" });
      expect((await coming).name).toBe("Selesai");
      expect(await h.find("Selesai", { gone: true })).toEqual({ code: "changed", message: STILL_THERE });
      const going = h.find("Selesai", { wait: 2500, gone: true });
      await Bun.sleep(300);
      show({ name: "Other" });
      expect(await going).toEqual({});
    });

    test("a wait takes the whole name, else a beginning that ends with a word or number; nothing else does", async () => {
      const long = "Selesai dalam 2.1 detik, salah: tidak ada", any = { any: true };
      show({ role: text, name: long });
      const h = await open(), came = async (name: string | object, more: object = {}) => { const r = await h.find(name, { ...any, ...more }); return r.code ?? r.snap.nodes[0].name; };
      expect(await came("Selesai dalam")).toBe(long);
      expect(await came({ name: "Selesai dalam", kind: "text" })).toBe(long);
      expect(await came({ name: "Selesai dalam", kind: "button" })).toBe("not-found");
      expect((await h.find("Selesai dalam")).code).toBe("not-found"); // as click, fill and drag ask
      expect(await h.find("Selesai dalam", { gone: true })).toEqual({});
      show({ role: text, name: "Saved 2 days ago" }, { role: text, name: "Saved", y: 90 });
      expect(await came("Saved")).toBe("Saved");
      show({ role: text, name: "Saving…" });
      const from = performance.now();
      expect(await came("Sav", { wait: 300 })).toBe("not-found");
      expect(performance.now() - from).toBeGreaterThanOrEqual(300);
      for (const [name, found] of [["56", "not-found"], ["5.25", "not-found"], ["5 items", "5 items"]] as const) {
        show({ role: text, name });
        expect(await came("5")).toBe(found);
      }
      show({ role: text, name: "Cancelled" }, { role: text, name: "Other", y: 90 });
      const { message, near } = await h.answer({ named: { name: "Cancel" } });
      expect(near).toHaveLength(2);
      expect(await h.answer({ named: { name: "Cancel" }, ...any })).toEqual({ id: "1", ok: false, code: "not-found", message, near });
    });

    test("for a wait several are as good as one, but not one that is covered or disabled", async () => {
      show({ role: text, name: "Total barang", y: 90 }, { role: text, name: "Total harga" });
      const h = await open(), came = async (name: string | object) => { const r = await h.find(name, { any: true }); return r.code ?? [r.snap.nodes[0].name, r.snap.nodes[0].frame.y]; };
      expect(await came("Total")).toEqual(["Total harga", 10]);
      expect(await came({ name: "Tot", starts: true })).toEqual(["Total harga", 10]);
      show({ name: "Save" }, { name: "Save", y: 90 });
      expect(await came("Save")).toEqual(["Save", 10]);
      expect((await h.find("Save")).code).toBe("ambiguous");
      show({ name: "Save" }, { name: "Save 2", y: 90 });
      expect(await came({ name: "Save", nth: 2 })).toBe("not-found");
      show({ name: "Save 1", covered: true }, { name: "Save 2", y: 90, enabled: false }, { name: "Save 3", y: 170 });
      expect(await came("Save")).toEqual(["Save 3", 170]);
      show({ name: "Save 1", covered: true }, { name: "Save 2", y: 90, covered: true });
      expect(await came("Save")).toBe("covered");
      show({ name: "Save 1", enabled: false });
      expect(await came("Save")).toBe("disabled");
      show({ name: "Save", covered: true }, { name: "Save 2", y: 90 }); // the whole name is there, only not yet usable
      expect(await came("Save")).toBe("covered");
      show({ name: "Save" }, { role: "AXGroup", name: "", late: true });
      expect(await came("Save")).toEqual(["Save", 10]); // another one in the part nobody saw changes nothing
      for (const more of [{ any: 1 }, { any: true, gone: true }, { any: true, scroll: true }, { any: true, to: { name: "Save" } }]) expect((await h.find("Save", more)).code).toBe("bad-input");
    });

    test("scrolls to what is out of view only when allowed", async () => {
      show({ name: "Far", far: true });
      const h = await open();
      expect((await h.find("Far")).code).toBe("not-found");
      expect(existsSync(join(dir, "brought"))).toBe(false);
      expect((await h.node("Far", { scroll: true })).name).toBe("Far");
      show({ name: "Twin", far: true }, { name: "Twin", y: 90, far: true });
      rmSync(join(dir, "brought"));
      expect((await h.find("Twin", { scroll: true })).code).toBe("ambiguous");
      expect(existsSync(join(dir, "brought"))).toBe(false);
    });

    test("a search that was cut off is never sure", async () => {
      const many = (n: number) => Array.from({ length: n }, (_, i) => ({ name: `Item ${i}`, x: (i % 10) * 90, y: Math.floor(i / 10) * 3 }));
      show({ name: "Save" }, ...many(2600));
      const h = await open();
      expect((await h.find("Save")).code).toBe("ambiguous");
      expect((await h.find("Save", { scroll: true })).code).toBe("ambiguous");
      expect((await h.find("Item 2599", { gone: true })).code).toBe("changed"); // not seen is not gone
      for (const n of [300, 2400]) {
        show({ name: "Save" }, ...many(n));
        const from = performance.now();
        expect((await h.node("Save")).name).toBe("Save");
        console.log(`find among ${n} elements: ${Math.round(performance.now() - from)} ms`);
      }
    });

    test("a part that does not answer may hold anything", async () => {
      show({ name: "Save" }, { role: "AXGroup", name: "", late: true }, { name: "Save", y: 90, up: 1 });
      const h = await open();
      expect((await h.find("Save")).code).toBe("ambiguous");
      expect((await h.find("Other", { gone: true })).code).toBe("changed");
      const from = performance.now();
      expect((await h.find("Other", { gone: true, wait: 600 })).code).toBe("changed");
      expect((await h.find("Save", { wait: 600 })).code).toBe("ambiguous");
      expect(performance.now() - from).toBeLessThan(2_500); // each ends with its wait
      const later = h.node("Save", { wait: 2500 });
      await Bun.sleep(300);
      show({ name: "Save" }, { role: "AXGroup", name: "" });
      expect((await later).name).toBe("Save"); // it answers again
      expect(await h.find("Other", { gone: true, wait: 600 })).toEqual({});
    });

    test("both ends of a drag come from one look", async () => {
      show({ name: "Card" }, { name: "Done", x: 300 });
      const h = await open();
      expect((await h.find("Card", { to: { name: "Done" } })).snap.nodes.map((n: any) => [n.ref, n.name])).toEqual([[0, "Card"], [1, "Done"]]);
      expect((await h.find("Card", { to: { name: "card" } })).code).toBe("bad-input");
      expect(await h.answer({ named: { name: "Card" }, to: { name: "Gone" } })).toMatchObject({ code: "not-found", end: "to" });
      const first = await h.answer({ named: { name: "Gone" }, to: { name: "Card" } });
      expect(first.code).toBe("not-found");
      expect(first).not.toHaveProperty("end");
    });

    test("the owner's hand and Stop end it at once, and its look is forgotten", async () => {
      show({ name: "Save" });
      const h = await open(), id = (await h.find("Save")).snap.id, act = { ...click, act: { ...click.act, snap: id } };
      expect(await h.code("act", act)).toBe("ok"); // its look works like the one of `see`
      expect(await h.code("probe", click)).toBe("ok"); // and both are kept
      for (const [end, code] of [[() => h.code("stop"), "stopped"], [() => h.p.kill(31), "stopped"], [() => h.p.kill(30), "paused"]] as const) {
        if (code === "paused") await Bun.sleep(5100); // Esc is also the owner's hand, and that pause has to be over
        rmSync(join(dir, "looked"), { force: true });
        const waiting = h.find("Never", { wait: 2500, scroll: true });
        await until("a look", () => existsSync(join(dir, "looked")));
        const from = performance.now();
        void end();
        expect((await waiting).code).toBe(code);
        expect(performance.now() - from).toBeLessThan(200);
        if (code === "stopped") expect(await h.code("resume")).toBe("ok");
      }
      await until("the owner event", () => h.events.some((e) => e.ev === "owner"));
      await Bun.sleep(5100); // the owner's pause is over, his hand still made it forget
      expect(await h.code("probe", act)).toBe("see-first");
    }, 20_000);
  });

  describe("one look fewer, cancel and settle", () => {
    const looks = () => (existsSync(join(dir, "looks")) ? readFileSync(join(dir, "looks"), "utf8").length : 0);
    const types = () => posted().map((e) => e.type);
    const fresh = () => { for (const name of ["posted.jsonl", "turned"]) rmSync(join(dir, name), { force: true }); };
    const hover = { act: { verb: "hover", snap: "s1", at: { ref: 0 } }, expect: "h1" };
    /** How many full looks an act needs when `between` happens after its probe. */
    async function open() {
      const { pid } = await start(), h = await dial();
      const cost = async (ask: { act: object }, between: () => unknown = () => {}) => {
        await h.call("probe", { act: ask.act });
        await between();
        const before = looks();
        expect(await h.code("act", ask)).toBe("ok");
        return looks() - before;
      };
      return { ...h, cost, pid };
    }

    test("an act right after its own probe looks once, after the pointer arrived", async () => {
      const h = await open();
      for (const ask of [click, drag, hover]) expect(await h.cost(ask)).toBe(1);
      const before = looks();
      expect(await h.code("act", hover)).toBe("ok"); // one probe serves one act
      expect(looks() - before).toBe(2);
      expect(await h.cost(type("a"))).toBe(1); // it has only the first look, and that is made
      expect(await h.cost({ act: { verb: "scroll", snap: "s1", at: { ref: 0 }, dx: 0, dy: 50 }, expect: "h1" } as typeof click)).toBe(2);
      expect(await h.cost({ act: { verb: "fill", snap: "s1", at: { ref: 0 }, text: "a" }, expect: "h1" } as typeof click)).toBe(2);
      const from = performance.now();
      await h.cost(click);
      const took = performance.now() - from;
      console.log(`probe and click: ${Math.round(took)} ms`);
      expect(took).toBeLessThan(200);
    });

    test("anything between the two, or too much time, makes the first look needed", async () => {
      const h = await open();
      for (const between of [() => h.call("probe", { act: hover.act }), () => h.call("see", { image: false }), () => h.call("front"), () => h.code("find", { name: "x", wait: 0 }), () => Bun.sleep(310)])
        expect(await h.cost(click, between)).toBe(2);
      await h.call("probe", { act: click.act });
      fresh();
      const before = looks();
      expect(await h.code("act", { ...click, expect: "h0" })).toBe("changed"); // the rules judged something else
      expect([looks() - before, posted()]).toEqual([1, []]);
    });

    test("a button that turns into another after the probe is never pressed", async () => {
      const h = await open();
      for (const [wait, sent] of [[0, [5]], [400, []]] as const) {
        fresh();
        await h.call("probe", { act: click.act });
        flag("turned");
        await Bun.sleep(wait);
        expect(await h.code("act", click)).toBe("changed");
        expect(types()).toEqual([...sent]); // the pointer at most
      }
    });

    test("a change around the target counts only for an act that names it, before and after the pointer's way", async () => {
      const h = await open(), leaning = { ...click, around: "a1" };
      expect(await h.code("act", leaning)).toBe("ok");
      flag("around");
      for (const probed of [true, false]) {
        fresh();
        if (probed) await h.call("probe", { act: click.act });
        expect(await h.code("act", leaning)).toBe("changed");
        expect(posted()).toEqual([]);
        expect(await h.code("act", { ...click, around: "a2" })).toBe("ok");
        expect(await h.code("act", click)).toBe("ok");
      }
      rmSync(join(dir, "around"));
      flag("turns-around");
      fresh();
      expect(await h.code("act", leaning)).toBe("changed");
      expect(types()).toEqual([5]);
      expect(await h.code("act", click)).toBe("ok");
    });

    test("case 11: around left out is fine, an empty or wrong one is bad-input", async () => {
      const h = await open();
      expect(await h.code("act", click)).toBe("ok");
      fresh();
      for (const around of ["", 1, null]) expect(await h.code("act", { ...click, around })).toBe("bad-input");
      expect(posted()).toEqual([]);
    });

    test("a probe has a picture only when asked", async () => {
      const h = await open();
      expect(await h.call<any>("probe", { act: click.act })).toEqual({ probe: { hash: "h1", around: "a1" } });
      expect(await h.call<any>("probe", { act: click.act, crop: true })).toEqual({ probe: { hash: "h1", around: "a1", crop: "AAAA" } });
      expect(await h.cost(click)).toBe(1);
    });

    test("a probe has a view only when asked, with the same hash, and none when no picture can be taken", async () => {
      const h = await open(), bare = { hash: "h1", around: "a1" }, view = { image: "BBBB", size: [1280, 800] };
      expect(await h.call<any>("probe", { act: click.act, view: true })).toEqual({ probe: { ...bare, view } });
      expect(await h.call<any>("probe", { act: click.act, view: true, crop: true })).toEqual({ probe: { ...bare, crop: "AAAA", view } });
      for (const off of [false, 1, "true"]) expect(await h.call<any>("probe", { act: click.act, view: off })).toEqual({ probe: bare });
      expect(await h.cost(click)).toBe(1);
      flag("no-picture");
      expect(await h.call<any>("probe", { act: click.act, view: true })).toEqual({ probe: bare });
    });

    test("cancel ends a drag at its start, and the next act works", async () => {
      const h = await open(), dragging = h.code("act", drag);
      await until("a drag under way", () => types().filter((t) => t === 6).length > 3);
      const from = performance.now();
      expect(await h.call<any>("cancel")).toEqual({});
      expect(performance.now() - from).toBeLessThan(100); // it does not wait for the act
      expect(await dragging).toBe("helper");
      expect(posted().slice(-2).map((e) => [e.type, e.x, e.y])).toEqual([[6, 100, 100], [2, 100, 100]]);
      expect(held()).toBe(false);
      expect(await h.code("act", click)).toBe("ok");
      expect(h.events).toEqual([]); // no Stop and no owner
    });

    test("cancel with nothing to end does nothing", async () => {
      const h = await open();
      for (let i = 0; i < 2; i++) expect(await h.call<any>("cancel")).toEqual({});
      expect(await h.code("act", click)).toBe("ok");
      expect(types()).toEqual([5, 1, 2]);
      expect(h.events).toEqual([]);
    });

    test("settle ends when the window is still, or when its time is over", async () => {
      const h = await open();
      const took = async (fields: Record<string, unknown>) => { const from = performance.now(); expect(await h.call<any>("settle", fields)).toEqual({}); return performance.now() - from; };
      const still = await took({ max: 1000 });
      expect(still).toBeGreaterThan(75);
      expect(still).toBeLessThan(250);
      flag("restless");
      const short = await took({ max: 300 });
      expect(short).toBeGreaterThan(295);
      expect(short).toBeLessThan(500);
      for (const max of [undefined, 5000, 0, -1, "9", 1.5]) {
        const all = await took({ max });
        expect(all).toBeGreaterThan(990);
        expect(all).toBeLessThan(1300);
      }
    }, 15_000);

    test("the owner's Esc, his hand and cancel end a settle", async () => {
      const h = await open();
      flag("restless");
      for (const [end, code] of [[() => h.call("cancel"), "helper"], [() => process.kill(h.pid, 30), "paused"], [() => process.kill(h.pid, 31), "stopped"]] as const) {
        if (code === "stopped") await Bun.sleep(5100); // his pause has to be over
        rmSync(join(dir, "settling"), { force: true });
        const settling = h.code("settle", { max: 1000 });
        await until("a round", () => existsSync(join(dir, "settling")));
        const from = performance.now();
        end();
        expect(await settling).toBe(code);
        expect(performance.now() - from).toBeLessThan(200);
      }
    }, 15_000);
  });

  describe("draw", () => {
    type Line = [number, number][];
    const ACT_MS = 70_000;
    /** On the trial's canvas, whose corner is at 100,50. */
    const draw = (...strokes: Line[]) => ({ act: { verb: "draw", snap: "s1", at: { ref: 0 }, strokes }, expect: "h1" });
    const row = (n: number, y: number, step = 1): Line => Array.from({ length: n }, (_, i) => [10 + i * step, y]);
    const types = () => posted().map((e) => e.type);
    const pressed = () => until("a line", () => types().filter((t) => t === 6).length > 5);
    async function open() {
      const { pid } = await start(), h = await dial();
      return { ...h, pid, draw: (ask: object) => h.call<any>("act", { ...ask } as Record<string, unknown>, ACT_MS).then((v) => ({ code: "ok", began: undefined, v }), (e: HelperError) => ({ code: e.code as string, began: e.began, v: undefined })) };
    }

    test("two lines: two presses, every point in order, and nothing held between them", async () => {
      const h = await open(), one: Line = [[10, 10], [20.4, 10], [30.8, 10.6]], two: Line = [[50, 50], [50, 60.5], [70, 60.5]];
      expect((await h.draw(draw(one, two))).v).toEqual(opened);
      const at = ([x, y]: [number, number]) => [100 + x, 50 + y], thrice = (p: [number, number]) => [p, p, p];
      const want = [[5, one[0]], [1, one[0]], ...[...thrice(one[0]!), one[1]!, ...thrice(one[2]!)].map((p) => [6, p]), [2, one[2]],
        [5, two[0]], [1, two[0]], ...[...thrice(two[0]!), ...thrice(two[1]!), ...thrice(two[2]!)].map((p) => [6, p]), [2, two[2]]] as [number, [number, number]][];
      const got = posted();
      expect(got.map((e) => e.type)).toEqual(want.map(([t]) => t));
      got.forEach((e, i) => {
        const [x, y] = at(want[i]![1]) as [number, number];
        expect(Math.hypot(e.x - x, e.y - y)).toBeLessThanOrEqual(0.5);
        if (e.type !== 5) expect(e.pressure).toBe(e.type === 2 ? 0 : 1);
      });
      const sum = (part: any[]) => part.filter((e) => e.type === 6).reduce((s, e) => [s[0] + e.by[0], s[1] + e.by[1]], [0, 0]);
      const lift = got.findIndex((e) => e.type === 2);
      expect([sum(got.slice(0, lift)), sum(got.slice(lift))]).toEqual([[21, 1], [20, 11]]); // whole pixels, nothing lost
      const down = got.find((e) => e.type === 1), first = got.find((e) => e.type === 6), last = got[lift - 1];
      expect(first.ms - down.ms).toBeGreaterThanOrEqual(45);
      expect(got[lift].ms - last.ms).toBeGreaterThanOrEqual(35);
      expect(held()).toBe(false);
    });

    const drags = () => posted().filter((e) => e.type === 6);
    /** The time from each point to the next, on the helper's own clock. */
    const gapsOf = (all: any[]): number[] => all.slice(1).map((e, i) => e.ms - all[i].ms);
    for (const how of ["", "slow"]) test(`600 points all go out, never close together${how && ", also when each event is slow"}`, async () => {
      const h = await open();
      if (how) flag(how);
      expect((await h.draw({ ...draw(row(600, 10)), gapMs: 6 })).code).toBe("ok");
      const all = drags(), took = all.at(-1).ms - all[0].ms;
      console.log(`600 points${how && ", slow events"}: ${Math.round(took)} ms`);
      expect(all.map((e) => e.x)).toEqual([110, 110, ...row(600, 10).map(([x]) => 100 + x), 709, 709]);
      expect(Math.min(...gapsOf(all))).toBeGreaterThanOrEqual(5);
      if (!how) expect(took).toBeLessThan(5_500);
    }, 15_000);

    test("a program that answers late: nothing goes out meanwhile, and nothing is caught up with", async () => {
      const h = await open(), drawing = h.draw(draw(row(200, 10)));
      await pressed();
      flag("busy");
      expect((await drawing).code).toBe("ok");
      const all = drags(), between = gapsOf(all);
      expect(all).toHaveLength(204);
      expect(between.filter((ms) => ms >= 200)).toHaveLength(1);
      expect(Math.min(...between)).toBeGreaterThanOrEqual(5);
    }, 15_000);

    test("a busy program holds the line at its corner, not after it", async () => {
      const h = await open();
      flag("busy"); // the first look of a line comes with its first point
      const line: Line = [[10, 10], [10, 10], [10, 10], [14, 10], [18, 10], [18, 10], [18, 10], [18, 14], [18, 18], [18, 18], [18, 18]];
      const drawing = h.draw(draw(line));
      await until("the first look", () => !existsSync(join(dir, "busy")));
      flag("busy"); // the next one comes after the start's third copy
      expect((await drawing).code).toBe("ok");
      const all = drags();
      expect(all.map((e) => [e.x - 100, e.y - 50])).toEqual(line);
      expect(gapsOf(all).findIndex((ms) => ms >= 200)).toBe(2);
    });

    for (const [who, end, code] of [["Esc", (h) => process.kill(h.pid, 31), "stopped"], ["cancel", (h) => h.call("cancel"), "helper"], ["the owner's hand", (h) => process.kill(h.pid, 30), "paused"]] as [string, (h: Awaited<ReturnType<typeof open>>) => unknown, string][]) {
      test(`${who} while the program answers late ends the line`, async () => {
        const h = await open(), drawing = h.draw(draw(row(600, 10)));
        await pressed();
        flag("busy");
        await until("the late answer", () => !existsSync(join(dir, "busy")));
        end(h);
        expect(await drawing).toMatchObject({ code, began: true });
        const [before, last] = posted().slice(-2);
        expect([before.type, last.type, last.x, last.y]).toEqual([6, 2, before.x, before.y]);
        expect(last.ms).toBeLessThan(Number(readFileSync(join(dir, "answered"), "utf8")) + 20);
        expect(held()).toBe(false);
      });
    }

    test("a button that came up under the second line is not pressed", async () => {
      const h = await open(), drawing = h.draw(draw(row(40, 10), [[610, 60], [600, 90]]));
      await pressed();
      flag("popup");
      expect(await drawing).toMatchObject({ code: "changed", began: true });
      expect(types().filter((t) => t === 1 || t === 2)).toEqual([1, 2]);
      expect(posted().at(-1).type).toBe(5); // the pointer went there, that is all
    });

    test("a line may start on what was drawn before", async () => {
      const h = await open();
      flag("shape");
      expect((await h.draw(draw([[210, 260], [230, 265]]))).code).toBe("ok");
    });

    test("Esc, the owner's hand, cancel and a moved window let go where the pen is", async () => {
      const h = await open();
      const ends: [() => unknown, string][] = [[() => h.call("cancel"), "helper"], [() => flag("moved"), "changed"], [() => process.kill(h.pid, 31), "stopped"]];
      for (const [end, code] of ends) {
        rmSync(join(dir, "posted.jsonl"), { force: true });
        const drawing = h.draw(draw(row(600, 10)));
        await pressed();
        expect(JSON.parse(readFileSync(join(dir, "held.json"), "utf8")).drag).toBe(false);
        const from = posted().at(-1).ms;
        end();
        expect(await drawing).toMatchObject({ code, began: true });
        const [before, last] = posted().slice(-2);
        expect(last.ms - from).toBeLessThan(60); // on the helper's own clock
        expect([before.type, last.type, last.x, last.y]).toEqual([6, 2, before.x, before.y]);
        expect(last.x).toBeGreaterThan(110);
        expect(held()).toBe(false);
        rmSync(join(dir, "moved"), { force: true });
      }
    }, 15_000);

    test("cancel between two lines ends it, and the next act works", async () => {
      const h = await open(), drawing = h.draw(draw(...Array.from({ length: 30 }, (_, i) => row(3, 10 + i))));
      await until("the first line", () => types().includes(2));
      expect(await h.call<any>("cancel")).toEqual({});
      expect((await drawing).code).toBe("helper");
      expect(types().filter((t) => t === 1).length).toBe(types().filter((t) => t === 2).length);
      expect(held()).toBe(false);
      expect(await h.code("act", click)).toBe("ok");
    });

    test("a canvas deep in a link is the link; deep in plain groups it is a canvas", async () => {
      const h = await open();
      flag("in-link");
      expect((await h.draw(draw(row(2, 10)))).code).toBe("bad-input");
      expect(posted()).toEqual([]);
      rmSync(join(dir, "in-link"));
      flag("deep");
      expect((await h.draw(draw(row(2, 10)))).code).toBe("ok");
    });

    test("refuses what a drawing may not touch, before any press", async () => {
      const h = await open();
      const wrong: Record<string, object> = {
        "starts on a button": draw([[810, 655], [10, 10]]), "ends on a button": draw([[10, 10], [810, 655]]), "outside the window": draw([[10, 10], [950, 10], [20, 20]]),
        "off the canvas": draw([[10, 10], [-50, 10]]), "one point": draw([[10, 10]]), "401 lines": draw(...Array.from({ length: 401 }, () => row(2, 10))), "20,001 points": draw(row(20_001, 10, 0)),
        "no number": draw([[10, 10], [NaN, 10]]), "a wrong gap": { ...draw(row(2, 10)), gapMs: 0 },
      };
      const codes = async () => Object.fromEntries(await Promise.all(Object.entries(wrong).map(async ([name, ask]) => [name, (await h.draw(ask)).code])));
      expect(await codes()).toEqual(Object.fromEntries(Object.keys(wrong).map((name) => [name, "bad-input"])));
      flag("finder");
      expect((await h.draw(draw(row(2, 10)))).code).toBe("bad-input");
      expect(await h.code("probe", { act: draw(row(2, 10)).act })).toBe("bad-input");
      rmSync(join(dir, "finder"));
      flag("popup");
      expect((await h.draw(draw([[610, 60], [10, 10]]))).code).toBe("bad-input");
      expect(posted()).toEqual([]);
    });
  });

  describe("a filled field is looked at twice", () => {
    const behind = { pid: 4242, windowId: 7 }, ways = [["behind", { behind }], ["in front", {}]] as const;
    const open = async () => (await start(), dial());
    const fill = (ref: number, more: object = {}) => ({ act: { verb: "fill", snap: "s1", at: { ref }, text: "abcdef", ...more }, expect: "h1" });
    const looks = async (h: Awaited<ReturnType<typeof open>>, where: object): Promise<string[]> => (await h.call<any>("settle", { fills: true, ...where })).fills;
    /** Ten fields filled as the dashboard does it, and how long that took until all were told. */
    const form = async (h: Awaited<ReturnType<typeof open>>, where: object) => {
      const from = performance.now(), told: string[] = [];
      for (let ref = 1; ref <= 10; ref++) {
        const field = { ...fill(ref, ref < 10 ? { later: ref - 1 } : {}), ...where };
        await h.call("probe", field);
        const { outcome, proof } = await h.call<any>("act", field);
        told.push(proof ?? outcome);
      }
      return { told, fills: await looks(h, where), ms: Math.round(performance.now() - from) };
    };
    const once = Array(9).fill("text-once");

    // With one look each the ten took 115 ms on this Mac; ten waits would take 2,500 more.
    for (const kind of ["page", "program"]) test(`ten fields of a ${kind} wait once, not ten times`, async () => {
      const h = await open();
      if (kind === "program") flag("native-field");
      const { told, fills, ms } = await form(h, { behind });
      console.log(`ten fields of a ${kind}, ms: ${ms}`);
      expect([told, fills]).toEqual([[...once, "text"], Array(9).fill("done")]);
      expect(ms).toBeGreaterThan(250);
      expect(ms).toBeLessThan(1_000);
    });

    test("behind: of a form, the field that is cut is told so, one that is gone or says nothing is not sure, and the others are done", async () => {
      const h = await open();
      for (const name of ["cuts-60-3", "cuts-150-5", "mutes-6", "goes-7"]) flag(name);
      const { told, fills } = await form(h, { behind });
      expect(told).toEqual([...once, "text"]);
      expect(fills).toEqual(["done", "done", "other", "done", "other", "sent", "sent", "done", "done"]);
      expect(await looks(h, { behind })).toEqual([]); // told once
    });

    test("in front: the same, and another step in between drops what waited", async () => {
      const h = await open();
      flag("cuts-150-3");
      expect((await form(h, {})).fills).toEqual(["done", "done", "other", ...Array(6).fill("done")]);
      await h.call("act", fill(1, { later: 0 }));
      await h.call("act", click);
      expect(await looks(h, {})).toEqual([]);
    });

    for (const [name, where] of ways) test(`${name}: a field filled alone is done only when its text stands`, async () => {
      const h = await open(), told = (ref: number, more = {}) => h.call<any>("act", { ...fill(ref, more), ...where });
      for (const name of ["cuts-0-1", "cuts-60-2", "cuts-150-3", "mutes-4", "goes-5"]) flag(name);
      for (const ref of [1, 2, 3]) expect([ref, await told(ref)]).toEqual([ref, expect.objectContaining({ outcome: "other", same: false })]);
      for (const ref of [4, 5]) expect([ref, await told(ref)]).toEqual([ref, expect.objectContaining({ outcome: "sent", same: null })]);
      expect(await told(6)).toMatchObject({ ...shown, same: true });
      expect(await told(7, { later: 4 })).toMatchObject(shown); // no four are waiting: it is not put off
    });

    for (const [name, where] of ways) test(`${name}: a field that is filled twice in a row has its second look before the second text`, async () => {
      const h = await open();
      expect(await h.call<any>("act", { ...fill(1, { later: 0 }), ...where })).toMatchObject({ proof: "text-once" });
      expect(await h.call<any>("act", { ...fill(1, { later: 1, text: "xyz" }), ...where })).toMatchObject({ proof: "text-once" });
      expect(await looks(h, where)).toEqual(["done", "done"]);
    });

    test("Stop ends the wait, and nothing is kept", async () => {
      const h = await open();
      await h.call("act", { ...fill(1, { later: 0 }), behind });
      const waiting = looks(h, { behind }).then(() => "ok", (e: HelperError) => e.code);
      expect(await h.code("stop")).toBe("ok");
      expect(await waiting).toBe("stopped");
      expect(await h.code("resume")).toBe("ok");
      expect(await looks(h, { behind })).toEqual([]);
    });
  });

  describe("behind other windows", () => {
    const behind = { pid: 4242, windowId: 7 }, engine = (): any[] => (existsSync(join(dir, "engine.jsonl")) ? readFileSync(join(dir, "engine.jsonl"), "utf8").split("\n").slice(0, -1).map((l) => JSON.parse(l)) : []); // read while it is written: a line counts once its end is there
    const deeds = () => engine().filter((e) => e.deed).map((e) => e.deed);
    const open = async () => {
      const p = await start(), h = await dial();
      const run = (fields: object) => h.call<any>("act", { ...fields, behind }).then((r) => r, (e: HelperError) => ({ code: e.code, message: e.message, began: e.began, typed: e.typed }));
      return { ...h, p, run };
    };
    const act = (verb: string, more: object = {}) => ({ act: { verb, snap: "s1", at: { ref: 0 }, ...more }, expect: "h1" });
    const letters = () => (existsSync(join(dir, "letters")) ? statSync(join(dir, "letters")).size : 0);
    const cancelled = () => engine().filter((e) => e.cancelled).length;
    // Our own hands only prove the brake, with moves that go nowhere, whatever happens.
    afterEach(() => expect(posted().filter((e) => e.type !== 5 || !e.mark || (e.x === 100 && e.y === 100))).toEqual([]));

    test("a brake that does not see our events lets nothing go out behind either", async () => {
      const { run, call } = await open(), steps = [click, type("ab"), act("fill", { text: "Rina" })];
      flag("blind");
      for (const step of steps) expect(await run(step)).toEqual({ code: "permission", message: "The brake does not see our events, so nothing may act.", began: undefined, typed: undefined });
      expect(engine()).toEqual([]);
      expect(posted()).toHaveLength(6); // each tried once more with a new tap
      rmSync(join(dir, "blind"));
      rmSync(join(dir, "posted.jsonl"));
      for (const step of steps) expect(await run(step)).not.toHaveProperty("code");
      expect(deeds()).toEqual(["press", 'type("ab")', 'fill("Rina")']);
      const moves = posted();
      expect(moves).toHaveLength(3);
      // Where the pointer really is, the same move before a key in front tells.
      await call("act", { act: { verb: "key", snap: "s1", keys: "enter" }, expect: "h1" });
      const now = posted()[3];
      expect(moves.map((e) => [e.x, e.y])).toEqual(moves.map(() => [now.x, now.y]));
      rmSync(join(dir, "posted.jsonl")); // that key was meant to go out
    });

    test("each step goes to the one element that was judged, once, and one engine serves them all", async () => {
      const { run } = await open();
      expect(engine()).toEqual([]);
      expect(await run(click)).toEqual(worked);
      expect(await run(act("click", { button: "right" }))).toEqual(worked);
      expect(await run(type("ab"))).toEqual({ ...worked, typed: 2 });
      expect(await run({ act: { verb: "key", snap: "s1", keys: "cmd+s" }, expect: "h1" })).toEqual(worked);
      expect(await run(act("scroll", { dx: 0, dy: 50 }))).toEqual(worked);
      const to = { pid: 4242, window: 7, role: "AXButton" };
      expect(engine()).toEqual([{ made: true }, ...["press", "menu", 'type("ab")', `key(s, ${0x100000})`,"scroll(dx: 0.0, dy: 50.0)"].map((deed) => ({ deed, ...to }))]);
    });

    test("text and controls go to the engine in front too, and what cannot be read back is never done", async () => {
      const { run, call, code } = await open();
      const steps = [act("set", { value: "40%" }), act("select", { text: "Old", mode: "mark" }), act("pick", { rows: ["Ada"] }), { act: { verb: "choose", snap: "s1", path: ["File", "Close"] }, expect: "h1" }];
      for (const step of steps.slice(0, 2)) for (const where of [run, (s: object) => call<any>("act", { ...s })]) expect(await where(step)).toEqual({ ...sent, confirmed: false });
      for (const where of [run, (s: object) => call<any>("act", { ...s })]) expect(await where(steps[2]!)).toEqual(worked); // a picked row has no value to read
      expect(await run(steps[3]!)).toEqual(worked);
      expect(deeds().map((d) => d.split("(")[0])).toEqual([...Array(6).fill("goal"), "choose"]);
      const before = deeds().length;
      expect(await code("act", act("set", { value: "much" }))).toBe("bad-input");
      expect(await code("act", { ...steps[0]!, expect: "h2" })).toBe("changed");
      expect(deeds()).toHaveLength(before);
    }, 15_000);

    test("a box that was to be ticked and a fill only count as our own look says", async () => {
      const { run } = await open();
      expect(await run(check)).toEqual({ ...other, confirmed: false });
      flag("ticked");
      expect(await run(check)).toEqual({ ...worked, proof: "goal" });
      expect(await run({ ...click, set: false })).toEqual({ ...other, confirmed: false });
      expect(await run(act("fill", { text: "Rina" }))).toEqual({ ...shown, typed: 4, same: true });
      flag("shows-other");
      expect(await run(act("fill", { text: "Rina" }))).toEqual({ ...other, typed: 4, same: false });
      rmSync(join(dir, "shows-other"));
      flag("no-value");
      expect(await run(act("fill", { text: "Rina" }))).toEqual({ ...sent, typed: 4, same: null });
    }, 15_000);

    test("another name by the time it would go out, or a refusal of the engine: nothing is sent, and never by our own mouse", async () => {
      const { run } = await open();
      flag("engine-refuses");
      expect(await run(click)).toMatchObject({ code: "not-found", message: "The element cannot be pressed.", began: undefined });
      rmSync(join(dir, "engine-refuses"));
      flag("renamed");
      expect(await run(click)).toMatchObject({ code: "changed", began: undefined });
      expect(engine()).toEqual([{ made: true }]);
    });

    test("a step behind is judged by a full look of its own, however fresh the probe is", async () => {
      const { run, call } = await open(), looks = () => readFileSync(join(dir, "looks"), "utf8").length;
      await call("probe", { ...click, behind });
      const before = looks();
      expect(await run(click)).toEqual(worked);
      expect([looks() - before, deeds()]).toEqual([1, ["press"]]);
    });

    test("the full look is the last thing before the step: engine, target and what the result is compared with are ready before it", async () => {
      const { run, call } = await open(), order = () => readFileSync(join(dir, "order"), "utf8").trim().split("\n");
      await call("probe", { ...click, behind });
      rmSync(join(dir, "order"));
      await run(click);
      expect(order()).toEqual(["engine", "aim", "read-back", "look", "aim", "send"]);
      rmSync(join(dir, "order"));
      await run(type("ab")); // the engine is there already
      expect(order()).toEqual(["aim", "read-back", "look", "aim", "send"]);
    });

    test("the clipboard is left alone, with the words the dashboard uses", async () => {
      const { run } = await open(), key = (keys: string) => run({ act: { verb: "key", snap: "s1", keys }, expect: "h1" });
      for (const keys of ["cmd+c", "cmd+x", "cmd+v", "cmd+shift+v", "cmd+opt+c"]) expect(await key(keys)).toMatchObject({ code: "bad-input", message: CLIPBOARD_BEHIND, began: undefined });
      expect(engine()).toEqual([]);
      for (const keys of ["cmd+b", "shift+v"]) expect(await key(keys)).toEqual(worked);
    });

    test("a button that turns into another is never pressed behind, probed just before", async () => {
      const { run, call } = await open();
      await call("probe", { ...click, behind });
      flag("turned");
      expect(await run(click)).toMatchObject({ code: "changed", began: undefined });
      expect(deeds()).toEqual([]);
    });

    test("a button that turned into another is not pressed behind without a probe either", async () => {
      const { run } = await open();
      flag("turned");
      expect(await run(click)).toMatchObject({ code: "changed", began: undefined });
      expect(deeds()).toEqual([]);
    });

    test("every check of ours comes first", async () => {
      const { run } = await open();
      for (const [name, code] of [["locked", "locked"], ["no-tap", "permission"], ["secure", "secure"], ["never", "never"], ["changed", "changed"], ["moved", "changed"]] as const) {
        flag(name);
        expect([name, (await run(click)).code]).toEqual([name, code]);
        rmSync(join(dir, name));
      }
      expect(await run({ ...click, expect: "h0" })).toMatchObject({ code: "changed" });
      for (const fields of [drag, act("hover"), act("click", { count: 2 }), act("click", { hold: ["shift"] }), act("click", { at: { px: [1, 1] } })])
        expect(await run(fields)).toMatchObject({ code: "bad-input", message: "This works only in the window in front. Leave out --behind." });
      expect(deeds()).toEqual([]);
    });

    test("a field that turns into a password field is not read back", async () => {
      const { run } = await open();
      flag("turns-secret");
      expect(await run(act("fill", { text: "Rina" }))).toEqual({ ...sent, typed: 4, same: null });
      expect(existsSync(join(dir, "read"))).toBe(false);
    });

    test("an element that is gone at the step itself: said as such, but never of a step of which a part went out before", async () => {
      const { run } = await open(), gone = { code: "helper", message: "The program did not do the step (error -25202)." };
      flag("no-element");
      expect(await run(click)).toMatchObject({ ...gone, began: undefined });
      flag("native-field");
      expect(await run(act("fill", { text: "Rina" }))).toMatchObject({ outcome: "done", same: true });
      expect(deeds()).toEqual(["press", 'fill("Rina")']);
    });

    test("Stop while we read back what a step did: it ends, and says that it went out", async () => {
      const { code, run } = await open();
      const pressing = run(check);
      await until("the press", () => deeds().length === 1);
      const from = performance.now();
      expect(await code("stop")).toBe("ok");
      expect(await pressing).toMatchObject({ code: "stopped", began: true });
      expect(performance.now() - from).toBeLessThan(150);
    });

    test("the owner's hand while we read back what a step did: that step was sent, and only the next one is refused", async () => {
      const h = await open();
      flag("in-front");
      const pressing = h.run(check);
      await until("the press", () => deeds().length === 1);
      h.p.kill(30);
      expect(await pressing).toEqual({ ...sent, confirmed: false });
      expect(await h.run(click)).toMatchObject({ code: "paused", began: undefined });
      expect(deeds()).toEqual(["press"]);
    });

    test("the time of a step is over while we read back what it did: it was sent, and the next step works", async () => {
      const { run } = await open();
      flag("engine-lasts");
      expect(await run(check)).toEqual({ ...sent, confirmed: false });
      rmSync(join(dir, "engine-lasts"));
      expect(await run(click)).toEqual(worked);
    }, 15_000);

    for (const [who, end, code] of [["Stop", "stop", "stopped"], ["cancel", "cancel", "helper"], ["the owner's hand in that program", 30, "paused"], ["Esc", 31, "stopped"]] as const) {
      const news = (h: { events: HelperEvent[] }) => until("the news", () => h.events.some((e) => e.ev === (code === "paused" ? "owner" : "stop")));
      // After the hand and Esc nothing may act for 5 s in the program in front.
      const again = async ({ p, code: ask, run }: Awaited<ReturnType<typeof open>>) => {
        expect(p.exitCode).toBeNull();
        if (code === "stopped") expect([await run(click), await ask("resume")]).toEqual([expect.objectContaining({ code }), "ok"]);
        if (typeof end === "number") {
          expect(await run(click)).toMatchObject({ code: "paused" });
          await Bun.sleep(5100);
        }
        const before = deeds().length;
        expect(await run(click)).toEqual(worked);
        expect(deeds().slice(before)).toEqual(["press"]);
        // A cancelled one is never used again. His hand cancels none: the brake refuses.
        expect([engine().filter((e) => e.made).length, cancelled()]).toEqual(code === "paused" ? [1, 0] : [2, 1]);
      };

      test(`${who} while the engine still reads: nothing goes out, and the next step works`, async () => {
        const h = await open();
        flag("in-front");
        flag("engine-reads");
        const pressing = h.run(click);
        await until("the search", () => engine().some((e) => e.reads));
        if (typeof end === "number") {
          h.p.kill(end);
          await news(h);
        } else expect(await h.code(end)).toBe("ok");
        if (code === "paused") rmSync(join(dir, "engine-reads"));
        expect(await pressing).toMatchObject({ code, began: undefined });
        expect(deeds()).toEqual([]);
        rmSync(join(dir, "engine-reads"), { force: true });
        await again(h);
      }, 15_000);

      test(`${who} while a step types: not one more letter, the refusal arrives, and the next step works`, async () => {
        const h = await open();
        flag("in-front");
        flag("engine-types");
        const typing = h.run(type("Rina"));
        await until("letters", () => letters() > 3);
        const from = performance.now();
        if (typeof end === "number") {
          h.p.kill(end);
          await news(h);
        } else expect(await h.code(end)).toBe("ok");
        const last = letters(); // the answer and the news come after its end
        expect(await typing).toMatchObject({ code, began: true, typed: last });
        expect(performance.now() - from).toBeLessThan(200);
        await Bun.sleep(30);
        expect(letters()).toBe(last);
        rmSync(join(dir, "engine-types"));
        await again(h);
      }, 15_000);
    }

    /** His hand in another program, seen by the helper. */
    const hand = async (h: Awaited<ReturnType<typeof open>>) => {
      const before = h.events.filter((e) => e.ev === "owner").length;
      h.p.kill(30);
      await until("the owner event", () => h.events.filter((e) => e.ev === "owner").length > before);
    };

    test("the owner's hand in another program: the step is done, without a move of ours just after it, and a step in front waits", async () => {
      const h = await open();
      await hand(h);
      expect(await h.run(click)).toEqual(worked);
      expect(await h.call<any>("front", { behind: "Trial" })).toHaveProperty("front");
      expect(await h.code("act", click)).toBe("paused");
      expect(posted()).toEqual([]);
      flag("blind"); // and what the hand proved does not last
      await Bun.sleep(1100);
      expect(await h.run(click)).toMatchObject({ code: "permission", began: undefined });
      rmSync(join(dir, "blind"));
      rmSync(join(dir, "posted.jsonl"));
      await Bun.sleep(1900);
      expect(await h.run(click)).toEqual(worked);
      expect(posted()).toHaveLength(1);
      expect(deeds()).toEqual(["press", "press"]);
      expect(h.events.filter((e) => e.ev === "owner")).toHaveLength(1);
    }, 15_000);

    test("the owner's hand all the while a step types: the whole text goes out, once", async () => {
      const h = await open(), text = "Rina ".repeat(120);
      flag("engine-types");
      flag("engine-ends");
      const typing = h.run(type(text));
      await until("letters", () => letters() > 3);
      let done = false, moves = 0;
      void typing.then(() => { done = true; });
      while (!done) { h.p.kill(30); moves++; await Bun.sleep(20); }
      expect(await typing).toEqual({ ...worked, typed: text.length });
      expect(moves).toBeGreaterThan(5);
      expect(letters()).toBe(text.length);
      expect(engine().slice(1)).toEqual([expect.objectContaining({ deed: `type("${text}")` }), { typed: text.length }]);
    }, 15_000);

    test("the owner moves and the program comes to the front while a step types: it ends, and does not go on when he leaves", async () => {
      const h = await open();
      flag("engine-types");
      const typing = h.run(type("Rina"));
      await until("letters", () => letters() > 3);
      await hand(h);
      const before = letters();
      await until("more letters", () => letters() > before + 50);
      flag("in-front");
      const end = await typing;
      expect(end).toMatchObject({ code: "paused", began: true, typed: letters() });
      for (const name of ["in-front", "engine-types"]) rmSync(join(dir, name));
      await Bun.sleep(60);
      expect(letters()).toBe(end.typed!);
      expect(await h.run(click)).toEqual(worked);
    });

    test("the window is put away while a step types: it ends with the count, nothing goes out until it is back", async () => {
      const h = await open();
      flag("engine-types");
      const typing = h.run(type("Rina"));
      await until("letters", () => letters() > 3);
      flag("away");
      const end = await typing;
      expect(end).toMatchObject({ code: "away", began: true, typed: letters() });
      rmSync(join(dir, "engine-types"));
      const before = engine().length;
      expect(await h.run(click)).toMatchObject({ code: "away", began: undefined });
      for (const at of [behind, "Trial"]) expect(await h.code("front", { behind: at })).toBe("away");
      expect(engine().length).toBe(before);
      rmSync(join(dir, "away"));
      expect(await h.run(click)).toEqual(worked);
    });

    describe("the window shrinks into the Dock while its program does not answer", () => {
      const asked = () => (existsSync(join(dir, "asked-away")) ? statSync(join(dir, "asked-away")).size : 0);
      const NO_ANSWER = { code: "helper", message: "The program did not answer in time." };
      /** Types, and cuts it after a few letters with this flag. */
      async function cut(h: Awaited<ReturnType<typeof open>>, by: string) {
        flag("engine-types");
        const typing = h.run(type("Selamat pagi, apa kabar?".repeat(20)));
        await until("letters", () => letters() > 3);
        flag(by);
        return { typing };
      }

      test("a step that typed: away with its count once macOS says so, and nothing more goes out", async () => {
        const h = await open();
        const { typing } = await cut(h, "silent");
        await until("a question", () => asked() > 3);
        const last = letters();
        flag("shrunk");
        expect(await typing).toMatchObject({ code: "away", began: true, typed: last });
        expect(letters()).toBe(last);
        const before = asked();
        expect(await h.run(click)).toMatchObject({ code: "away", began: undefined, typed: undefined });
        for (const at of [behind, "Trial"]) expect(await h.code("front", { behind: at })).toBe("away");
        flag("silent-name");
        expect(await h.code("front", { behind: "Trial" })).toBe("away");
        expect(asked() - before).toBe(4); // it was away already: one question each
      });

      test("still drawn after 1.2 s: the program does not answer, as before", async () => {
        const h = await open();
        flag("silent");
        const from = performance.now();
        expect(await h.run(click)).toMatchObject({ ...NO_ANSWER, began: undefined });
        expect(performance.now() - from).toBeGreaterThan(1_150);
        expect(performance.now() - from).toBeLessThan(2_500);
        expect(asked()).toBeGreaterThan(5);
        expect(asked()).toBeLessThanOrEqual(26);
      });

      test("a changed screen is asked about once, and a step that goes well never", async () => {
        const h = await open();
        expect(await h.run(click)).toEqual(worked);
        expect(asked()).toBe(0);
        flag("changed");
        expect(await h.run(click)).toMatchObject({ code: "changed" });
        expect(asked()).toBe(1);
        expect(await h.code("act", click)).toBe("changed"); // in front there is no window to ask about
        expect(asked()).toBe(1);
      });

      test("a changed screen after some letters: away with their count, and the rest of the step is the other letters", async () => {
        const h = await open();
        flag("shrunk");
        const { typing } = await cut(h, "changed");
        const end = await typing, text = "Selamat pagi, apa kabar?".repeat(20);
        expect(end).toMatchObject({ code: "away", began: true, typed: letters() });
        const left = restOf({ do: "act", line: 1, text: "type", act: { verb: "type", text } }, { ...refusal("away"), typed: end.typed, began: end.began }, "Trial");
        expect(left).toMatchObject({ step: { act: { verb: "type", text: text.slice(letters()) } } });
      });

      for (const end of ["stop", "cancel"] as const)
        test(`${end} ends the waiting at once`, async () => {
          const h = await open();
          flag("silent");
          const step = h.run(click);
          await until("a question", () => asked() > 1);
          const from = performance.now();
          expect(await h.code(end)).toBe("ok");
          expect(await step).toMatchObject(NO_ANSWER);
          expect(performance.now() - from).toBeLessThan(400);
        });
    });

    test("the owner's hand while nobody knows which program is in front: nothing goes out", async () => {
      const h = await open();
      await hand(h);
      flag("front-unknown");
      expect(await h.run(click)).toMatchObject({ code: "paused", began: undefined });
      expect(await h.code("front", { behind: "Trial" })).toBe("paused");
      expect(engine()).toEqual([]);
    });

    test("without the owner's hand it does not matter that the program is in front, and nobody asks", async () => {
      const h = await open();
      flag("in-front");
      expect(await h.run(click)).toEqual(worked);
      expect(await h.run(type("ab"))).toMatchObject({ typed: 2 });
      expect(existsSync(join(dir, "asked-front"))).toBe(false);
    });

    for (const [who, end, code] of [["Stop", (h) => h.code("stop"), "stopped"], ["cancel", (h) => h.code("cancel"), "helper"], ["Esc", (h) => h.p.kill(31), "stopped"], ["a locked screen", () => flag("locked"), "locked"],
      ["a lost connection", (h) => h.close(), null]] as [string, (h: Awaited<ReturnType<typeof open>>) => unknown, string | null][])
      test(`${who} ends a step that goes on beside the owner's hand`, async () => {
        const h = await open();
        flag("engine-types");
        const typing = h.run(type("Rina"));
        await until("letters", () => letters() > 3);
        await hand(h);
        const before = letters();
        await until("more letters", () => letters() > before + 20);
        h.p.kill(30);
        await end(h);
        await until("its end", () => engine().some((e) => e.typed));
        const last = letters();
        if (code) expect(await typing).toMatchObject({ code, began: true, typed: last });
        await Bun.sleep(30);
        expect([letters(), engine().at(-1)]).toEqual([last, expect.objectContaining({ typed: last })]);
      });

    test("a look behind lasts when the owner moves, and is never good for a step in front; one made in front is gone", async () => {
      writeFileSync(join(dir, "window.json"), JSON.stringify({ nodes: [{ name: "Save" }] }));
      const h = await open(), on = (snap: string) => ({ ...click, act: { ...click.act, snap } });
      const look = async (fields: object) => (await h.call<any>("find", { named: { name: "Save" }, wait: 0, scroll: false, ...fields })).snap.id as string;
      const front = await look({});
      expect(await h.run(on(front))).toEqual(worked);
      await hand(h);
      expect(await h.run(on(front))).toMatchObject({ code: "see-first" });
      const back = await look({ behind });
      await Bun.sleep(300); // the next move is told again
      await hand(h);
      expect(await h.run(on(back))).toEqual(worked);
      await Bun.sleep(5100);
      expect([await h.code("probe", on(back)), await h.code("act", on(back))]).toEqual(["see-first", "see-first"]);
      expect(await h.run(on(back))).toEqual(worked);
    }, 15_000);

    test("steps sent right behind a cancel begin when the cancelled one is over, behind and in front", async () => {
      const { call, code, run } = await open();
      flag("engine-types");
      const typing = run(type("Rina"));
      await until("a letter", () => letters() > 0);
      rmSync(join(dir, "engine-types")); // for the next one
      const [ended, behindNext, frontNext] = await Promise.all([code("cancel"), run(click), call<any>("act", click)]);
      expect([ended, behindNext, frontNext]).toEqual(["ok", worked, opened]);
      const typed = letters();
      expect(await typing).toMatchObject({ code: "helper", began: true, typed });
      expect(engine().filter((e) => !e.cancelled).map((e) => e.deed ?? e)).toEqual([{ made: true }, 'type("Rina")', { typed }, { made: true }, "press"]);
      rmSync(join(dir, "posted.jsonl")); // the click in front was meant to go out
    });

    test("a cancel right after a step was done: the next step works", async () => {
      const { code, run } = await open();
      expect(await run(click)).toEqual(worked);
      expect(await code("cancel")).toBe("ok");
      expect(cancelled()).toBe(1);
      expect(await run(click)).toEqual(worked);
      expect(engine().filter((e) => e.made)).toHaveLength(2);
    });

    test("the screen locks while a step types: it ends, and the next one works once it is open", async () => {
      const { run } = await open();
      flag("engine-types");
      const typing = run(type("Rina"));
      await until("letters", () => letters() > 3);
      flag("locked");
      const end = await typing;
      expect(end).toMatchObject({ code: "locked", began: true, typed: letters() });
      expect(await run(click)).toMatchObject({ code: "locked", began: undefined });
      for (const name of ["locked", "engine-types"]) rmSync(join(dir, name));
      expect(await run(click)).toEqual(worked);
    });

    test("a Stop during our last look: the step does not go out", async () => {
      const { code, run } = await open();
      flag("engine-looks");
      const pressing = run(click);
      await until("the look", () => existsSync(join(dir, "looking")));
      expect(await code("stop")).toBe("ok");
      rmSync(join(dir, "looking"));
      expect(await pressing).toMatchObject({ code: "stopped", began: undefined });
      expect(deeds()).toEqual([]);
    });

    test("a program's own field is filled too, though it grows, and counts only as our own look says", async () => {
      const { call, run } = await open(), fill = act("fill", { text: "Rina" });
      flag("native-field");
      await call("probe", { ...fill, behind });
      expect(await run(fill)).toEqual({ ...shown, typed: 4, same: true });
      expect(await run(act("fill", { text: "" }))).toEqual({ ...shown, typed: 0, same: true });
      flag("shows-other");
      expect(await run(fill)).toEqual({ ...other, typed: 4, same: false });
      rmSync(join(dir, "shows-other"));
      flag("no-value");
      expect(await run(fill)).toEqual({ ...sent, typed: 4, same: null });
    });

    test("a program's own field that becomes a password field or loses the keyboard gets nothing more", async () => {
      const { run } = await open(), fill = act("fill", { text: "Rina" });
      flag("native-field");
      flag("turns-secret");
      expect(await run(fill)).toMatchObject({ code: "secure", began: true });
      rmSync(join(dir, "turns-secret"));
      flag("moves-focus");
      expect(await run(fill)).toMatchObject({ code: "changed", message: "The keyboard went elsewhere, so the rest was not typed.", began: true });
      expect(engine().filter((e) => e.rest)).toEqual([]);
      expect(existsSync(join(dir, "read"))).toBe(false);
    });

    test("a scroll both ways goes on although its first part moved the element; a change before it lets nothing go out", async () => {
      const { run } = await open(), both = act("scroll", { dx: 30, dy: 50 });
      expect(await run(both)).toEqual(worked);
      expect(engine().slice(1)).toEqual([expect.objectContaining({ deed: "scroll(dx: 30.0, dy: 50.0)" }), { rest: true }]);
      flag("renamed");
      expect(await run(both)).toMatchObject({ code: "changed", began: undefined });
      expect(engine().filter((e) => e.rest)).toHaveLength(1);
    });

    test("a repeated key goes on although its first press moved the keyboard; a change before it lets nothing go out", async () => {
      const { run } = await open(), tabs = { act: { verb: "key", snap: "s1", keys: "tab", times: 5 }, expect: "h1" };
      expect(await run(tabs)).toMatchObject({ typed: 5 });
      expect(engine().slice(1)).toEqual([expect.objectContaining({ deed: "key(tab, 0) x5" }), { rest: true }]);
      flag("renamed");
      expect(await run(tabs)).toMatchObject({ code: "changed", began: undefined });
      expect(engine().filter((e) => e.rest)).toHaveLength(1);
    });

    test("a repeated key that is broken off names the presses that went out, never none and never all", async () => {
      const { run } = await open(), tabs = { act: { verb: "key", snap: "s1", keys: "tab", times: 3 }, expect: "h1" };
      flag("no-element"); // the engine ends it without an error
      expect(await run(tabs)).toMatchObject({ code: "helper", message: "Only 1 of 3 presses went out.", began: true, typed: 1 });
      rmSync(join(dir, "no-element"));
      flag("breaks-off");
      expect(await run(tabs)).toMatchObject({ code: "changed", began: true, typed: 1 });
    });

    for (const [doing, name, fields, begun] of [["reads", "engine-reads", click, () => engine().some((e) => e.reads)], ["types", "engine-types", type("Rina"), () => letters() > 3]] as const)
      test(`a lost connection while the engine ${doing} ends it too, and the next connection works`, async () => {
        const { p, close, run } = await open();
        flag(name);
        void run(fields);
        await until("its begin", begun);
        close();
        await until("its end", () => cancelled() === 1);
        const last = letters();
        rmSync(join(dir, name));
        expect(await (await dial()).call<any>("act", { ...click, behind })).toEqual(worked);
        expect(letters()).toBe(last);
        expect(deeds()).toEqual(doing === "reads" ? ["press"] : ['type("Rina")', "press"]);
        expect(p.exitCode).toBeNull();
      });

    // What a Chrome-like program was asked for: all of its tree, and later not any more.
    const tree = () => (existsSync(join(dir, "tree")) ? readFileSync(join(dir, "tree"), "utf8").trim().split("\n") : []);
    const on = "4242 AXManualAccessibility true", off = "4242 AXManualAccessibility false";
    for (const [who, end] of [["a release", (h) => h.call("release")], ["Stop", (h) => h.call("stop")], ["Esc", (h) => h.p.kill(31)], ["a lost connection", (h) => h.close()],
      ["the end of the helper", (h) => h.p.kill("SIGTERM")]] as [string, (h: Awaited<ReturnType<typeof open>>) => unknown][])
      test(`${who} switches off once what was switched on in a Chrome-like program`, async () => {
        flag("chrome");
        const h = await open();
        await h.call("front", { behind });
        await h.call("front", { behind });
        expect(tree()).toEqual([on]);
        await end(h);
        await until("the switching off", () => tree().length > 1);
        h.p.kill("SIGTERM");
        await h.p.exited;
        expect(tree()).toEqual([on, off]);
      });

    test("a cancel leaves the tree on for the next step, and the brake keeps it off", async () => {
      flag("chrome");
      const h = await open();
      await h.call("stop");
      expect(await h.code("front", { behind })).toBe("stopped");
      expect(tree()).toEqual([]);
      await h.call("resume");
      await h.call("front", { behind });
      await h.call("cancel");
      await h.call("front", { behind });
      expect(tree()).toEqual([on]);
      await h.call("release");
      await h.call("front", { behind });
      expect(tree()).toEqual([on, off, on]);
    });

    describe("a picture of that window for the owner", () => {
      const saw = (h: { call: any }, fields: object = {}): Promise<any> => h.call("frame", fields).then((r: any) => [Buffer.from(r.data, "base64").toString(), r.w, r.h], (e: HelperError) => e.code);
      const display = ["display", 1440, 900], window = ["window 7 of 4242", 1280, 800];

      test("shows the window asked for, and without one the display as before", async () => {
        const h = await open();
        expect(await saw(h, { behind })).toEqual(window);
        expect(await saw(h)).toEqual(display);
      });

      test("a window that is gone, a program that ended or one of the never list is refused, never the display instead", async () => {
        const h = await open(), finder = Number(Bun.spawnSync(["pgrep", "-x", "Finder"]).stdout.toString().trim().split("\n")[0]);
        expect(finder).toBeGreaterThan(0);
        const none = 0xffffffff; // no window has this number, so no picture is taken
        expect(await saw(h, { behind: { pid: finder, windowId: none } })).toBe("changed");
        expect(await saw(h, { behind: { pid: 0x7ffffff0, windowId: none } })).toBe("changed");
        expect(await saw(h, { behind: { pid: h.p.pid, windowId: none } })).toBe("never"); // the helper itself
      });

      test("without a number for both it is bad input; locked and without Accessibility say so", async () => {
        const h = await open();
        for (const wrong of [{}, { pid: 4242 }, { windowId: 7 }, { pid: "4242", windowId: 7 }, { pid: 4242, windowId: 7.5 }, { pid: 4242, windowId: -1 }, { pid: 2 ** 40, windowId: 7 }, "Trial", null])
          expect([wrong, await saw(h, { behind: wrong })]).toEqual([wrong, "bad-input"]);
        for (const [name, code] of [["locked", "locked"], ["no-ax", "permission"]] as const) {
          flag(name);
          expect(await saw(h, { behind })).toBe(code);
          rmSync(join(dir, name));
        }
        expect(await saw(h, { behind })).toEqual(window);
      });

      test("the look the agent works by stays good, and a step does not wait for the picture nor the picture for it", async () => {
        writeFileSync(join(dir, "window.json"), JSON.stringify({ nodes: [{ name: "Save" }] }));
        const h = await open(), snap = (await h.call<any>("find", { named: { name: "Save" }, wait: 0, scroll: false })).snap.id as string;
        const on = { ...click, act: { ...click.act, snap } };
        expect(await saw(h, { behind })).toEqual(window);
        expect(await h.code("probe", on)).toBe("ok");
        flag("engine-reads"); // the step holds the work queue until this goes
        const step = h.run(click);
        await until("the step", () => engine().some((e) => e.reads));
        expect(await saw(h, { behind })).toEqual(window);
        expect(deeds()).toEqual([]);
        rmSync(join(dir, "engine-reads"));
        expect(await step).toEqual(worked);
        flag("picture-takes");
        const picture = saw(h, { behind });
        await until("the picture", () => existsSync(join(dir, "taking")));
        expect(await h.run(click)).toEqual(worked);
        // The agent's own pictures come from another camera; the owner gets one at a time.
        expect(await h.code("see", { image: true, behind })).toBe("ok");
        expect(await h.code("settle", { max: 300, behind })).toBe("ok");
        expect(existsSync(join(dir, "glanced"))).toBe(true);
        expect([await saw(h, { behind }), await saw(h)]).toEqual(["busy", "busy"]);
        rmSync(join(dir, "picture-takes"));
        expect(await picture).toEqual(window);
      });
    });

    test("a program is found by its name, and one that does not run is not started", async () => {
      const { call } = await open();
      const front = (name: string) => call<any>("front", { behind: name }).then((r) => r, (e: HelperError) => [e.code, e.message]);
      expect(await front("Trial")).toHaveProperty("front");
      expect(await front("No Such Program 343")).toEqual(["bad-input", '"No Such Program 343" is not running.']);
      expect(await call("front", { behind: { pid: "x" } }).then(() => null, (e: HelperError) => e.code)).toBe("bad-input");
    });
  });

  test("the newest connection counts, and SIGTERM lets go first", async () => {
    const p = await start(), old = await dial(), h = await dial();
    await until("the old one to end", () => old.events.some((e) => e.ev === "gone"));
    h.call("act", drag).catch(() => {});
    await until("the press", () => posted().some((e) => e.type === 1));
    p.kill("SIGTERM");
    expect(await p.exited).toBe(0);
    expect(posted().at(-1).type).toBe(2);
    expect(held()).toBe(false);
  });

  test("does nothing while idle and stays small", async () => {
    const p = await start(), h = await dial();
    await h.call("act", type("warm up"));
    const ps = (field: string) => Bun.spawnSync(["ps", "-o", `${field}=`, "-p", String(p.pid)]).stdout.toString().trim();
    const cpu = () => ps("time").split(":").reduce((sum, part) => sum * 60 + Number(part), 0);
    await Bun.sleep(300);
    // Two steps of ps's clock: what an empty AppKit program uses too. A busy Mac may spoil one window; a spin shows in all of them.
    const used: number[] = [];
    while (used.length < 3 && !(used.at(-1)! <= 0.021)) {
      const before = cpu();
      await Bun.sleep(3000);
      used.push(cpu() - before);
    }
    expect(Math.min(...used)).toBeLessThanOrEqual(0.021);
    expect(Number(ps("rss")) / 1024).toBeLessThan(150);
  }, 15_000);

  test("what Finder opens and what a paste brings is told, and a password manager is never seen, on a made-up screen", () => {
    const p = Bun.spawnSync([trial, `${MARKER}-opens`], { timeout: 60_000 });
    const out = JSON.parse(p.stdout.toString()) as Record<string, boolean>;
    expect(Object.entries(out).filter(([, ok]) => !ok).map(([name]) => name)).toEqual([]);
    for (const i of [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]) expect(Object.keys(out).some((name) => name.startsWith(`${i} `))).toBe(true); // each case of the plan
    for (const i of [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]) expect(Object.keys(out).some((name) => name.startsWith(`menu ${i} `))).toBe(true); // a right click, then "Open"
    expect(Object.keys(out).filter((name) => name.startsWith("id: "))).toHaveLength(6);
    console.log(p.stderr.toString().match(/^look, ms.*$/m)?.[0]);
  }, 65_000);

  test("a file in a column is a row with its name, and the box of a rename is a text field, on a made-up screen", () => {
    const p = Bun.spawnSync([trial, `${MARKER}-files`], { timeout: 60_000 });
    const out = JSON.parse(p.stdout.toString()) as Record<string, boolean>;
    expect(Object.entries(out).filter(([, ok]) => !ok).map(([name]) => name)).toEqual([]);
    for (const i of [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]) expect(Object.keys(out).some((name) => name.startsWith(`${i} `))).toBe(true); // each case of the plan
  }, 65_000);

  test("the helper and the rules know the same programs and endings", () => {
    const source = (path: string) => readFileSync(join(import.meta.dir, "..", path), "utf8");
    /** The texts between a list's name and its closing bracket. */
    const list = (path: string, name: string) => {
      const found = source(path).match(new RegExp(`let ${name}\\b[^=]*= \\[([^\\]]*)\\]|const ${name} = (?:new Set\\()?\\[([^\\]]*)\\]`));
      return [...(found?.[1] ?? found?.[2] ?? "").replace(/\/\/.*$/gm, "").matchAll(/"([^"]+)"/g)].map((m) => m[1]!).sort();
    };
    const tree = "native/desktop/Tree.swift", rules = "src/desktop/desktop.programs.ts";
    expect(list(rules, "NEVER_IDS").length).toBeGreaterThan(15);
    expect(list(tree, "neverIds")).toEqual(list(rules, "NEVER_IDS"));
    expect(list(rules, "NEVER_APPS").length).toBeGreaterThan(15);
    expect(list(tree, "neverNames")).toEqual(list(rules, "NEVER_APPS"));
    // All but macOS's own tools and launchers: a title there does tell our page.
    const editors = list(tree, "titleMeansNothing"), others = /^com\.(?:raycast|runningwithcrayons|apple\.(?:systempreferences|scripteditor2|automator|shortcuts|installer|diskutility|activitymonitor))$/;
    expect(editors).toEqual(list(rules, "PROTECTED_IDS").filter((id) => !others.test(id)));
    const endings = [...source("src/desktop/desktop.starts.ts").matchAll(/^const (?:RUNS|SCRIPT)_RE = \/\\\.\(\?:([^)]+)\)\$\/i;$/gm)].flatMap((m) => m[1]!.split("|"));
    expect(endings.length).toBeGreaterThan(20);
    expect(list("native/desktop/Place.swift", "runEndings")).toEqual(endings.sort());
  });
});
