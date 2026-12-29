// `browser qc` with a stand-in for agent-browser's batch: arguments, control, masking, what is run and what is said.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { setControl } from "../src/browser/browser.control.ts";
import type { BrowserDeps } from "../src/browser/browser.deps.ts";
import { rememberSecrets } from "../src/browser/browser.mask.ts";
import { openAsked } from "../src/browser/browser.qc.arrive.ts";
import { nameOf, readAxe, readConsole, readRequests, type Fault } from "../src/browser/browser.qc.faults.ts";
import { around, judgeOnPicture, type PictureText } from "../src/browser/browser.qc.pixels.ts";
import { addressOf, ALL_KINDS, mergeFaults, reportLines } from "../src/browser/browser.qc.report.ts";
import { sheetLayout } from "../src/browser/browser.qc.sheet.ts";
import type { QcRun } from "../src/browser/browser.qc.types.ts";
import { readSessions, updateSession } from "../src/browser/browser.registry.ts";
import { attentionDeps } from "../src/commands/browser.command.attention.ts";
import { commands } from "../src/commands/commands.registry.ts";
import { BROWSER_RULES } from "../src/guide/guide.browser.ts";
import { useCommandRig } from "./browser/command.rig";
import { answerStep, ok } from "./browser/qc.answers";

const ID = "b-abcdef12-1";
const t = useCommandRig();
let ran: string[][] = [];
/** What each view of the stand-in page finds. */
let hits: object[] = [];
const href = "http://app.test/settings?key=1";
let title = "Settings";

const answer = (step: string[]) => answerStep(step, { hits, href, title });

beforeEach(async () => {
  ran = [];
  hits = [];
  title = "Settings";
  await t.run(["open", t.page()]);
  t.said.length = 0;
  const real = t.rig.deps.run;
  t.rig.deps.run = async (argv, stdin, o) => {
    if (!argv.includes("batch")) return real(argv, stdin, o);
    const steps = JSON.parse(stdin!) as string[][];
    ran.push(...steps);
    return { code: 0, out: JSON.stringify(steps.map(answer)), err: "" };
  };
});

describe("browser qc: arguments", () => {
  test.each([
    [["--sizes", "phone,watch"], 'no size "watch"; --sizes takes phone, tablet, desktop'],
    [["--sizes", ""], "--sizes takes phone, tablet, desktop"],
    [["--theme", "blue"], 'no theme "blue"; --theme takes light, dark, both'],
    [["http://a.test", "http://b.test"], 'unexpected "http://b.test"'],
  ])("%j is a usage error and runs nothing", async (args, text) => {
    const e = await t.run(["qc", ...args]).then(() => null, (e: Error) => e);
    expect(e!.message).toContain(text);
    // with the one usage line of qc, as the help of `browser` has it, not that whole help
    const usages = e!.message.split("\n").filter((l) => l.includes("browser qc "));
    expect(usages).toHaveLength(1);
    expect(commands.find((c) => c.name === "browser")!.usage).toContain(usages[0]!.slice(usages[0]!.indexOf("browser qc ")));
    expect(e!.message.length).toBeLessThan(400);
    expect(ran).toEqual([]);
  });

  test("one view without pictures runs just that view, writes nothing and puts size and theme back", async () => {
    expect(await t.run(["qc", "--sizes", "phone", "--theme", "dark", "--no-picture"])).toBe(0);
    expect(ran.filter((s) => s[1] === "viewport").map((s) => s.slice(2))).toEqual([["390", "844"], ["1000", "700", "2"]]);
    expect(ran.filter((s) => s[1] === "media").at(-1)).toEqual(["set", "media", "dark"]);
    expect(ran.some((s) => s[0] === "screenshot" || s[0] === "open")).toBe(false);
    expect(t.said[0]).toMatch(/^http:\/\/app\.test\/settings · Settings · phone, dark · \d+\.\d s\n1?/);
    expect(t.said[0]).toContain("Fine: nothing scrolls sideways");
    expect(t.said[0]).not.toContain("Picture");
    expect(t.said[0]).not.toContain("key=1");
  });

  test("an address opens in the named browser; without one it is checked in one of its own, also when the caller has none", async () => {
    expect(await t.run(["qc", `${t.page()}?a=1`, "--no-picture", "--session", ID])).toBe(0);
    expect(ran.filter((s) => s[0] === "open")).toEqual([["open", `${t.page()}?a=1`]]);
    await t.run(["close", ID]);
    ran = [];
    expect(await t.run(["qc", t.page(), "--no-picture"])).toBe(0);
    expect(ran.some((s) => s[0] === "open")).toBe(false); // openSession has opened it
    expect(readSessions()).toHaveLength(0);
  });

  test("axe runs once for each theme, not for each size", async () => {
    await t.run(["qc", "--no-picture"]);
    expect(ran.filter((s) => s[0] === "a11y")).toHaveLength(2);
    expect(ran.filter((s) => s[1] === "viewport")).toHaveLength(7);
  });
});

describe("browser qc: control, masking, failure", () => {
  test("exits 75 and touches nothing while the owner has control", async () => {
    await setControl(ID, "owner", "cli");
    expect(await t.run(["qc"])).toBe(75);
    expect(ran).toEqual([]);
  });

  test("a remembered secret in page text is masked before it is cut", async () => {
    const secret = "hunter2-secret-that-is-longer-than-thirty";
    updateSession(ID, (s) => rememberSecrets(s, [secret]));
    hits = [{ kind: "cut", id: 1, name: "p.note", text: secret, detail: "to the side" }];
    expect(await t.run(["qc", "--no-picture"])).toBe(0);
    expect(t.said.join("\n")).toContain('all sizes, light and dark: text is cut off to the side: "***" (p.note)');
    expect(t.said.join("\n")).not.toContain("hunter2");
  });

  test("a batch without an answer exits 1 after the page was put back", async () => {
    const real = t.rig.deps.run;
    let n = 0;
    t.rig.deps.run = async (argv, stdin, o) => (argv.includes("batch") && ++n === 2 ? { code: 1, out: "", err: "daemon died\nmore" } : real(argv, stdin, o));
    expect(await t.run(["qc"])).toBe(1);
    expect(t.errs.join("\n")).toContain("qc: daemon died");
    expect(ran.filter((s) => s[1] === "viewport").at(-1)!.slice(2)).toEqual(["1000", "700", "2"]);
    expect(ran.some((s) => s[0] === "eval" && s[1]!.includes(".end()"))).toBe(true);
  });

  test("--json holds every finding and no picture that was not made", async () => {
    hits = Array.from({ length: 5 }, (_, i) => ({ kind: "small", id: i, name: "button", text: `B${i}`, detail: "18x18" }));
    expect(await t.run(["qc", "--json", "--sizes", "phone", "--no-picture"])).toBe(0);
    const said = JSON.parse(t.said[0]!);
    expect(said.findings).toHaveLength(5);
    expect(said.findings[0]).toMatchObject({ kind: "small", themes: ["light", "dark"], sizes: ["phone"] });
    expect(said.views.every((v: { picture: string | null }) => v.picture === null)).toBe(true);
    expect(said.sheet).toBeNull();
    expect(existsSync(`${process.env.CLAUDE_MANAGER_HOME}/browser/shots/-sheet.jpg`)).toBe(false);
  });
});

describe("browser qc: an address never takes an open browser by itself", () => {
  const realNotify = attentionDeps.notify;
  /** Every argv that reached agent-browser. */
  let calls: string[][] = [];
  beforeEach(() => {
    calls = [];
    attentionDeps.notify = async () => ({ notified: true });
    const real = t.rig.deps.run;
    t.rig.deps.run = async (argv, stdin, o) => (calls.push(argv), real(argv, stdin, o));
    onPage(ID, "app.test/settings", 1000);
  });
  afterEach(() => void (attentionDeps.notify = realNotify));

  const onPage = (id: string, url: string, createdAt: number) => updateSession(id, (s) => void Object.assign(s, { url, createdAt }));
  const ids = () => readSessions().map((s) => s.id);
  const touched = (id: string) => calls.filter((argv) => argv.includes(id));
  const qc = (url: string, ...more: string[]) => t.run(["qc", url, "--no-picture", ...more]);
  const NOTE = "Checked in a browser of its own, closed again. To go on there: claude-manager browser open ";

  // A new browser is really opened, so the test's own server is asked for.
  const served = () => new URL(t.page()).host;

  test.each([["host", "app.test/settings"], ["port", "127.0.0.1:1/settings"]])("with one open on another %s it is checked in a browser of its own, closed again", async (_, shownBefore) => {
    onPage(ID, shownBefore, 1000);
    expect(await qc(`${t.page()}?token=abc`)).toBe(0);
    expect(ran.length).toBeGreaterThan(0);
    expect(calls.some((argv) => argv.includes("close"))).toBe(true);
    expect(touched(ID)).toEqual([]);
    expect(ids()).toEqual([ID]);
    expect(readSessions()[0]!.url).toBe(shownBefore);
    expect(t.said.at(-1)).toBe(`${NOTE}${t.page()}`);
  });

  test("with --json the note goes to stderr", async () => {
    expect(await qc(t.page(), "--json")).toBe(0);
    expect(() => JSON.parse(t.said.join("\n"))).not.toThrow();
    expect(t.errs).toContain(`${NOTE}${t.page()}`);
  });

  test("one that is on the site already is only named, also when it waits for the owner; with --session it is used", async () => {
    onPage(ID, served(), 1000);
    updateSession(ID, (s) => void Object.assign(s, { attention: "log in" }));
    expect(await qc(t.page())).toBe(0);
    expect(touched(ID)).toEqual([]);
    expect(ids()).toEqual([ID]);
    const HINT = `To check in ${ID}, which is on this site: add --session ${ID}`;
    expect(t.said.at(-1)).toBe(HINT);
    expect(await qc(t.page(), "--json")).toBe(0);
    expect(t.errs.at(-1)).toBe(HINT);
    expect(await qc(t.page(), "--session", ID)).toBe(0);
    expect(touched(ID).length).toBeGreaterThan(0);
  });

  test("a check that fails or throws still closes its browser, without the note", async () => {
    const real = t.rig.deps.run;
    t.rig.deps.run = async (argv, stdin, o) => (argv.includes("batch") ? { code: 1, out: "", err: "daemon died" } : real(argv, stdin, o));
    expect(await qc(t.page())).toBe(1);
    expect(t.errs.join("\n")).toContain("qc: daemon died");
    expect(ids()).toEqual([ID]);
    t.rig.deps.run = async (argv, stdin, o) => {
      if (argv.includes("batch")) throw new Error("batch broke");
      return real(argv, stdin, o);
    };
    await expect(qc(t.page())).rejects.toThrow("batch broke");
    expect(ids()).toEqual([ID]);
    expect([...t.said, ...t.errs].join("\n")).not.toContain(NOTE);
  });

  test("a page that needs the owner keeps the new browser open", async () => {
    title = "Just a moment...";
    expect(await qc(t.page())).toBe(0);
    expect(ids()).toHaveLength(2);
    expect(readSessions().find((s) => s.id !== ID)!.attention).toContain("Cloudflare");
    expect(t.said.join("\n")).not.toContain(NOTE);
  });

  test("a browser the owner holds is left alone", async () => {
    onPage(ID, served(), 1000);
    await setControl(ID, "owner", "cli");
    calls = [];
    expect(await qc(t.page())).toBe(0);
    expect(touched(ID)).toEqual([]);
    expect(ids()).toEqual([ID]);
  });

  test("an owner-started browser the caller is attached to is not used", async () => {
    updateSession(ID, (s) => void Object.assign(s, { owner: { ...s.owner, callerId: null }, attached: { callerId: "abcdef123456" } }));
    onPage(ID, served(), 1000);
    expect(await qc(t.page())).toBe(0);
    expect(touched(ID)).toEqual([]);
    expect(ids()).toEqual([ID]);
    expect(t.said.join("\n")).not.toContain("add --session");
  });

  test("when no more may be opened the error also names --session", async () => {
    t.rig.deps.totalMem = () => 1;
    await t.run(["open", t.page()]);
    for (const id of ids()) updateSession(id, (s) => void (s.lastBeat = Date.now() - 3 * 60_000)); // idle: still not closed for a check
    const e = await qc(t.page()).then(() => null, (e: Error) => e);
    expect(e!.message).toStartWith("At most 2 browsers at once");
    expect(e!.message).toContain("`claude-manager browser close <id>`. Or check in one that is open: --session <id>.");
    expect(ids()).toHaveLength(2);
  });
});

const fault = (over: Partial<Fault>): Fault => ({ kind: "small", id: "1", name: "button", text: "", detail: "18x18", theme: "light", size: "phone", ...over });
const runOf = (faults: Fault[], over: Partial<QcRun> = {}): QcRun => ({
  page: { href: "http://a.test/", title: "T", type: "text/html", empty: false, restless: false, loading: 0 }, same: false, marks: [], faults, counted: { ellipsis: 0, unsure: 0 }, unchecked: [],
  views: (["light", "dark"] as const).flatMap((theme) => (["phone", "tablet", "desktop"] as const).map((size) => ({ theme, size }))), ...over,
});
const say = (run: QcRun) => reportLines(run, mergeFaults(run.faults), 1, null).split("\n");
/** Only the lines of the faults. */
const told = (run: QcRun) => say(run).filter((l) => /^\d+\. /.test(l));

describe("browser qc: what is said", () => {
  test("the same fault in three sizes and two themes is one line, with the worst contrast", () => {
    const run = runOf([]);
    const lines = say({ ...run, faults: run.views.map((v) => fault({ kind: "cut", name: "p.x", detail: "at the bottom", ...v })) });
    expect(lines.filter((l) => /^\d+\./.test(l))).toEqual(["1. all sizes, light and dark: text is cut off at the bottom: (p.x)"]);
    const two = mergeFaults([fault({ kind: "contrast", detail: "4.1 where 4.5 is needed", size: null }), fault({ kind: "contrast", detail: "2.9 where 4.5 is needed", theme: "dark", size: null })]);
    expect(two.map((f) => f.detail)).toEqual(["2.9 where 4.5 is needed"]);
  });

  test("more than three alike become one line, more than twelve lines a number", () => {
    const unlike = (n: number) => Array.from({ length: n }, (_, i) => fault({ id: String(i), text: `B${i}`, name: `button.b${i}` }));
    expect(told(runOf(unlike(3)))).toHaveLength(3);
    expect(say(runOf(unlike(4)))[1]).toBe('1. phone, light only: too small to tap, 18x18 where 24x24 is needed: "B0" (button.b0) (and 3 more like it)');
    const kinds = ["sideways", "covered", "cut", "small", "picture"] as const;
    const many = kinds.flatMap((kind) => [1, 2, 3].map((n) => fault({ kind, id: String(n), name: `p.n${n}`, text: "word ".repeat(40) })));
    const lines = say(runOf(many));
    expect(lines.filter((l) => /^\d+\. /.test(l))).toHaveLength(11);
    expect(lines).toContain("And 4 more; --json has them all.");
    expect(lines.join("\n").length).toBeLessThan(1700); // about 400 tokens
    expect(lines[1]).toContain(`"${"word ".repeat(6).slice(0, 29)}…"`);
  });

  const pale = (over: Partial<Fault>) => fault({ kind: "contrast", name: "div.date", detail: "3.54 where 4.5 is needed", size: null, ...over });

  test("elements of one look are one line, seen wherever any of them is; another ratio is another look", () => {
    expect(told(runOf([pale({ text: "20 min" })]))).toEqual(['1. light only: hard to read, contrast 3.54 where 4.5 is needed: "20 min" (div.date)']);
    const two = [pale({ id: "1", text: "20 min", size: "phone", below: true }), pale({ id: "2", text: "26 min", size: "tablet", theme: "dark" })];
    expect(told(runOf(two))).toEqual(['1. phone and tablet, light and dark: hard to read, contrast 3.54 where 4.5 is needed: "26 min" (div.date) (and 1 more like it)']);
    // Together they are at every size: then none is told, as for one element that is.
    expect(told(runOf([...two, pale({ id: "3", size: "desktop" })]))[0]).toStartWith("1. light and dark: hard to read");
    expect(told(runOf([pale({ id: "1", size: "phone" }), pale({ id: "2" })]))[0]).toStartWith("1. light only: hard to read");
    expect(told(runOf([pale({ id: "1" }), pale({ id: "2", detail: "2.1 where 4.5 is needed" })])).map((l) => l.match(/contrast ([\d.]+)/)![1])).toEqual(["2.1", "3.54"]);
    const errors = ["Boom", "Bang"].map((text) => fault({ kind: "console", id: text, name: "", detail: "", text, theme: null, size: null }));
    expect(told(runOf(errors))).toEqual(['1. error in the console: "Boom"', '2. error in the console: "Bang"']);
  });

  test("the first screen comes before what is further down, then the lowest contrast", () => {
    const of = (name: string, ratio: number, below: boolean) => pale({ id: name, name, detail: `${ratio} where 4.5 is needed`, below });
    expect(told(runOf([of("p.a", 2, true), of("p.b", 4, false), of("p.c", 3, false)])).map((l) => l.match(/\((p\.\w)\)/)![1])).toEqual(["p.c", "p.b", "p.a"]);
  });

  test("a page with many faults: every kind keeps a line, pictures and links have their own, and the count adds up", () => {
    const views = (["phone", "tablet", "desktop"] as const).flatMap((size) => (["light", "dark"] as const).map((theme) => ({ size, theme })));
    const contrast = views.flatMap((v, i) => [1, 2, 3].map((n) => pale({ id: `${i}-${n}`, name: `p.x${i}${n}`, detail: `${n + 0.5} where 4.5 is needed`, ...v })));
    const nameless = ["a", "img"].flatMap((name) => Array.from({ length: 10 }, (_, i) => fault({ kind: "name", id: name + i, name, detail: "", theme: null, size: null })));
    const errors = Array.from({ length: 6 }, (_, i) => fault({ kind: "console", id: String(i), name: "", detail: "", text: `Error ${i}`, theme: null, size: null }));
    const kindsOf = (lines: string[]) => ["scrolls sideways", "hard to read", "no name", "error in the console"].map((w) => lines.filter((l) => l.includes(w)).length);
    const sum = (run: QcRun) => told(run).reduce((n, l) => n + 1 + Number(l.match(/\(and (\d+) more like it\)/)?.[1] ?? 0), Number(say(run).join("\n").match(/^And (\d+) more;/m)?.[1] ?? 0));
    const full = runOf([fault({ kind: "sideways" }), ...contrast, ...nameless, ...errors]);
    expect(kindsOf(told(full))).toEqual([1, 8, 1, 1]);
    expect(sum(full)).toBe(1 + 18 + 20 + 6);
    const roomy = runOf([fault({ kind: "sideways" }), ...contrast.slice(0, 3), ...nameless, ...errors]);
    expect(told(roomy).filter((l) => l.includes("no name"))).toEqual(["a", "img"].map((n, i) => `${i + 5}. has no name for a screen reader: (${n}) (and 9 more like it)`));
    expect(sum(roomy)).toBe(1 + 3 + 20 + 6);
    const each = runOf(ALL_KINDS.flatMap((kind) => [1, 2, 3].map((n) => fault({ kind, id: String(n), name: `p.n${n}`, detail: `${n} of 4`, text: `t${n}` }))));
    expect(told(each)).toHaveLength(11);
    expect(new Set(told(each).map((l) => l.replace(/[\d.]+/g, "").replace(/t|\(pn\)/g, "")))).toHaveProperty("size", ALL_KINDS.length);
    expect(sum(each)).toBe(3 * ALL_KINDS.length);
  });

  test("what was not checked is never called fine", () => {
    const text = say(runOf([], { unchecked: [{ kinds: ["contrast"], why: "contrast in light (time out)" }, { kinds: ["name"], why: "names (time out)" }], views: [{ theme: "light", size: "desktop" }] })).join("\n");
    expect(text).toContain("Not judged: contrast in light (time out); names (time out).");
    for (const word of ["easy to read", "has a name", "enough to tap"]) expect(text).not.toContain(word);
    expect(text).toContain("Fine: nothing scrolls sideways, nothing covered, no cut text, no broken pictures");
  });

  test("one text that nobody could judge takes its word away and is named", () => {
    const first = { name: "h1", text: "Cheap holidays together" };
    const said = (counted: QcRun["counted"]) => say(runOf([], { counted })).slice(1);
    expect(said({ ellipsis: 0, unsure: 2, onPictures: 2, first })).toEqual([expect.not.stringContaining("easy to read"), 'Not judged: contrast of 2 texts over pictures, first "Cheap holidays together" (h1).']);
    expect(said({ ellipsis: 0, unsure: 3, onPictures: 1, first })[1]).toStartWith("Not judged: contrast of 3 texts, first \"Cheap holidays together\" (h1)");
    expect(said({ ellipsis: 0, unsure: 0 })).toEqual([expect.stringContaining("easy to read")]);
  });

  test("a page that is empty or still loading has no fine word, but its faults are told", () => {
    const { page } = runOf([]);
    const slow = say(runOf([fault({})], { page: { ...page, loading: 12.2 } })).join("\n");
    expect(slow).toContain("The page was still loading after 12 s; it was checked as it stood.\n1. ");
    expect(slow).not.toContain("Fine");
    expect(say(runOf([], { page: { ...page, empty: true } })).join("\n")).not.toContain("Fine");
  });

  test("behind an open dialog nothing is called free or easy to read", () => {
    const lines = say(runOf([], { over: { kind: "dialog", label: "Cookies" } }));
    expect(lines[1]).toBe('A dialog ("Cookies") lies over the page; what is behind it was not judged. Answer it and run qc again.');
    expect(lines[2]).toMatch(/^Fine: nothing scrolls sideways, no cut text, controls are/);
    expect(lines[2]).not.toContain("easy to read");
  });

  test("the heading keeps the route of an app, never another hash or a query", () => {
    expect(["#/users/7?token=abc", "#!/home", "#access_token=abc", "?key=1#top", ""].map((end) => addressOf(`http://a.test/app${end}`)))
      .toEqual(["http://a.test/app#/users/7", "http://a.test/app#!/home", "http://a.test/app", "http://a.test/app", "http://a.test/app"]);
  });

  test("the picture is said to show the first screen, in the answer and in the guide", () => {
    const run = runOf([]);
    const sheet = { path: "/x/qc-sheet.jpg", tokens: 1500 };
    expect(reportLines(run, [], 1, sheet)).toContain("Picture of the first screen of all 6 views (1,500 tokens): /x/qc-sheet.jpg");
    expect(BROWSER_RULES.join("\n")).toContain("layout is judged on the whole page, the picture shows only the first screen. An address is checked in a browser of its own that it closes again; add `--session <id>` to check in one that is open");
  });
});

describe("browser qc: letters on a picture", () => {
  const WHITE = [255, 255, 255] as const;
  const [W, H] = [80, 24];
  /** Strokes of 2 px in the text's colour, 8 px apart, on the ground `at` gives. */
  const line = (at: (x: number, y: number) => readonly number[], letters = true) =>
    Uint8Array.from(Array.from({ length: W * H }, (_, i) => (letters && i % W % 8 < 2 && i / W >= 4 && i / W < 20 ? WHITE : at(i % W, Math.floor(i / W)))).flat());
  const see = (rgb: Uint8Array) => around(rgb, W, { ink: [...WHITE], need: 4.5 });

  test("pale around them is weak, dark is not, and both at once is neither", () => {
    expect(see(line(() => [200, 210, 210]))).toMatchObject({ weak: 1, ratio: expect.closeTo(1.54, 1) });
    expect(see(line(() => [235, 235, 235]))!.weak).toBe(1); // too near to tell the letters from it
    expect(see(line(() => [30, 40, 60]))!.weak).toBe(0);
    const half = see(line((x) => (x < W / 2 ? [30, 40, 60] : [200, 210, 210])))!.weak;
    expect(half).toBeGreaterThan(0.25);
    expect(half).toBeLessThan(0.75);
  });

  test("a part of the picture in the text's own colour, or no letters at all, cannot be told", () => {
    expect(see(line((x) => (x < W / 2 ? [30, 40, 60] : WHITE)))).toBeNull();
    expect(see(line(() => [30, 40, 60], false))).toBeNull();
  });

  test("a view's picture that is missing its size leaves every text unjudged; forty texts take a moment", async () => {
    const [w, h] = [1440, 900];
    const file = join(process.env.CLAUDE_MANAGER_HOME!, "view.png");
    await Bun.write(file, pngOf(w, h));
    const texts = Array.from({ length: 40 }, (_, i): PictureText => ({ id: String(i), name: "p", text: "", box: [10, 10 + i * 20, 1200, 18], ink: [...WHITE], need: 4.5, shadow: i === 0 }));
    const start = performance.now();
    const { weak, unsure } = await judgeOnPicture(file, w, texts);
    expect(performance.now() - start).toBeLessThan(600); // about 100 ms on a quiet machine
    expect([weak.length, unsure.length]).toEqual([39, 1]); // a shadow may save weak letters
    expect((await judgeOnPicture(file, w * 2, texts)).unsure).toHaveLength(40);
  });
});

/** An opaque picture of pale grey stripes. */
function pngOf(w: number, h: number): Uint8Array {
  const chunk = (type: string, data: Uint8Array) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const [size, sum] = [Buffer.alloc(4), Buffer.alloc(4)];
    size.writeUInt32BE(data.length);
    sum.writeUInt32BE(Bun.hash.crc32(body));
    return Buffer.concat([size, body, sum]);
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(w, 0);
  head.writeUInt32BE(h, 4);
  head.set([8, 2, 0, 0, 0], 8);
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) for (let i = 0; i < w * 3; i++) raw[y * (w * 3 + 1) + 1 + i] = 230 + (y % 5);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", head), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

describe("browser qc: an address that does not answer", () => {
  /** agent-browser while `document` is what the list of requests holds of the asked page. */
  const tab = (document: object[], began: number) => {
    const steps: string[][] = [];
    const run: BrowserDeps["run"] = async (_, stdin) => {
      const [step] = JSON.parse(stdin!) as [string[]];
      steps.push(step);
      const [verb, arg] = step;
      const answer = verb === "network" ? { success: true, result: { requests: document } } : verb === "eval" ? ok(began) : arg === "about:blank" ? { success: true, result: {} } : { success: false, error: "Timeout waiting for load state 'load'" };
      return { code: 0, out: JSON.stringify([answer]), err: "" };
    };
    return { run, steps };
  };
  const request = (over: object) => [{ url: "http://a.test/x", resourceType: "Document", timestamp: Date.now() + 1000, ...over }];

  test("the page is not touched while it is silent; then it is left, and the address is named without its query", async () => {
    const { run, steps } = tab(request({}), 1);
    expect(await openAsked(run, ID, "http://a.test/x?key=1", 1, 1)).toBe("http://a.test/x did not answer within 0 s");
    expect(steps.some((s) => s[0] === "eval")).toBe(false);
    expect(steps.at(-1)).toEqual(["open", "about:blank"]);
  });

  test("whether it is there is told by the page itself: a new one is checked, the old one is not", async () => {
    expect(await openAsked(tab(request({ status: 200 }), 2).run, ID, "http://a.test/x", 1, 1)).toBeNull();
    expect(await openAsked(tab(request({ status: 200 }), 1).run, ID, "http://a.test/x", 1, 1)).toContain("did not answer");
    expect(await openAsked(tab(request({ status: 302 }), 2).run, ID, "http://a.test/x", 1, 1)).toContain("did not answer");
  });

  test("a frame that never answers is not taken for the page, and a redirect is followed to its end", async () => {
    const page = (over: object) => request({ requestId: "1", ...over });
    const frame = request({ requestId: "2", url: "http://ads.test/" });
    const moved = request({ requestId: "1", url: "http://a.test/new", status: 200 });
    expect(await openAsked(tab([...page({ status: 200 }), ...frame], 2).run, ID, "http://a.test/x#part", 1, 1)).toBeNull();
    expect(await openAsked(tab([...page({ status: 302 }), ...moved, ...frame], 2).run, ID, "http://a.test/x", 1, 1)).toBeNull();
    expect(await openAsked(tab(page({ error: "net::ERR_CONNECTION_REFUSED" }), 1).run, ID, "http://a.test/x", 1, 1)).toBe("Navigation failed: net::ERR_CONNECTION_REFUSED");
  });
});

describe("browser qc: what axe, the console and the network say", () => {
  const page = { href: "http://a.test/x", title: "", type: "text/html", began: 1000, empty: false, restless: false, loading: 0 };

  test("an element is named by tag, id or class and text; a password field shows no text", () => {
    expect(nameOf('<span class="hint small" data-x="a>b">Tom &amp; Jerry</span>')).toEqual({ name: "span.hint", text: "Tom & Jerry" });
    expect(nameOf('<button id="go" aria-label="Go on"><svg></svg></button>')).toEqual({ name: "button#go", text: "Go on" });
    expect(nameOf('<input type="password" placeholder="secret">')).toEqual({ name: "input", text: "" });
    expect(nameOf('<p title="a>b">Hello<b class="cut off he')).toEqual({ name: "p", text: "Hello" });
    expect(nameOf("<p>The code is hunter2-sec")).toEqual({ name: "p", text: "The code is" }); // half a secret is not known as one
    expect(nameOf("")).toEqual({ name: "element", text: "" });
  });

  test("contrast is told with both numbers; what axe cannot tell is counted; frames are left out", () => {
    const failureSummary = "Element has insufficient color contrast of 2.9 (…). Expected contrast ratio of 4.5:1";
    const r = readAxe({ violations: [{ id: "color-contrast", nodes: [{ html: "<p>a</p>", target: ["p"], failureSummary }, { html: "<p>b</p>", target: ["iframe", "p"], failureSummary }] }, { id: "html-has-lang", nodes: [{ html: "<html>" }] }], incomplete: [{ id: "color-contrast", nodeCount: 7 }] }, "dark");
    expect(r.unsure).toBe(7);
    expect(r.faults.map((f) => [f.kind, f.detail, f.theme])).toEqual([["contrast", "2.9 where 4.5 is needed", "dark"]]);
    expect(readAxe({}, "light")).toEqual({ faults: [], unsure: 0, first: null });
  });

  test("only this page's own failed requests count, each address once", () => {
    const r = (url: string, status: number, timestamp = 2000) => ({ url, status, timestamp });
    const faults = readRequests([r("http://a.test/api?t=1", 500), r("http://a.test/api?t=2", 500), r("http://ads.test/x", 404), r("http://a.test/old", 404, 10), r("http://a.test/pic.png", 404), r("http://a.test/favicon.ico", 404), r("http://a.test/fine", 200)], page, new Set(["http://a.test/pic.png"]));
    expect(faults.map((f) => [f.name, f.detail])).toEqual([["GET /api", "500"]]);
  });

  test("console errors: only those after the page was opened; an open page with an earlier one before it cannot tell", () => {
    const logs = { before: [1, 0], console: [{ type: "error", text: "old" }, { type: "error", text: "new\nat x" }, { type: "log", text: "hello" }], errors: [], requests: [] };
    expect(readConsole(logs, page, true)!.map((f) => f.text)).toEqual(["new"]);
    expect(readConsole({ ...logs, requests: [{ url: "http://a.test/before", resourceType: "Document", timestamp: 1 }] }, page, false)).toBeNull();
  });
});

describe("browser qc: the sheet", () => {
  test.each([[1], [2]])("three sizes in %i rows fit the token limit and keep their shape", (rows) => {
    const { height, widths, full } = sheetLayout([{ width: 390, height: 844 }, { width: 820, height: 1180 }, { width: 1440, height: 900 }], rows);
    expect(Math.ceil(full.width / 28) * Math.ceil(full.height / 28)).toBeLessThanOrEqual(1600);
    expect(Math.max(full.width, full.height)).toBeLessThanOrEqual(1568);
    expect(widths[0]! / height).toBeCloseTo(390 / 844, 1);
  });
  test("a small view is not made bigger", () => {
    expect(sheetLayout([{ width: 390, height: 844 }], 1)).toMatchObject({ height: 844, widths: [390] });
  });
});
