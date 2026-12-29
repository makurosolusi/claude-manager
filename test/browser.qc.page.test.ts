// `browser qc` on local pages with the REAL Chrome and the real pinned agent-browser. Skipped when Chrome is missing; the
// binary is found as in browser.smoke.test.ts.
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
import type { Finding } from "../src/browser/browser.qc.report.ts";
import { readSessions } from "../src/browser/browser.registry.ts";
import { closeById, openSession } from "../src/browser/browser.session.ts";
import { runBrowser } from "../src/commands/browser.command.ts";
import { failOnLeak, leakedUnder, recordedPids } from "./browser/leak.guard";
import { startQcPages } from "./browser/qc.pages";

const chrome = await findChrome();
const CALLER = { agent: false, id: null, by: "cli" } as const;
const SLOW_MS = 120_000;
/** Longest a closed daemon may take to leave the process list. */
const DAEMON_EXIT_MS = 10_000;

const savedHome = process.env.CLAUDE_MANAGER_HOME;
let home = "";
let site: ReturnType<typeof startQcPages>;
let deps: BrowserDeps;
let id = "";

interface Answer { url: string; sameInBothThemes: boolean; themeMarks: string[]; views: { theme: string; size: string; picture: string | null }[]; findings: Finding[]; counted: { ellipsis: number }; notChecked: string[]; empty: boolean; restless: boolean; sheet: { path: string; tokens: number } | null }

async function qc(args: string[], over: Partial<BrowserDeps> = {}) {
  const [said, errs]: string[][] = [[], []];
  const code = await runBrowser(["qc", ...args, "--session", id], { deps: { ...deps, ...over }, caller: CALLER, out: (t) => void said!.push(t), err: (t) => void errs!.push(t) });
  return { code, out: said!.join("\n"), err: errs!.join("\n") };
}
async function check(path: string, ...args: string[]): Promise<Answer> {
  const r = await qc([`${site.url}${path}`, "--no-picture", "--json", ...args]);
  expect(r.err).toBe("");
  expect(r.code).toBe(0);
  return JSON.parse(r.out) as Answer;
}
const inPage = async (js: string) => JSON.parse((await deps.run(["--session", id, "--json", "eval", `JSON.stringify(${js})`])).out).data.result as string;
/** Everything the check may touch, as the page sees it. */
const state = () => inPage(`[innerWidth,innerHeight,devicePixelRatio,matchMedia("(prefers-color-scheme: dark)").matches,document.documentElement.cloneNode().outerHTML,document.body.cloneNode().outerHTML,scrollY,box.scrollTop,document.activeElement.id,document.querySelectorAll("*").length,added,Object.getOwnPropertySymbols(window).length]`);
const kinds = (a: Answer) => a.findings.map((f) => f.kind);

beforeAll(async () => {
  if (!chrome) return;
  home = mkdtempSync(join(tmpdir(), "bqc-"));
  process.env.CLAUDE_MANAGER_HOME = join(home, "app");
  const real = process.env[TEST_REAL_HOME_ENV];
  const from = real ? join(real, ".claude-manager", "browser", "bin", `agent-browser-${AGENT_BROWSER_PIN.version}`) : "";
  if (from && existsSync(from)) {
    mkdirSync(binDir(), { recursive: true });
    copyFileSync(from, agentBrowserPath(AGENT_BROWSER_PIN.version));
  }
  await ensureAgentBrowser();
  site = startQcPages();
  deps = { ...realDeps(), narrate: undefined }; // no step is spoken to a real host from a test
  id = (await openSession({ url: `${site.url}/clean`, profile: "qc", task: "qc test" }, CALLER, deps)).id;
}, SLOW_MS);

afterAll(async () => {
  if (!chrome) return;
  const pids = [...recordedPids(runtimeDir()), ...readSessions().flatMap((s) => (s.daemonPid ? [s.daemonPid] : []))];
  try {
    for (const s of readSessions()) await closeById(s.id, CALLER, deps).catch((e: unknown) => console.error(`qc cleanup: close ${s.id} failed: ${(e as Error).message}`));
    await site?.stop();
    const deadline = Date.now() + DAEMON_EXIT_MS; // `close` returns while its daemon is still exiting
    while (leakedUnder(home, pids).length && Date.now() < deadline) await Bun.sleep(50);
    failOnLeak(home, pids);
  } finally {
    setHolderCheck(null);
    if (savedHome === undefined) delete process.env.CLAUDE_MANAGER_HOME; else process.env.CLAUDE_MANAGER_HOME = savedHome;
    rmSync(home, { recursive: true, force: true });
  }
}, SLOW_MS);

describe.skipIf(!chrome)("browser qc (real Chrome)", () => {
  test("a page with every fault once: one finding each, with the right element, sizes and themes", async () => {
    const a = await check("/faults");
    const both = ["light", "dark"];
    const all = ["phone", "tablet", "desktop"];
    expect(a.findings.map((f) => [f.kind, f.name, f.themes, f.sizes])).toEqual([
      ["sideways", "div.toolbar", both, ["phone"]],
      ["covered", "button.under", both, all],
      ["cut", "p.cut", both, all],
      ["contrast", "span.hint", ["dark"], []],
      ["small", "button.icon", both, ["phone"]],
      ["small", "button.icon", both, ["phone"]],
      ["name", "button.noname", [], []],
      ["picture", "img", both, all],
      ["console", "", [], []],
    ]);
    expect(a.findings[0]!.detail).toMatch(/^44[01] px on a 412 px screen$/); // Chrome rounds up at a phone's scale of 2.625
    expect(a.findings[1]!.detail).toBe("by div.veil");
    expect(a.findings[3]!.detail).toMatch(/^2\.\d+ where 4\.5 is needed$/);
    expect(a.findings.slice(4, 6).map((f) => [f.text, f.detail])).toEqual([["Up", "18x18"], ["Down", "18x18"]]);
    expect(a.findings[8]!.text).toBe("Boom from the page");
  }, SLOW_MS);

  test("a clean page: no finding for a scrolling table, an ellipsis, a lone icon or a link in a sentence", async () => {
    const a = await check("/clean");
    expect(a.findings).toEqual([]);
    expect(a.counted.ellipsis).toBe(1);
    expect(a.views).toHaveLength(6);
    expect(a.notChecked).toEqual([]);
  }, SLOW_MS);

  test("a pale text and a nameless button that only a phone shows are told with the phone, also a text over another panel there", async () => {
    const a = await check("/only-phone", "--theme", "light");
    expect(a.notChecked).toEqual([]);
    expect(a.findings.map((f) => [f.kind, f.name, f.sizes]).sort()).toEqual([["contrast", "p.free", ["phone"]], ["contrast", "p.hint", ["phone"]], ["name", "button.menu", ["phone"]]]);
  }, SLOW_MS);

  test("a button under a fixed bar is covered only when no scroll frees it", async () => {
    expect(kinds(await check("/free", "--theme", "light"))).toEqual([]);
    const stuck = await check("/stuck", "--theme", "light");
    expect(stuck.findings.map((f) => [f.kind, f.text, f.detail])).toEqual([["covered", "Row 39", "by div.bar"]]);
  }, SLOW_MS);

  test.each([["/attr", "data-theme"], ["/mantine", "data-mantine-color-scheme"], ["/class", "class dark"]])("%s has a theme mark of its own: both themes are checked and the page is put back, twice", async (path, mark) => {
    const first = await check(path);
    expect(first.themeMarks).toEqual([mark]);
    expect(first.findings.map((f) => [f.kind, f.name, f.themes])).toEqual([["contrast", "p.grey", ["dark"]]]);
    await inPage(`(box.scrollTo(0,300),scrollTo(0,500),field.focus({preventScroll:true}),1)`);
    const before = await state();
    const runs = [await qc(["--no-picture", "--json"]), await qc(["--no-picture", "--json"])].map((r) => ({ ...JSON.parse(r.out), seconds: 0 }));
    expect(await state()).toBe(before);
    expect(runs[1]).toEqual(runs[0]);
    expect(runs[0].findings).toEqual(first.findings);
  }, SLOW_MS);

  test("a run that breaks half way puts size, theme, mark, scroll and focus back", async () => {
    await check("/class", "--sizes", "phone");
    await inPage(`(box.scrollTo(0,300),scrollTo(0,500),field.focus({preventScroll:true}),1)`);
    const before = await state();
    let batches = 0;
    const run: BrowserDeps["run"] = async (argv, stdin, o) => (argv.includes("batch") && ++batches === 3 ? { code: 1, out: "", err: "agent-browser was stopped" } : deps.run(argv, stdin, o));
    const r = await qc(["--no-picture"], { run });
    expect(r.code).toBe(1);
    expect(r.err).toContain("agent-browser was stopped");
    expect(batches).toBeGreaterThan(3);
    expect(await state()).toBe(before);
  }, SLOW_MS);

  test("a page without a dark theme is checked once and says so", async () => {
    const a = await check("/light");
    expect(a.sameInBothThemes).toBe(true);
    expect(a.views.map((v) => v.theme)).toEqual(["light", "light", "light"]);
  }, SLOW_MS);

  test("a very long, an empty, a never quiet page and a PDF each end with a clear answer", async () => {
    const start = performance.now();
    const long = await check("/long", "--theme", "light");
    expect(performance.now() - start).toBeLessThan(20_000); // far below the 90 s axe alone takes on it
    expect(long.findings.filter((f) => f.kind !== "small")).toEqual([]);
    expect((await check("/empty")).empty).toBe(true);
    expect((await check("/busy", "--sizes", "phone")).restless).toBe(true);
    const pdf = await qc([`${site.url}/file.pdf`, "--no-picture"]);
    expect(pdf.code).toBe(1);
    expect(pdf.err).toMatch(/^qc: .+/);
    const gone = startQcPages();
    await gone.stop();
    const refused = await qc([`${gone.url}/`, "--no-picture"]);
    expect(refused.code).toBe(1);
    expect(refused.err).toContain("REFUSED");
  }, SLOW_MS);

  test("a page that blocks its own thread is not taken for a still one", async () => {
    const one = ["--sizes", "phone", "--theme", "light"];
    expect((await check("/blocks", ...one)).restless).toBe(true);
    const late = await check("/latelist", ...one);
    expect(late.restless).toBe(false);
    expect(late.findings.map((f) => [f.kind, f.text])).toEqual([["contrast", "Late list"]]);
  }, SLOW_MS);

  /** What is said on one screen with its picture, line by line, without the picture's own two lines. */
  const told = async (path: string, ...args: string[]) => {
    const r = await qc([`${site.url}${path}`, "--sizes", "phone", "--theme", "light", ...args]);
    expect(r.err).toBe("");
    return r.out.split("\n").slice(1).filter((l) => !/^(Picture of|One view)/.test(l));
  };
  const EASY = "text is easy to read";

  test("text over a picture is judged from the view's picture: a fault, fine, or named as not judged", async () => {
    for (const path of ["/photo-light", "/photo-under"]) {
      const lines = await told(path);
      expect(lines[0]).toMatch(/^1\. hard to read, contrast 1\.[12]\d* where 3 is needed, over a picture: "Cheap holidays together" \(h1\)$/);
      expect(lines.join("\n")).not.toContain(EASY);
    }
    const dark = await told("/photo-dark");
    expect(dark).toHaveLength(1);
    expect(dark[0]).toContain(EASY);
    for (const path of ["/photo-half", "/photo-shadow", "/photo-below"]) {
      const lines = await told(path);
      expect(lines[0]).toStartWith("Fine: ");
      expect(lines[0]).not.toContain(EASY);
      expect(lines[1]).toBe(`Not judged: contrast of 1 text over pictures, first "Cheap holidays together" (h1${path === "/photo-below" ? ".low" : ""}).`);
    }
    expect((await told("/photo-light", "--no-picture"))[1]).toStartWith("Not judged: contrast of 1 text over pictures");
  }, SLOW_MS);

  test("a dialog or layer over the page: what is behind it is not judged, what is in it is", async () => {
    for (const [path, what] of [["/cookie", 'A dialog ("Cookies")'], ["/layer", 'A layer ("div.wall")']] as const) {
      const lines = await told(path);
      expect(lines[0]).toStartWith(`${what} lies over the page; what is behind it was not judged.`);
      expect(lines[1]).toContain('"Pale words in front" (p)');
      expect(lines.join("\n")).not.toContain("behind\"");
      expect(lines[2]).toStartWith("Fine: ");
      expect(lines[2]).not.toContain("nothing covered");
    }
    const modal = await told("/modal");
    expect(modal[0]).toBe('A dialog ("Sign in first") lies over the page; what is behind it was not judged. Answer it and run qc again.');
    expect(modal[1]).not.toMatch(/covered|easy to read/);
    for (const path of ["/cookiebar", "/shell"]) {
      const lines = await told(path);
      expect(lines).toHaveLength(1);
      expect(lines[0]).toContain(`nothing covered, no cut text, ${EASY}`);
    }
  }, SLOW_MS);

  test("a page that sends itself on is checked where it ends; one that never stands still gets one sentence", async () => {
    const a = await check("/away", "--sizes", "phone");
    expect(a.url).toBe(`${site.url}/clean`);
    expect(a.findings).toEqual([]);
    const r = await qc([`${site.url}/restless`, "--no-picture"]);
    expect(r.code).toBe(1);
    expect(r.err.split("\n")[0]).toBe("qc: the page sent itself to another address twice while it was checked; open the address it ends at and check that one");
  }, SLOW_MS);

  test("a page that answers late is waited for, and it is the one checked", async () => {
    await check("/clean", "--sizes", "phone");
    expect((await check("/slow", "--sizes", "phone")).url).toBe(`${site.url}/slow`);
  }, SLOW_MS);

  test("pictures: one view with --sizes and --theme, a sheet of all six within the token limit", async () => {
    const one = await qc([`${site.url}/clean`, "--sizes", "phone", "--theme", "dark", "--json"]);
    const { views } = JSON.parse(one.out) as Answer;
    expect(views.map((v) => [v.theme, v.size])).toEqual([["dark", "phone"]]);
    expect(await new Bun.Image(await Bun.file(views[0]!.picture!).arrayBuffer()).metadata()).toMatchObject({ width: 390, height: 844 });
    const all = JSON.parse((await qc([`${site.url}/clean`, "--json"])).out) as Answer;
    const size = await new Bun.Image(await Bun.file(all.sheet!.path).arrayBuffer()).metadata();
    expect(all.sheet!.tokens).toBe(Math.ceil(size.width / 28) * Math.ceil(size.height / 28));
    expect(all.sheet!.tokens).toBeLessThanOrEqual(1600);
    expect(all.sheet!.tokens).toBeGreaterThan(1200); // not needlessly small
    for (const v of all.views) expect(existsSync(v.picture!)).toBe(true);
  }, SLOW_MS);
});
