// Smoke test with the REAL Chrome and the real pinned agent-browser: open, log in through the form, close, reopen the
// same profile, still logged in. Skipped when Chrome is missing. Needs network once to install agent-browser unless a
// binary already sits in the real home's browser/bin (`HOME=<home with a browser install> bun test ...`).
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { TEST_REAL_HOME_ENV } from "../src/app.paths.ts";
import { findChrome } from "../src/browser/browser.chrome.ts";
import { realDeps } from "../src/browser/browser.deps.ts";
import { agentBrowserPath, binDir } from "../src/browser/browser.paths.ts";
import { setHolderCheck } from "../src/browser/browser.profiles.ts";
import { AGENT_BROWSER_PIN } from "../src/browser/browser.pin.ts";
import { ensureAgentBrowser } from "../src/browser/browser.install.ts";
import { closeById, execVerb, openSession } from "../src/browser/browser.session.ts";
import { start, type PageServer } from "./browser/page.server";

const chrome = await findChrome();
const CALLER = { agent: false, id: null, by: "cli" } as const;
const PASSWORD = "wonderland"; // test-only, the local page's fake account
const SMOKE_TIMEOUT_MS = 120_000;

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

beforeAll(async () => {
  if (!chrome) return;
  site = await start();
  await prepareBinary();
}, SMOKE_TIMEOUT_MS);

afterAll(async () => {
  if (!chrome) return;
  const deps = realDeps();
  for (const id of opened) await closeById(id, CALLER, deps).catch(() => false);
  await site.stop();
  setHolderCheck(null); // realDeps() registered the registry-backed check; later files in this process expect the default
});

describe.skipIf(!chrome)("browser smoke (real Chrome)", () => {
  test("log in, close, reopen the same profile: still logged in", async () => {
    const deps = realDeps();
    const first = await openSession({ url: `${site.url}/login`, profile: "smoke", task: "smoke test" }, CALLER, deps);
    opened.push(first.id);
    const fill = async (selector: string, text: string) => expect((await execVerb(first.id, ["fill", selector, text], CALLER, deps)).code).toBe(0);
    await fill("input[name=user]", "alice");
    await fill("input[name=pass]", PASSWORD);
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
