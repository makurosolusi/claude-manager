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

/** Hard to read on white, so a check that saw it names it. */
const FAINT = "color:#bbb";
const FRAME = `<iframe src="/never" width="300" height="100" title="Advert"></iframe>`;
/**
 * Tells the server that a view has looked: the page starts a little way down, and a view scrolls it to the top. A picture
 * answered then was still loading for that view and is through before the end of the check, however fast the machine is.
 */
const TELLS_LOOKED = `<script>scrollTo(0,10);const seen=setInterval(()=>{if(!scrollY){clearInterval(seen);fetch("/looked")}},10)</script>`;
Object.assign(PAGES, {
  "/advert": `<p style="${FAINT}">Faint words</p>${FRAME}`,
  "/picture": `<p>Words</p><img src="/late.svg" width="200" height="100" alt="The shop">`,
  "/nopicture": `<p>Words</p><img src="/late.none" width="200" height="100" alt="The shop">${FRAME}`,
  "/shell": `<div id="app"></div><script>setTimeout(()=>{app.innerHTML='<p style="${FAINT}">Drawn late</p>'},1500)</script>`,
  "/style": `<link rel="stylesheet" href="/late.css"><p class="faint">Styled late</p>${FRAME}`,
  "/ticker": `<p id="t">0</p><script>setInterval(()=>{t.textContent=String(Date.now())},50)</script>${FRAME}`,
  "/below": `<p>Words</p><div style="height:4000px"></div><p id="t">0</p><script>setInterval(()=>{t.textContent=String(Date.now())},50)</script>${FRAME}`,
  "/further": `<p>Words</p><div style="height:4000px"></div><img src="/later.none" width="200" height="100" alt="The gone one"><img src="/never" width="200" height="100" alt="The slow one"><img src="/never?lazy" loading="lazy" width="200" height="100" alt="The lazy one" style="margin-top:9000px">${TELLS_LOOKED}`,
  "/arrives": `<p>Words</p><div style="height:4000px"></div><img src="/later.svg" width="200" height="100" alt="The shop">${TELLS_LOOKED}`,
});
/** How long each takes to answer, in ms; null: once a view has looked. */
const LATE: Record<string, [number | null, string, string, number]> = {
  "/late.svg": [2000, `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100"><rect width="200" height="100"/></svg>`, "image/svg+xml", 200],
  "/late.none": [2000, "none", "text/plain", 404],
  "/later.svg": [null, `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100"><rect width="200" height="100"/></svg>`, "image/svg+xml", 200],
  "/later.none": [null, "none", "text/plain", 404],
  "/late.css": [1500, `.faint{${FAINT}}`, "text/css", 200],
};

const savedHome = process.env.CLAUDE_MANAGER_HOME;
let home = "";
let site: ReturnType<typeof Bun.serve>;
let url = "";
let deps: BrowserDeps;
let id = "";

/** Longest a small page may take that is judged without waiting for what never comes; `open` alone waited 5 s for that. */
const AT_ONCE_MS = 4500;
const STILL_LOADING = "still loading";

/** Two checks of one page: what they said, which must be the same, and how long the faster one took. */
async function twice(path: string): Promise<{ out: string; ms: number }> {
  const runs: { out: string; ms: number }[] = [];
  for (let i = 0; i < 2; i++) {
    const start = performance.now();
    const r = await qc(path);
    expect(r.err).toBe("");
    runs.push({ out: r.out.replace(/\d+(\.\d+)? s\b/g, "N s"), ms: performance.now() - start });
  }
  expect(runs[1]!.out).toBe(runs[0]!.out);
  return { out: runs[0]!.out, ms: Math.min(...runs.map((r) => r.ms)) };
}

async function qc(path: string, own = ["--session", id]) {
  const [said, errs]: string[][] = [[], []];
  const code = await runBrowser(["qc", path.startsWith("/") ? `${url}${path}` : path, "--no-picture", "--sizes", "phone", "--theme", "light", ...own], { deps, caller: CALLER, out: (t) => void said!.push(t), err: (t) => void errs!.push(t) });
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
    let looked = Promise.withResolvers<void>();
    site = Bun.serve({
      port: 0, hostname: "127.0.0.1", idleTimeout: 0,
      async fetch(req) {
        const { pathname } = new URL(req.url);
        const late = LATE[pathname];
        if (late) {
          const [ms, body, type, status] = late;
          await (ms === null ? looked.promise : Bun.sleep(ms));
          return new Response(body, { status, headers: { "content-type": type, "cache-control": "no-store" } });
        }
        if (pathname === "/looked") {
          looked.resolve();
          looked = Promise.withResolvers<void>();
          return new Response();
        }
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

  test("an advert that never comes holds nothing up", async () => {
    const r = await twice("/advert");
    expect(r.out).toContain(`"Faint words"`);
    expect(r.out).not.toContain(STILL_LOADING);
    expect(r.ms).toBeLessThan(AT_ONCE_MS);
  }, SLOW_MS);

  test("what the first screen shows is waited for: a picture, a style sheet, a page that draws itself", async () => {
    const picture = await twice("/picture");
    expect(picture.ms).toBeGreaterThan(2000);
    expect(picture.out).toContain("no broken pictures");
    expect(picture.out).not.toContain(STILL_LOADING);
    expect((await twice("/nopicture")).out).toContain(`the picture does not load: "The shop"`);
    for (const [path, words] of [["/style", "Styled late"], ["/shell", "Drawn late"]] as const) {
      const r = await twice(path);
      expect(r.out).toContain(`"${words}"`);
      expect(r.out).not.toContain(STILL_LOADING);
    }
  }, SLOW_MS);

  test("a picture further down is judged by how it stands at the end; one still loading then is not called fine", async () => {
    const r = await twice("/further");
    expect(r.out).toContain(`the picture does not load: "The gone one"`);
    expect(r.out).toContain("Not judged: 1 picture still loading; 1 request to its own server without an answer yet");
    expect(r.out).not.toMatch(/no broken pictures|no failed requests|The slow one|The lazy one/);
    expect(r.out).not.toContain(STILL_LOADING + " after");
    for (const path of ["/arrives", "/ok"]) {
      const { out } = await twice(path);
      expect(out).toContain("no broken pictures, no failed requests to its own server");
      expect(out).not.toContain("Not judged");
    }
    expect(JSON.parse((await qc("/further", ["--session", id, "--json"])).out).counted).toMatchObject({ pictures: 1, requests: 1 });
  }, SLOW_MS);

  test("a first screen that never stands still is judged after a while and told; further down it does not count", async () => {
    const RESTLESS = "never stopped changing";
    const r = await twice("/ticker");
    expect(r.out).toContain(RESTLESS);
    expect(r.out).not.toContain(STILL_LOADING);
    expect((await twice("/below")).out).not.toContain(RESTLESS);
  }, SLOW_MS);

  test("in a browser of its own: no wait for the advert, and a refused or silent address fails as ever", async () => {
    expect((await qc("/advert", [])).out).toContain(`"Faint words"`);
    await expect(qc("http://127.0.0.1:9/", [])).rejects.toThrow("Navigation failed: net::ERR_UNSAFE_PORT");
    const start = performance.now();
    await expect(qc("/hang", [])).rejects.toThrow(/hang: ✗ Wait timed out after 20000ms/);
    expect(performance.now() - start).toBeLessThan(40_000);
    expect(readSessions().map((s) => s.id)).toEqual([id]);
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
