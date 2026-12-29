// What `browser qc` must never call fine, found by using it as an agent does (T-2252).
// The last three use the REAL Chrome, set up as in browser.qc.page.test.ts; skipped when Chrome is missing.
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
import { AGENT_BROWSER_PIN } from "../src/browser/browser.pin.ts";
import { setHolderCheck } from "../src/browser/browser.profiles.ts";
import { reportLines } from "../src/browser/browser.qc.report.ts";
import type { QcRun } from "../src/browser/browser.qc.types.ts";
import { readSessions } from "../src/browser/browser.registry.ts";
import { closeById, openSession } from "../src/browser/browser.session.ts";
import { runBrowser } from "../src/commands/browser.command.ts";
import { failOnLeak, leakedUnder, recordedPids } from "./browser/leak.guard";

const runOf = (over: Partial<QcRun> = {}): QcRun => ({
  page: { href: "http://a.test/", title: "T", type: "text/html", empty: false, restless: false, loading: 0 }, same: false, marks: [], faults: [],
  counted: { ellipsis: 0, unsure: 0 }, unchecked: [], views: [{ theme: "light", size: "phone" }], ...over,
});

describe("browser qc: what is not judged is not called fine", () => {
  test("text whose contrast cannot be told is not called easy to read", () => {
    const said = reportLines(runOf({ counted: { ellipsis: 0, unsure: 1 } }), [], 1, null);
    expect(said).not.toContain("text is easy to read");
  });

  test("the heading keeps a hash route, so two screens of one app can be told apart", () => {
    const run = runOf();
    const said = reportLines({ ...run, page: { ...run.page, href: "http://a.test/#/settings" } }, [], 1, null);
    expect(said.split("\n")[0]).toContain("http://a.test/#/settings");
  });
});

const chrome = await findChrome();
const CALLER = { agent: false, id: null, by: "cli" } as const;
const SLOW_MS = 150_000;
const DAEMON_EXIT_MS = 10_000;
const html = (body: string) => new Response(`<!doctype html><html lang="en"><head><title>Shop</title><link rel="icon" href="data:,"></head><body>${body}</body></html>`, { headers: { "content-type": "text/html" } });
const PAGES: Record<string, string> = {
  "/ok": "<p>Words</p>",
  // the script never arrives, so the rest of the page is never there
  "/loading": `<p role="status">Loading...</p><script src="/never"></script><p>The content</p>`,
  "/cookie": `<p><button>Buy</button></p><p><button>Sell</button></p><div style="position:fixed;inset:0;background:rgba(0,0,0,.6)"></div><div role="dialog" aria-modal="true" aria-label="Cookies" style="position:fixed;left:20px;right:20px;top:30%;background:#fff;padding:20px"><button>Accept all</button></div>`,
};

const savedHome = process.env.CLAUDE_MANAGER_HOME;
let home = "";
let site: ReturnType<typeof Bun.serve>;
let url = "";
let deps: BrowserDeps;
let id = "";

async function qc(path: string) {
  const [said, errs]: string[][] = [[], []];
  const code = await runBrowser(["qc", `${url}${path}`, "--no-picture", "--sizes", "phone", "--theme", "light", "--session", id], { deps, caller: CALLER, out: (t) => void said!.push(t), err: (t) => void errs!.push(t) });
  return { code, out: said!.join("\n"), err: errs!.join("\n") };
}

describe.skipIf(!chrome)("browser qc on pages that are not ready to be judged (real Chrome)", () => {
  beforeAll(async () => {
    home = mkdtempSync(join(tmpdir(), "bqt-"));
    process.env.CLAUDE_MANAGER_HOME = join(home, "app");
    const real = process.env[TEST_REAL_HOME_ENV];
    const from = real ? join(real, ".claude-manager", "browser", "bin", `agent-browser-${AGENT_BROWSER_PIN.version}`) : "";
    if (from && existsSync(from)) {
      mkdirSync(binDir(), { recursive: true });
      copyFileSync(from, agentBrowserPath(AGENT_BROWSER_PIN.version));
    }
    await ensureAgentBrowser();
    site = Bun.serve({
      port: 0, hostname: "127.0.0.1", idleTimeout: 0,
      fetch(req) {
        const { pathname } = new URL(req.url);
        if (pathname === "/never" || pathname === "/hang") return new Promise<Response>(() => {});
        return html(PAGES[pathname] ?? "none");
      },
    });
    url = `http://127.0.0.1:${site.port}`;
    deps = { ...realDeps(), narrate: undefined };
    id = (await openSession({ url: `${url}/ok`, profile: "qc-try", task: "qc try test" }, CALLER, deps)).id;
  }, SLOW_MS);

  afterAll(async () => {
    const pids = [...recordedPids(runtimeDir()), ...readSessions().flatMap((s) => (s.daemonPid ? [s.daemonPid] : []))];
    try {
      for (const s of readSessions()) await closeById(s.id, CALLER, deps).catch((e: unknown) => console.error(`qc cleanup: close ${s.id} failed: ${(e as Error).message}`));
      await site?.stop(true);
      const deadline = Date.now() + DAEMON_EXIT_MS;
      while (leakedUnder(home, pids).length && Date.now() < deadline) await Bun.sleep(50);
      failOnLeak(home, pids);
    } finally {
      setHolderCheck(null);
      if (savedHome === undefined) delete process.env.CLAUDE_MANAGER_HOME; else process.env.CLAUDE_MANAGER_HOME = savedHome;
      rmSync(home, { recursive: true, force: true });
    }
  }, SLOW_MS);

  test("a page that is still loading is said to be so", async () => {
    const r = await qc("/loading");
    expect(r.out + r.err).toMatch(/still loading|not (fully )?loaded/i);
    expect(r.out).not.toContain("Fine:");
  }, SLOW_MS);

  test("a page behind a modal dialog is said to be so", async () => {
    const r = await qc("/cookie");
    expect(r.out + r.err).toMatch(/dialog|behind|covers the page/i);
  }, SLOW_MS);

  test("an address that never answers is the one named in the error, in time, and the tab works again", async () => {
    await qc("/ok");
    const start = performance.now();
    const r = await qc("/hang?key=1");
    expect(performance.now() - start).toBeLessThan(40_000);
    expect(r.code).not.toBe(0);
    expect(r.err).toContain("/hang");
    expect(r.err).toMatch(/^qc: http:\/\/127\.0\.0\.1:\d+\/hang did not answer within \d+ s$/m);
    expect(r.out).toBe("");
    const next = performance.now();
    expect((await qc("/ok")).out).toContain("/ok · Shop");
    expect(performance.now() - next).toBeLessThan(15_000);
  }, SLOW_MS);
});
