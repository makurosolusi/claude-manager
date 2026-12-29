// The phone of `browser qc`: when the address is opened again as a phone, what that changes, and what is left of it afterwards.
// REAL Chrome, set up as in browser.qc.page.test.ts; skipped when Chrome is missing.
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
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
import { PHONE } from "../src/browser/browser.qc.device.ts";
import { mergeFaults, reportLines, type Finding } from "../src/browser/browser.qc.report.ts";
import type { QcRun } from "../src/browser/browser.qc.types.ts";
import { readSessions } from "../src/browser/browser.registry.ts";
import { closeById, openSession } from "../src/browser/browser.session.ts";
import { runBrowser } from "../src/commands/browser.command.ts";
import { failOnLeak, leakedUnder, recordedPids } from "./browser/leak.guard";
import { startQcPages } from "./browser/qc.pages";

describe("browser qc: how an element is named", () => {
  const view = { theme: "light", size: "phone" } as const;
  const line = (...faults: { text: string; below?: boolean }[]) => {
    const run: QcRun = {
      page: { href: "http://a.test/", title: "T", type: "text/html", empty: false, restless: false, loading: 0 }, same: false, marks: [], counted: { ellipsis: 0, unsure: 0 }, unchecked: [],
      views: [view], faults: faults.map((f, i) => ({ kind: "small", id: String(i), name: "button.close", detail: "18x18", ...view, ...f })),
    };
    return reportLines(run, mergeFaults(run.faults), 1, null).split("\n")[1];
  };

  test("its text first, the code after it; the code alone when it has none", () => {
    expect(line({ text: "Get started" })).toEndWith('is needed: "Get started" (button.close)');
    expect(line({ text: "" })).toEndWith("is needed: (button.close)");
  });

  test("further down only when every element of the line is", () => {
    const many = (last: boolean) => Array.from({ length: 5 }, (_, i) => ({ text: `B${i}`, below: i < 4 || last }));
    expect(line(...many(true))).toEndWith('"B0" (button.close) (and 4 more like it), further down the page');
    expect(line(...many(false))).toEndWith("(and 4 more like it)");
  });
});

const chrome = await findChrome();
const CALLER = { agent: false, id: null, by: "cli" } as const;
const SLOW_MS = 120_000;
const DAEMON_EXIT_MS = 10_000;

const savedHome = process.env.CLAUDE_MANAGER_HOME;
let home = "";
let site: ReturnType<typeof startQcPages>;
let deps: BrowserDeps;
let id = "";
/** The first word of every batch step, with what it opens or sets. */
let steps: string[] = [];

interface Answer { url: string; views: { theme: string; size: string; screen: string; picture: string | null }[]; findings: Finding[]; notChecked: string[]; sheet: { path: string; tokens: number } | null }

async function qc(args: string[], run: BrowserDeps["run"] = deps.run) {
  const [said, errs]: string[][] = [[], []];
  const watched: BrowserDeps["run"] = (argv, stdin, o) => {
    if (argv.includes("batch")) steps.push(...(JSON.parse(stdin!) as string[][]).map((s) => s.slice(0, 2).join(" ")));
    return run(argv, stdin, o);
  };
  const code = await runBrowser(["qc", ...args, "--session", id], { deps: { ...deps, run: watched }, caller: CALLER, out: (t) => void said!.push(t), err: (t) => void errs!.push(t) });
  return { code, out: said!.join("\n"), err: errs!.join("\n") };
}
async function check(path: string, ...args: string[]): Promise<Answer> {
  const r = await qc([`${site.url}${path}`, "--json", ...args]);
  expect(r.err).toBe("");
  expect(r.code).toBe(0);
  return JSON.parse(r.out) as Answer;
}
const ask = async (...args: string[]) => JSON.parse((await deps.run(["--session", id, "--json", ...args])).out).data;
const who = async () => (await ask("eval", `JSON.stringify([navigator.userAgent,navigator.maxTouchPoints,innerWidth,innerHeight,devicePixelRatio,matchMedia("(prefers-color-scheme: dark)").matches])`)).result as string;
const tabs = async () => (await ask("tab")).tabs as { tabId: string; active: boolean }[];
const brief = (a: Answer) => a.findings.map((f) => [f.kind, f.text, f.sizes]);
const phoneTabs = () => steps.filter((s) => s === "tab new").length;

beforeAll(async () => {
  if (!chrome) return;
  home = mkdtempSync(join(tmpdir(), "bqp-"));
  process.env.CLAUDE_MANAGER_HOME = join(home, "app");
  const real = process.env[TEST_REAL_HOME_ENV];
  const from = real ? join(real, ".claude-manager", "browser", "bin", `agent-browser-${AGENT_BROWSER_PIN.version}`) : "";
  if (from && existsSync(from)) {
    mkdirSync(binDir(), { recursive: true });
    copyFileSync(from, agentBrowserPath(AGENT_BROWSER_PIN.version));
  }
  await ensureAgentBrowser();
  site = startQcPages();
  deps = { ...realDeps(), narrate: undefined };
  id = (await openSession({ url: `${site.url}/clean`, profile: "qc-phone", task: "qc phone test" }, CALLER, deps)).id;
}, SLOW_MS);

beforeEach(() => void (steps = []));

afterAll(async () => {
  if (!chrome) return;
  const pids = [...recordedPids(runtimeDir()), ...readSessions().flatMap((s) => (s.daemonPid ? [s.daemonPid] : []))];
  try {
    for (const s of readSessions()) await closeById(s.id, CALLER, deps).catch((e: unknown) => console.error(`qc cleanup: close ${s.id} failed: ${(e as Error).message}`));
    await site?.stop();
    const deadline = Date.now() + DAEMON_EXIT_MS;
    while (leakedUnder(home, pids).length && Date.now() < deadline) await Bun.sleep(50);
    failOnLeak(home, pids);
  } finally {
    setHolderCheck(null);
    if (savedHome === undefined) delete process.env.CLAUDE_MANAGER_HOME; else process.env.CLAUDE_MANAGER_HOME = savedHome;
    rmSync(home, { recursive: true, force: true });
  }
}, SLOW_MS);

describe.skipIf(!chrome)("browser qc: the phone (real Chrome)", () => {
  test("a site with a page of its own for phones: each fault from the page that device gets, and the session is as before", async () => {
    await ask("set", "viewport", "1000", "700", "2");
    await ask("set", "media", "dark");
    const [before, tab] = [await who(), await tabs()];
    site.agents.length = 0;
    const a = await check("/two");
    expect(brief(a)).toEqual([
      ["sideways", "Computer page", ["tablet"]],
      ["contrast", "Phone page", ["phone"]],
      ["small", "Up", ["phone"]],
      ["small", "Down", ["phone"]],
    ]);
    expect(site.agents.map((ua) => /Android.*Mobile/.test(ua))).toEqual([false, true]);
    expect(a.views.filter((v) => v.size === "phone").map((v) => v.screen)).toEqual(["412x923", "412x923"]);
    const picture = await new Bun.Image(await Bun.file(a.views[0]!.picture!).arrayBuffer()).metadata();
    expect([picture.width, picture.height].map((n) => Math.round(n / PHONE.scale))).toEqual([412, 923]);
    expect(a.sheet!.tokens).toBeLessThanOrEqual(1600);
    expect(a.sheet!.tokens).toBeGreaterThan(1200);
    expect(await who()).toBe(before);
    expect(await tabs()).toMatchObject([{ tabId: tab[0]!.tabId, active: true }]);
    await ask("tab", "new"); // and a tab somebody opens next is no phone either
    expect(JSON.parse(await who())[0]).toBe(JSON.parse(before)[0]);
    await ask("tab", "close");
  }, SLOW_MS);

  test("no second load for a page that is fine when narrow, nor when no phone is asked for", async () => {
    expect((await check("/clean")).findings).toEqual([]);
    expect((await check("/two", "--sizes", "desktop", "--no-picture")).findings).toEqual([]);
    expect(phoneTabs()).toBe(0);
  }, SLOW_MS);

  test("without a viewport setting: that one fault, none on top of it", async () => {
    const r = await qc([`${site.url}/noviewport`, "--no-picture"]);
    expect(phoneTabs()).toBe(1);
    expect(r.out.split("\n")[1]).toBe("1. a phone shows the page zoomed out, it has no viewport setting");
    expect(r.out).not.toContain("\n2. ");
    expect(r.out).not.toMatch(/scrolls sideways|enough to tap/);
  }, SLOW_MS);

  test("an open page keeps its fault and the answer says what it leaves open; far down it says so", async () => {
    await ask("open", `${site.url}/faraway`);
    const r = await qc(["--no-picture"]);
    expect(phoneTabs()).toBe(0);
    expect(r.out).toContain('1. phone, light and dark: the page scrolls sideways, 440 px on a 390 px screen: "Tool 0 Tool 1 Tool 2 Tool 3" (div.toolbar), further down the page');
    expect(r.out).toContain("Not judged: whether the site sends phones another page (give the address to see it as a phone)");
    expect((await qc([`${site.url}/sideways`, "--no-picture"])).out).not.toMatch(/another page|further down/);
  }, SLOW_MS);

  test("a phone that can't be had: the rest stands, the phone is named, and nothing is called fine for it", async () => {
    const broken: [string, BrowserDeps["run"]][] = [
      ["no tab for you", async (argv, stdin, o) => {
        const at = argv.includes("batch") ? (JSON.parse(stdin!) as string[][]).findIndex((s) => s.join(" ") === "tab new") : -1;
        if (at < 0) return deps.run(argv, stdin, o);
        const r = await deps.run(argv, JSON.stringify((JSON.parse(stdin!) as string[][]).slice(0, at)), o);
        return { ...r, out: JSON.stringify([...JSON.parse(r.out), { success: false, error: "no tab for you" }]) };
      }],
      ["could not be made a phone", async (argv, stdin, o) => (argv.includes("cdp-url") ? { code: 0, out: "ws://127.0.0.1:1/devtools/browser/x\n", err: "" } : deps.run(argv, stdin, o))],
    ];
    for (const [why, run] of broken) {
      const r = await qc([`${site.url}/two`], run);
      expect(r.code).toBe(0);
      expect(r.out).toMatch(new RegExp(`Not judged: the phone \\(.*${why}`));
      expect(r.out).toContain("1. tablet, light and dark: the page scrolls sideways, 1100 px on a 820 px screen");
      expect(r.out).toContain("first screen of all 4 views");
      expect(r.out).not.toContain("Fine:");
      expect(await tabs()).toHaveLength(1);
    }
    expect((await qc([`${site.url}/two`, "--sizes", "phone"], broken[0]![1])).out).toMatch(/^http.*\/two · Settings · \d+\.\d s\nNot judged: the phone \(/);
  }, SLOW_MS);

  test("a page that opens a dialog of the browser is judged on the phone too, and no tab stays", async () => {
    const a = await check("/alert", "--no-picture");
    expect(brief(a)).toEqual([["sideways", "Tool 0 Tool 1 Tool 2 Tool 3", ["phone"]]]);
    expect(a.findings[0]!.detail).toMatch(/^44[01] px on a 412 px screen$/); // Chrome rounds up at a phone's scale of 2.625
    expect(await tabs()).toHaveLength(1);
  }, SLOW_MS);
});
