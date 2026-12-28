import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compileHelper, DESKTOP_BIN, DESKTOP_TRIAL, helperVersion, SWIFT_FLAGS, swiftFiles } from "../scripts/build.desktop.ts";
import { connectHelper, type HelperError, type HelperEvent } from "../src/desktop/desktop.client.ts";

const MARKER = "CM_TRIAL_BUILD_NEVER_SHIPPED"; // only in native/desktop/trial/Trial.swift

describe("the committed helper", () => {
  const read = (name: string) => readFileSync(join(DESKTOP_BIN, name));

  test("was built from the committed sources (else run `bun run build:desktop` on a Mac)", () => {
    expect(read("version").toString().trim()).toBe(helperVersion());
    expect(read("binary.sha256").toString().trim()).toBe(createHash("sha256").update(read("helper")).digest("hex"));
  });

  test("is universal, small and complete", () => {
    expect(readdirSync(DESKTOP_BIN).sort()).toEqual(["AppIcon.icns", "Info.plist", "binary.sha256", "helper", "version"]);
    expect(readdirSync(DESKTOP_BIN).reduce((sum, name) => sum + statSync(join(DESKTOP_BIN, name)).size, 0)).toBeLessThanOrEqual(2 * 1024 * 1024);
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
    const helper = await connectHelper((e) => events.push(e), { path: path() });
    stop.push(() => helper.close());
    const code = (m: Parameters<typeof helper.call>[0], fields?: Record<string, unknown>) => helper.call(m, fields).then(() => "ok", (e: HelperError) => e.code);
    return { ...helper, events, code };
  }
  /** Sends raw bytes; resolves with what came back when the helper ended it, or after 300 ms. */
  const raw = (bytes: Buffer) => new Promise<{ closed: boolean; data: string }>((resolve) => {
    let data = "";
    const s = connect(path()), timer = setTimeout(() => { s.destroy(); resolve({ closed: false, data }); }, 300);
    s.on("connect", () => s.write(bytes));
    s.on("data", (d) => { data += d.toString("latin1"); });
    s.on("error", () => {});
    s.on("close", () => { clearTimeout(timer); resolve({ closed: true, data }); });
  });
  const frame = (body: string) => { const b = Buffer.from(body), head = Buffer.alloc(4); head.writeUInt32BE(b.length); return Buffer.concat([head, b]); };
  const drag = { act: { verb: "drag", snap: "s1", at: { ref: 0 }, to: { ref: 1 } }, expect: "h1" };
  const click = { act: { verb: "click", snap: "s1", at: { ref: 0 } }, expect: "h1" };
  const type = (text: string) => ({ act: { verb: "type", snap: "s1", text }, expect: "h1" });

  test("every part does what it should", () => {
    const p = Bun.spawnSync([trial, `${MARKER}-self`], { timeout: 20_000 });
    const out = JSON.parse(p.stdout.toString()) as Record<string, boolean>;
    expect(Object.entries(out).filter(([, ok]) => !ok).map(([name]) => name)).toEqual([]);
    expect(Object.keys(out).length).toBeGreaterThanOrEqual(27);
    expect(readFileSync(trial).includes(MARKER)).toBe(true); // so its absence in the shipped one means something
  });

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
    expect(await h.call<any>("hello")).toEqual({ version: "trialversion", grants: { ax: true, screen: true } });
    expect(await h.call<any>("see", { image: false })).toEqual({ snap: { id: "s1", nodes: [] } });
    expect(await h.code("act", click)).toBe("ok");
    expect(posted().map((e) => e.type)).toEqual([5, 1, 2]);
    expect(posted().every((e) => e.mark)).toBe(true);
    h.close();
    expect(await p.exited).toBe(0);
  });

  test("bad frames and messages end in an error or a closed connection, never a crash", async () => {
    const p = await start();
    const big = Buffer.alloc(4); big.writeUInt32BE(8 * 1024 * 1024 + 1);
    for (const bytes of [big, Buffer.alloc(4), frame("{no json"), frame("[1]"), frame("\xff")]) expect(await raw(bytes)).toEqual({ closed: true, data: "" });
    expect((await raw(frame('{"m":"hello"}'))).data).toContain('"bad-input"');
    expect((await raw(Buffer.from([0, 0]))).closed).toBe(false);
    const h = await dial();
    for (const [m, fields] of [["hell", {}], ["see", {}], ["see", { image: 1 }], ["probe", {}], ["act", {}], ["act", { act: click.act }], ["ask-grant", { which: "all" }], ["card", {}], ["card", { ask: "a", kind: "ask", title: "T", lang: "en", until: 5 }], ["card-close", {}],
      ["act", type("x".repeat(2001))], ["act", type("")]] as const) expect([m, await h.code(m as "see", fields)]).toEqual([m, "bad-input"]);
    expect(p.exitCode).toBe(null);
    expect(posted()).toEqual([]);
  });

  test("types 2,000 characters of every kind, complete and in order", async () => {
    await start();
    const h = await dial(), one = "é, 你好, 👨‍👩‍👧, a\n";
    const text = [...one.repeat(200)].slice(0, 2000).join("");
    expect(await h.call<any>("act", type(text))).toEqual({ typed: 2000 });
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
    expect(all.at(-1).type).toBe(2);
    expect(all.at(-1).x).toBeLessThan(300);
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
    await (await dial()).call("hello"); // answered only after the release
    expect(posted().slice(before).map((e) => e.type)).toEqual([2]);
    expect(held()).toBe(false);
    writeFileSync(join(dir, "held.json"), "{broken");
    await start();
    await (await dial()).call("hello");
    expect(posted().slice(before + 1).map((e) => e.type)).toEqual([2, 4]); // unreadable: both buttons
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
    expect(h.events).toContainEqual({ ev: "owner" });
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
    await h.call("hello");
    const card = { ask: "a", kind: "ask", title: "T", lang: "en", until: Date.now() + 60_000 };
    const on = async (name: string, code: string, calls: [Parameters<typeof h.code>[0], object][]) => {
      flag(name);
      for (const [m, fields] of calls) expect([name, m, await h.code(m, fields as Record<string, unknown>)]).toEqual([name, m, code]);
      rmSync(join(dir, name));
    };
    await on("locked", "locked", [["see", { image: true }], ["probe", click], ["act", click], ["frame", {}], ["card", card]]);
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
    await h.call("hello");
    await h.call("act", type("warm up"));
    const ps = (field: string) => Bun.spawnSync(["ps", "-o", `${field}=`, "-p", String(p.pid)]).stdout.toString().trim();
    const cpu = () => ps("time").split(":").reduce((sum, part) => sum * 60 + Number(part), 0);
    await Bun.sleep(300);
    const before = cpu();
    await Bun.sleep(3000);
    expect(cpu() - before).toBeLessThanOrEqual(0.011); // one step of ps's clock
    expect(Number(ps("rss")) / 1024).toBeLessThan(150);
  }, 10_000);
});
