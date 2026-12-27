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
import { readSession, readSessions, updateSession } from "../src/browser/browser.registry.ts";
import { closeById, openSession } from "../src/browser/browser.session.ts";
import { linkPermissions } from "../src/server/browser.permissions.cdp.ts";
import { createPermissionWatch, type PermissionWatch } from "../src/server/browser.permissions.ts";
import { cdpUrlOf } from "../src/server/browser.tabs.ts";
import { failOnLeak, recordedPids } from "./browser/leak.guard";

const chrome = await findChrome();
const CALLER = { agent: false, id: null, by: "cli" } as const;
const TIMEOUT_MS = 120_000;
const RELOADS = 8;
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
let takeBackMs = 0;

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
  const link: typeof linkPermissions = async (...args) => {
    const real = await linkPermissions(...args);
    // A busy dashboard takes a permission back late.
    return { ...real, set: async (origin, name, setting) => (setting === "prompt" && (await Bun.sleep(takeBackMs)), real.set(origin, name, setting)) };
  };
  watch = createPermissionWatch({ run: () => deps.run, cdpUrlOf, link, computer: "studio", platform: process.platform, notify: async (id) => told.push(id), changed: () => {} });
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
  test("the live address counts: a page that moves by itself, embeds the dashboard, or just left it", async () => {
    const s = await openSession({ url: url(), profile: "moves" }, { agent: true, id: "abcdef123456", by: "manager:abcdef123456" }, deps);
    const other = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("<!doctype html>dashboard", { headers: { "content-type": "text/html" } }) });
    const dashboard = new Set([`127.0.0.1:${other.port}`]);
    const becomes = async (want: object | null) => {
      for (let i = 0; i < 50 && JSON.stringify(await watch.agentShowing(dashboard)) !== JSON.stringify(want); i++) await Bun.sleep(100);
      expect(await watch.agentShowing(dashboard)).toEqual(want as never);
    };
    try {
      await becomes(null);
      await evaluate(s.id, `void document.body.appendChild(Object.assign(document.createElement("iframe"), { src: "http://127.0.0.1:${other.port}/" }))`);
      await becomes({ id: s.id, sure: true });
      await deps.run(["--session", s.id, "eval", `setTimeout(() => { location.href = "http://127.0.0.1:${other.port}/"; }, 50)`]);
      await Bun.sleep(500);
      expect(readSession(s.id)?.url).toBe(`127.0.0.1:${site.port}`); // the session file is late
      expect(await watch.agentShowing(dashboard)).toEqual({ id: s.id, sure: true });
      await evaluate(s.id, `void setTimeout(() => { location.href = "${url()}"; }, 50)`);
      await Bun.sleep(500);
      expect(await watch.agentShowing(dashboard)).toEqual({ id: s.id, sure: true }); // it only just left
    } finally {
      await closeById(s.id, CALLER, deps);
      await other.stop(true);
    }
  }, TIMEOUT_MS);

  test("an agent's page that asks to send notifications is told no at once, and nobody is told", async () => {
    const s = await openSession({ url: url(), profile: "quiet" }, { agent: true, id: "abcdef123456", by: "manager:abcdef123456" }, deps);
    // Within 5 s, so it is the watcher that let the call go: the page's own give-up takes 10.
    await evaluate(s.id, "note()");
    let state = "waiting";
    for (const end = Date.now() + 5000; state === "waiting" && Date.now() < end; await Bun.sleep(100)) state = await evaluate(s.id, "document.body.dataset.note");
    expect(["default", "denied"]).toContain(state);
    expect(readSession(s.id)).toMatchObject({ attention: null });
    expect(readSession(s.id)?.ask ?? null).toBeNull();
    expect(told).not.toContain(s.id);
    await closeById(s.id, CALLER, deps);
  }, TIMEOUT_MS);

  test("an allowed site gets the location Chrome has (a set one here)", async () => {
    const s = await openSession({ url: url(), profile: "geo" }, CALLER, deps);
    updateSession(s.id, (r) => void (r.control = "owner")); // an agent's browser is refused the location by itself
    await deps.run(["--session", s.id, "set", "geo", "1.25", "103.5"]);
    await evaluate(s.id, "void navigator.geolocation.getCurrentPosition((p) => { document.body.dataset.geo = 'at ' + p.coords.latitude; }, (e) => { document.body.dataset.geo = 'error ' + e.code; }, { timeout: 5000 })");
    const ask = await asked(s.id);
    expect(ask.wants).toEqual(["geolocation"]);
    await watch.answer(s.id, ask.id, "once");
    await shows(s.id, "geo", "at 1.25");
    await closeById(s.id, CALLER, deps);
  }, TIMEOUT_MS);

  test("Allow once does not reach the next document, however early it asks", async () => {
    const s = await openSession({ url: url("/?load"), profile: "once" }, CALLER, deps);
    for (let i = 0; i < RELOADS; i++) {
      takeBackMs = i % 2 ? 300 : 0;
      const ask = await asked(s.id);
      await watch.answer(s.id, ask.id, "once");
      await shows(s.id, "cam", "ok fake_device_0");
      await evaluate(s.id, "location.reload()");
      await Bun.sleep(400);
      expect(await evaluate(s.id, "document.body.dataset.cam")).toBe("waiting");
    }
    takeBackMs = 0;
    await closeById(s.id, CALLER, deps);
  }, TIMEOUT_MS);

  test("a page that asks while it loads waits for the owner; once ends with the page; block and allow are remembered", async () => {
    const s = await openSession({ url: url("/?load"), profile: "perm", task: "permissions" }, { agent: true, id: "abcdef123456", by: "manager:abcdef123456" }, deps);
    const first = await asked(s.id);
    expect(first).toMatchObject({ origin: url().slice(0, -1), wants: ["camera"], computer: "studio" });
    expect(readSession(s.id)?.attention).toContain("wants to use the camera");
    expect(told.filter((id) => id === s.id)).toEqual([s.id]);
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

    // Another permission is another question. Notifications are asked only of the owner, so they take the browser over.
    updateSession(s.id, (r) => void (r.control = "owner"));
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
