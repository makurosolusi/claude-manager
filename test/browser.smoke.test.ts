// Smoke test with the REAL Chrome and the real pinned agent-browser: open, log in through the form, close, reopen the
// same profile, still logged in. Skipped when Chrome is missing. Needs network once to install agent-browser unless a
// binary already sits in the real home's browser/bin (`HOME=<home with a browser install> bun test ...`).
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runtimeDir } from "../src/browser/browser.launch.ts";
import { readSessions } from "../src/browser/browser.registry.ts";
import { failOnLeak, leakedUnder, recordedPids } from "./browser/leak.guard";
import { TEST_REAL_HOME_ENV } from "../src/app.paths.ts";
import { findChrome } from "../src/browser/browser.chrome.ts";
import { realDeps } from "../src/browser/browser.deps.ts";
import { agentBrowserPath, binDir } from "../src/browser/browser.paths.ts";
import { setHolderCheck } from "../src/browser/browser.profiles.ts";
import { AGENT_BROWSER_PIN } from "../src/browser/browser.pin.ts";
import { ensureAgentBrowser } from "../src/browser/browser.install.ts";
import { closeById, execVerb, openSession } from "../src/browser/browser.session.ts";
import { HELD_EXIT } from "../src/browser/browser.gate.ts";
import { gateRoute } from "../src/server/browser.gate.ts";
import { start, type PageServer } from "./browser/page.server";

const chrome = await findChrome();
const CALLER = { agent: false, id: null, by: "cli" } as const;
const PASSWORD = "wonderland"; // test-only, the local page's fake account
const SMOKE_TIMEOUT_MS = 120_000;
/** Longest a closed daemon may take to leave the process list. */
const DAEMON_EXIT_MS = 10_000;

let site: PageServer;
const opened: string[] = [];

/** Reuses an installed binary from the real home when there is one, so the test needs no network then. */
async function prepareBinary(): Promise<void> {
  const real = process.env[TEST_REAL_HOME_ENV];
  const from = real ? join(real, ".claude-manager", "browser", "bin", `agent-browser-${AGENT_BROWSER_PIN.version}`) : "";
  if (from && existsSync(from)) {
    mkdirSync(binDir(), { recursive: true });
    copyFileSync(from, agentBrowserPath(AGENT_BROWSER_PIN.version));
  }
  await ensureAgentBrowser();
}

// Its own app home: this file starts real daemons, and a home shared with other files in the process could be deleted
// (or re-pointed) under them, leaving a daemon nobody can find or close.
const savedHome = process.env.CLAUDE_MANAGER_HOME;
let home = "";

beforeAll(async () => {
  if (!chrome) return;
  home = mkdtempSync(join(tmpdir(), "bsmoke-"));
  process.env.CLAUDE_MANAGER_HOME = join(home, "app");
  site = await start();
  await prepareBinary();
}, SMOKE_TIMEOUT_MS);

afterAll(async () => {
  if (!chrome) return;
  const deps = realDeps();
  // Every session of this home, by exact id (also one whose openSession threw before its id was recorded).
  const ids = [...new Set([...opened, ...readSessions().map((s) => s.id)])];
  const pids = [...recordedPids(runtimeDir()), ...readSessions().flatMap((s) => (s.daemonPid ? [s.daemonPid] : []))];
  try {
    for (const id of ids) await closeById(id, CALLER, deps).catch((e: unknown) => console.error(`smoke cleanup: close ${id} failed: ${(e as Error).message}`));
    await site.stop();
    // `agent-browser close` returns while its daemon is still exiting, so a busy machine can still list it for a moment.
    // Bounded: a daemon that stays is a leak, and failOnLeak stops it and fails.
    const deadline = Date.now() + DAEMON_EXIT_MS;
    while (leakedUnder(home, pids).length && Date.now() < deadline) await Bun.sleep(50);
    failOnLeak(home, pids);
  } finally {
    setHolderCheck(null); // realDeps() registered the registry-backed check; later files in this process expect the default
    if (savedHome === undefined) delete process.env.CLAUDE_MANAGER_HOME; else process.env.CLAUDE_MANAGER_HOME = savedHome;
    rmSync(home, { recursive: true, force: true });
  }
}, SMOKE_TIMEOUT_MS);

describe.skipIf(!chrome)("browser smoke (real Chrome)", () => {
  test("log in, close, reopen the same profile: still logged in", async () => {
    const deps = { ...realDeps(), narrate: undefined }; // no step is spoken to a real host from a test
    const first = await openSession({ url: `${site.url}/login`, profile: "smoke", task: "smoke test" }, CALLER, deps);
    opened.push(first.id);
    expect((await execVerb(first.id, ["fill", "input[name=user]", "alice"], CALLER, deps)).code).toBe(0);
    // The password goes the stored-secret way (browser.secret.ts), which is not held.
    expect((await execVerb(first.id, ["fill", "input[name=pass]"], CALLER, deps, PASSWORD)).code).toBe(0);
    // "Sign in" is held for the owner's yes (browser.gate.ts); the owner says yes, then the same click runs.
    const held = await execVerb(first.id, ["click", "button[type=submit]"], CALLER, deps);
    expect(held.code).toBe(HELD_EXIT);
    expect(held.err).toContain('"Sign in"');
    expect((await gateRoute(first.id, { allow: true }, "127.0.0.1:4567", CALLER, Date.now())).status).toBe(200);
    expect((await execVerb(first.id, ["click", "button[type=submit]"], CALLER, deps)).code).toBe(0);
    const url = await execVerb(first.id, ["get", "url"], CALLER, deps);
    expect(url.out).toContain("/account");
    expect([...site.sessions.values()]).toEqual(["alice"]);

    expect(await closeById(first.id, CALLER, deps)).toBe(true);

    const second = await openSession({ url: `${site.url}/account`, profile: "smoke", task: "smoke test again" }, CALLER, deps);
    opened.push(second.id);
    expect(second.clone).toBeNull();
    const text = await execVerb(second.id, ["get", "text", "body"], CALLER, deps);
    expect(text.out).toContain("Signed in as alice");
  }, SMOKE_TIMEOUT_MS);
});
