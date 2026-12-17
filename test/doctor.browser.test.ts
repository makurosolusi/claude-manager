import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agentBrowserPath, detectionFile, profilesDir } from "../src/browser/browser.paths.ts";
import { AGENT_BROWSER_PIN } from "../src/browser/browser.pin.ts";
import type { ChromeInfo } from "../src/browser/browser.types.ts";
import { type BrowserDeps, checkBrowser } from "../src/commands/doctor.browser.ts";
import { type FakeAb, writeFakeAb } from "./browser/fake.ab.helper.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const chrome: ChromeInfo = { path: "/opt/chrome", version: "131.0.6778.86", major: 131 }; // test-only
const NOW = Date.parse("2026-12-15T12:00:00.000Z");
const labels = (cs: { label: string }[]) => cs.map((c) => c.label);

const deps = (o: BrowserDeps = {}): BrowserDeps => ({ binary: async () => "/bin/fake-ab", chrome: async () => chrome, probe: async () => ({ ok: true }), now: () => NOW, ...o });

describe("checkBrowser rows", () => {
  test("everything healthy: pinned binary, Chrome version, writable profiles, persistence ok, no check yet", async () => {
    const cs = await checkBrowser(deps());
    expect(cs.map((c) => c.ok)).toEqual([true, true, true, true, true]);
    expect(labels(cs)).toEqual([
      `agent-browser ${AGENT_BROWSER_PIN.version} installed`,
      "Chrome 131.0.6778.86 found at /opt/chrome",
      `browser profiles: ${profilesDir()} is writable`,
      "browser logins persist across restarts",
      'browser check: not run yet (run "claude-manager browser check" to save detection screenshots)',
    ]);
  });

  test("no Chrome: stealth off, and the persistence probe does not run", async () => {
    let probed = false;
    const cs = await checkBrowser(deps({ chrome: async () => null, probe: async () => { probed = true; return { ok: true }; } }));
    expect(probed).toBe(false);
    expect(cs[1]).toMatchObject({ ok: "warn" });
    expect(cs[1]!.label).toContain("stealth off");
    expect(cs[1]!.label).toContain("Fix: ");
    expect(labels(cs).some((l) => l.includes("persist"))).toBe(false);
  });

  test("no Chrome: Linux points at install --with-deps, macOS keeps the plain advice", async () => {
    const linux = await checkBrowser(deps({ chrome: async () => null, platform: "linux" }));
    expect(linux[1]!.label).toContain("browser install --with-deps");
    const mac = await checkBrowser(deps({ chrome: async () => null, platform: "darwin" }));
    expect(mac[1]!.label.endsWith("Fix: install Google Chrome")).toBe(true);
  });

  test("no binary: warns with the install command and skips the probe", async () => {
    let probed = false;
    const cs = await checkBrowser(deps({ binary: async () => undefined, probe: async () => { probed = true; return { ok: true }; } }));
    expect(probed).toBe(false);
    expect(cs[0]).toMatchObject({ ok: "warn" });
    expect(cs[0]!.label).toContain("not installed yet");
    expect(cs[0]!.label).toContain('Fix: run "claude-manager browser install"');
  });

  test("a failed probe warns with the message, the cause and a fix; a probe that throws warns too", async () => {
    const failed = await checkBrowser(deps({ probe: async () => ({ ok: false, message: "logins will not persist on this machine", cause: "snap Chromium cannot write profiles (reopen: x)", fix: "install Google Chrome from the .deb package" }) }));
    expect(failed[3]).toEqual({ ok: "warn", label: "logins will not persist on this machine: snap Chromium cannot write profiles (reopen: x). Fix: install Google Chrome from the .deb package" });
    const thrown = await checkBrowser(deps({ probe: async () => { throw new Error("spawn ENOENT"); } }));
    expect(thrown[3]!.ok).toBe("warn");
    expect(thrown[3]!.label).toContain("spawn ENOENT");
    expect(thrown[3]!.label).toContain("Fix: ");
  });

  test("profile dir that cannot be created is a FAIL", async () => {
    mkdirSync(join(profilesDir(), ".."), { recursive: true });
    writeFileSync(profilesDir(), "a file where the directory should be");
    const cs = await checkBrowser(deps());
    const row = cs.find((c) => c.label.startsWith("browser profiles:"))!;
    expect(row.ok).toBe(false);
    expect(row.label).toContain("not writable");
  });

  test("last detection age: today, 1 day, N days", async () => {
    mkdirSync(join(detectionFile(), ".."), { recursive: true });
    const write = (at: string) => writeFileSync(detectionFile(), JSON.stringify({ chromeVersion: "131", os: "x", headless: true, at, shots: ["a.png", "b.png"] }));
    write("2026-12-15T01:00:00.000Z");
    expect(labels(await checkBrowser(deps())).at(-1)).toBe("browser check: last run today, 2 screenshots");
    write("2026-12-14T01:00:00.000Z");
    expect(labels(await checkBrowser(deps())).at(-1)).toBe("browser check: last run 1 day ago, 2 screenshots");
    write("2026-12-01T12:00:00.000Z");
    expect(labels(await checkBrowser(deps())).at(-1)).toBe("browser check: last run 14 days ago, 2 screenshots");
  });
});

describe("checkBrowser with the fake binary and the real install lookup", () => {
  let fake: FakeAb;
  let root: string;
  const savedDir = process.env.FAKE_AB_DIR;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "cm-doctor-browser-"));
    fake = writeFakeAb(join(root, "fake"));
    process.env.FAKE_AB_DIR = fake.dir;
  });
  afterEach(() => {
    fake.stopAll();
    if (savedDir === undefined) delete process.env.FAKE_AB_DIR; else process.env.FAKE_AB_DIR = savedDir;
    rmSync(root, { recursive: true, force: true });
  });
  const install = (version: string) => {
    const target = agentBrowserPath(AGENT_BROWSER_PIN.version);
    mkdirSync(join(target, ".."), { recursive: true });
    fake.install(target, version);
  };

  test("installed at the pin, Chrome present: the probe really runs against the fake and passes", async () => {
    install(AGENT_BROWSER_PIN.version);
    const cs = await checkBrowser({ chrome: async () => chrome, now: () => NOW });
    expect(labels(cs)[0]).toBe(`agent-browser ${AGENT_BROWSER_PIN.version} installed`);
    expect(labels(cs)).toContain("browser logins persist across restarts");
    expect(fake.calls().some((c) => c.argv.includes("open"))).toBe(true);
  });

  test("a binary at the pinned path that reports another version is flagged and the probe is skipped", async () => {
    install("0.0.1");
    const cs = await checkBrowser({ chrome: async () => chrome, now: () => NOW });
    expect(cs[0]!.ok).toBe("warn");
    expect(cs[0]!.label).toContain(`does not report the pinned ${AGENT_BROWSER_PIN.version}`);
    expect(fake.calls().some((c) => c.argv.includes("open"))).toBe(false);
  });
});
