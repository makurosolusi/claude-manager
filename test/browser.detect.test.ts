import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { readDetection, runDetection } from "../src/browser/browser.detect.ts";
import { detectionFile, shotsDir } from "../src/browser/browser.paths.ts";
import { persistCause, persistProbe } from "../src/browser/browser.persist.ts";
import type { ChromeInfo } from "../src/browser/browser.types.ts";
import { type FakeAb, writeFakeAb } from "./browser/fake.ab.helper.ts";
import { type PageServer, start } from "./browser/page.server.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const chrome: ChromeInfo = { path: "/opt/chrome", version: "131.0.6778.86", major: 131 }; // test-only
const savedFakeDir = process.env.FAKE_AB_DIR;

let fake: FakeAb;
let site: PageServer;
let root: string;
beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "cm-detect-test-"));
  fake = writeFakeAb(join(root, "fake"));
  process.env.FAKE_AB_DIR = fake.dir; // runAb passes the parent env through, as the real CLI gets it
  site = await start();
});
afterEach(async () => {
  fake.stopAll();
  await site.stop();
  if (savedFakeDir === undefined) delete process.env.FAKE_AB_DIR; else process.env.FAKE_AB_DIR = savedFakeDir;
  rmSync(root, { recursive: true, force: true });
});

/** --session and --profile values of every call the fake recorded. */
const flag = (name: string) => [...new Set(fake.calls().map((c) => c.argv[c.argv.indexOf(name) + 1]).filter((v): v is string => !!v))];

describe("runDetection", () => {
  test("saves a screenshot per page, writes detection.json and closes its own session and profile", async () => {
    const pages = [{ name: "alpha", url: `${site.url}/` }, { name: "beta", url: `${site.url}/login` }];
    const { detection, pages: out } = await runDetection({ bin: fake.bin, chrome, pages, settleMs: 0, now: () => new Date("2026-12-15T10:00:00.000Z") });
    expect(out.map((p) => p.error)).toEqual([undefined, undefined]);
    expect(detection.shots).toHaveLength(2);
    for (const s of detection.shots) {
      expect(s.startsWith(shotsDir())).toBe(true);
      expect(s).toMatch(/check-2026-12-15T10-00-00-000Z-(alpha|beta)\.png$/);
      expect(existsSync(s)).toBe(true);
    }
    expect(detection).toMatchObject({ chromeVersion: "131.0.6778.86", headless: true, at: "2026-12-15T10:00:00.000Z" });
    expect(JSON.parse(readFileSync(detectionFile(), "utf8"))).toEqual(detection);
    expect(readDetection()).toEqual(detection);
    const [session] = flag("--session");
    expect(flag("--session")).toHaveLength(1);
    expect(session).toMatch(/^b-check-/);
    expect(fake.session(session!)).toBeNull(); // closed by its exact id
    expect(existsSync(flag("--profile")[0]!)).toBe(false); // temp profile removed
  });

  test("uses our launch recipe: real Chrome, automation flag, never the agent-browser --user-agent", async () => {
    await runDetection({ bin: fake.bin, chrome, pages: [{ name: "a", url: `${site.url}/` }], settleMs: 0 });
    const open = fake.calls().find((c) => c.argv.includes("open"))!.argv;
    expect(open).toContain("--executable-path");
    expect(open[open.indexOf("--args") + 1]).toContain("--disable-blink-features=AutomationControlled");
    expect(open).not.toContain("--user-agent");
  });

  test("a page that fails is reported, not thrown, and the others still run", async () => {
    const dead = await start();
    const deadUrl = `${dead.url}/`;
    await dead.stop();
    const { detection, pages } = await runDetection({ bin: fake.bin, chrome, pages: [{ name: "down", url: deadUrl }, { name: "up", url: `${site.url}/` }], settleMs: 0 });
    expect(pages[0]).toMatchObject({ name: "down", shot: null });
    expect(pages[0]!.error).toContain("open failed");
    expect(pages[1]!.shot).not.toBeNull();
    expect(detection.shots).toHaveLength(1);
  });

  test("a binary that cannot start reports every page as failed and still writes detection.json", async () => {
    const bad = join(root, "bad-ab");
    writeFileSync(bad, "#!/bin/sh\necho boom >&2\nexit 3\n");
    chmodSync(bad, 0o755);
    const { detection, pages } = await runDetection({ bin: bad, chrome: null, pages: [{ name: "a", url: "http://127.0.0.1:1/" }], settleMs: 0 });
    expect(pages[0]!.error).toContain("boom");
    expect(detection).toMatchObject({ chromeVersion: null, shots: [] });
    expect(existsSync(detectionFile())).toBe(true);
    expect(readdirSync(root).filter((n) => n.startsWith("cm-detect-"))).toEqual([]);
  });

  test("readDetection is null before any run and for a half-written file", () => {
    expect(readDetection()).toBeNull();
    mkdirSync(dirname(detectionFile()), { recursive: true });
    writeFileSync(detectionFile(), "{not json");
    expect(readDetection()).toBeNull();
  });
});

describe("persistProbe", () => {
  test("ok when the cookie survives a close and reopen of the same profile; session and profile cleaned up", async () => {
    expect(await persistProbe({ bin: fake.bin, chrome })).toEqual({ ok: true });
    const [session] = flag("--session");
    expect(session).toMatch(/^b-probe-/);
    expect(fake.session(session!)).toBeNull();
    expect(existsSync(flag("--profile")[0]!)).toBe(false);
    expect(fake.calls().filter((c) => c.argv.includes("close")).length).toBeGreaterThanOrEqual(2); // mid-probe close and the final one
  });

  test("a binary that forgets cookies fails with the message and the Linux cause", async () => {
    const forgetful = join(root, "forgetful-ab");
    writeFileSync(forgetful, `#!${process.execPath}\nconsole.log("cookie:set");\n`);
    chmodSync(forgetful, 0o755);
    const r = await persistProbe({ bin: forgetful, chrome, platform: "linux", display: ":0" });
    expect(r).toMatchObject({ ok: false, message: "logins will not persist on this machine" });
    if (!r.ok) {
      expect(r.cause).toContain("keyring");
      expect(r.cause).toContain("cookie was gone");
    }
  });

  test("a failing open is reported with the binary's own error", async () => {
    const broken = join(root, "broken-ab");
    writeFileSync(broken, "#!/bin/sh\necho 'no chrome here' >&2\nexit 1\n");
    chmodSync(broken, 0o755);
    const r = await persistProbe({ bin: broken, chrome: null });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.cause).toContain("no chrome here");
  });

  test("a hung binary is cut off by the budget", async () => {
    const hung = join(root, "hung-ab");
    writeFileSync(hung, "#!/bin/sh\nexec sleep 30\n");
    chmodSync(hung, 0o755);
    const t0 = Date.now();
    const r = await persistProbe({ bin: hung, chrome, timeoutMs: 600 });
    expect(r.ok).toBe(false);
    expect(Date.now() - t0).toBeLessThan(15_000);
    if (!r.ok) expect(r.cause).toContain("timed out");
  }, 20_000);

  test("persistCause names snap Chromium, a missing DISPLAY and the keyring", () => {
    const snap = { ...chrome, path: "/snap/chromium/current/chrome" };
    expect(persistCause(snap, "linux", ":0").cause).toContain("snap");
    expect(persistCause(chrome, "linux", undefined).cause).toContain("DISPLAY");
    expect(persistCause(chrome, "linux", ":0").cause).toContain("keyring");
    expect(persistCause(chrome, "darwin", undefined).cause).toContain("profile directory");
  });
});
