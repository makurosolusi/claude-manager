// Site permissions with the REAL Chrome (headless, its fake camera, a local page, a temp home) and the real watcher: a page
// asks, waits, and goes on with the owner's answer. Like browser.smoke.test.ts it is skipped without Chrome and only ever
// closes its own session. The microphone is not opened here: Chrome asks macOS for sound devices even with fake ones.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TEST_REAL_HOME_ENV } from "../src/app.paths.ts";
import { findChrome } from "../src/browser/browser.chrome.ts";
import { realDeps, type BrowserDeps } from "../src/browser/browser.deps.ts";
import { ensureAgentBrowser } from "../src/browser/browser.install.ts";
import { runtimeDir } from "../src/browser/browser.launch.ts";
import { agentBrowserPath, binDir } from "../src/browser/browser.paths.ts";
import { sitePermissions } from "../src/browser/browser.permissions.ts";
import { AGENT_BROWSER_PIN } from "../src/browser/browser.pin.ts";
import { setHolderCheck } from "../src/browser/browser.profiles.ts";
import { readSession, readSessions } from "../src/browser/browser.registry.ts";
import { closeById, openSession } from "../src/browser/browser.session.ts";
import { linkPermissions } from "../src/server/browser.permissions.cdp.ts";
import { createPermissionWatch, type PermissionWatch } from "../src/server/browser.permissions.ts";
import { cdpUrlOf } from "../src/server/browser.tabs.ts";
import { failOnLeak, recordedPids } from "./browser/leak.guard";

const chrome = await findChrome();
const CALLER = { agent: false, id: null, by: "cli" } as const;
const TIMEOUT_MS = 120_000;
/** Page side: each try writes how it ended into the body, and a camera is stopped at once. */
const PAGE = `<!doctype html><title>asks</title><body><script>
  const out = (k, v) => { document.body.dataset[k] = v; };
  window.cam = () => { out("cam", "waiting"); navigator.mediaDevices.getUserMedia({ video: true }).then((s) => { const l = s.getTracks()[0].label; s.getTracks().forEach((t) => t.stop()); out("cam", "ok " + l); }, (e) => out("cam", e.name)); };
  window.note = () => { out("note", "waiting"); Notification.requestPermission().then((s) => out("note", s)); };
  if (location.search === "?load") cam();
</script></body>`;

const savedHome = process.env.CLAUDE_MANAGER_HOME;
let home = "";
let deps: BrowserDeps;
let watch: PermissionWatch;
let site: ReturnType<typeof Bun.serve>;
let timer: ReturnType<typeof setInterval>;
const told: string[] = [];

/** The same runner, with Chrome's fake camera added to the launch line. */
const withFakeCamera = (d: BrowserDeps): BrowserDeps => ({
  ...d,
  narrate: undefined,
  run: (argv, stdin) => d.run(argv.map((a, i) => (argv[i - 1] === "--args" ? `${a}\n--use-fake-device-for-media-stream` : a)), stdin),
});

beforeAll(async () => {
  if (!chrome) return;
  home = mkdtempSync(join(tmpdir(), "bperm-"));
  process.env.CLAUDE_MANAGER_HOME = join(home, "app");
  const real = process.env[TEST_REAL_HOME_ENV];
  const from = real ? join(real, ".claude-manager", "browser", "bin", `agent-browser-${AGENT_BROWSER_PIN.version}`) : "";
  if (from && existsSync(from)) {
    mkdirSync(binDir(), { recursive: true });
    copyFileSync(from, agentBrowserPath(AGENT_BROWSER_PIN.version));
  }
  await ensureAgentBrowser();
  site = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response(PAGE, { headers: { "content-type": "text/html" } }) });
  deps = withFakeCamera(realDeps());
  watch = createPermissionWatch({ run: () => deps.run, cdpUrlOf, link: linkPermissions, computer: "studio", platform: process.platform, notify: async (id) => told.push(id), changed: () => {} });
  timer = setInterval(() => watch.sync(readSessions()), 100);
}, TIMEOUT_MS);

afterAll(async () => {
  if (!chrome) return;
  clearInterval(timer);
  watch.stop();
  const ids = readSessions().map((s) => s.id);
  const pids = [...recordedPids(runtimeDir()), ...readSessions().flatMap((s) => (s.daemonPid ? [s.daemonPid] : []))];
  try {
    for (const id of ids) await closeById(id, CALLER, deps);
    await site.stop(true);
    failOnLeak(home, pids);
  } finally {
    setHolderCheck(null);
    if (savedHome === undefined) delete process.env.CLAUDE_MANAGER_HOME;
    else process.env.CLAUDE_MANAGER_HOME = savedHome;
    rmSync(home, { recursive: true, force: true });
  }
}, TIMEOUT_MS);

const url = (path = "/") => `http://127.0.0.1:${site.port}${path}`;
const evaluate = async (id: string, js: string) => (await deps.run(["--session", id, "eval", js])).out.trim().replaceAll('"', "");
const shows = async (id: string, key: string, want: string) => {
  let last = "";
  for (let i = 0; i < 60; i++) {
    last = await evaluate(id, `document.body.dataset.${key} || "none"`);
    if (last.startsWith(want)) return;
    await Bun.sleep(100);
  }
  expect(last).toStartWith(want);
};
const asked = async (id: string) => {
  for (let i = 0; i < 100 && !readSession(id)?.ask; i++) await Bun.sleep(50);
  const ask = readSession(id)?.ask;
  if (!ask) throw new Error("the page's question never showed");
  return ask;
};

describe.skipIf(!chrome)("site permissions (real Chrome, fake camera)", () => {
  test("a page that asks while it loads waits for the owner; once ends with the page; block and allow are remembered", async () => {
    const s = await openSession({ url: url("/?load"), profile: "perm", task: "permissions" }, { agent: true, id: "abcdef123456", by: "manager:abcdef123456" }, deps);
    const first = await asked(s.id);
    expect(first).toMatchObject({ origin: url().slice(0, -1), wants: ["camera"], computer: "studio" });
    expect(readSession(s.id)?.attention).toContain("wants to use the camera");
    expect(told).toEqual([s.id]);
    await shows(s.id, "cam", "waiting");

    // Once: the camera opens, nothing is remembered, and after a reload the site asks again.
    await watch.answer(s.id, first.id, "once");
    await shows(s.id, "cam", "ok fake_device_0");
    expect(readSession(s.id)).toMatchObject({ ask: null, attention: null });
    expect(sitePermissions("perm")).toEqual([]);
    await deps.run(["--session", s.id, "open", url()]);
    await evaluate(s.id, "cam()");
    const second = await asked(s.id);
    expect(second.id).not.toBe(first.id);

    // Block: refused, remembered, and the site does not ask again.
    await watch.answer(s.id, second.id, "block");
    await shows(s.id, "cam", "NotAllowedError");
    await evaluate(s.id, "cam()");
    await shows(s.id, "cam", "NotAllowedError");
    expect(readSession(s.id)?.ask ?? null).toBeNull();

    // The owner turns it into Allow in the list: the open page may use it at once.
    await watch.change("perm", first.origin, "camera", "allow");
    await evaluate(s.id, "cam()");
    await shows(s.id, "cam", "ok fake_device_0");

    // Another permission is another question.
    await evaluate(s.id, "note()");
    const third = await asked(s.id);
    expect(third.wants).toEqual(["notifications"]);
    await watch.answer(s.id, third.id, "allow");
    await shows(s.id, "note", "granted");
    await closeById(s.id, CALLER, deps);

    // A new session of the profile: allowed from the start, no question even for a page that asks while it loads.
    const next = await openSession({ url: url("/?load"), profile: "perm" }, CALLER, deps);
    await shows(next.id, "cam", "ok fake_device_0");
    expect(readSession(next.id)?.ask ?? null).toBeNull();
    await closeById(next.id, CALLER, deps);
  }, TIMEOUT_MS);
});
