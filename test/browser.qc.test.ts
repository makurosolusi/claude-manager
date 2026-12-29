// `browser qc` with a stand-in for agent-browser's batch: arguments, control, masking, what is run and what is said.
import { beforeEach, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { setControl } from "../src/browser/browser.control.ts";
import { rememberSecrets } from "../src/browser/browser.mask.ts";
import { nameOf, readAxe, readConsole, readRequests, type Fault } from "../src/browser/browser.qc.faults.ts";
import { mergeFaults, reportLines } from "../src/browser/browser.qc.report.ts";
import { sheetLayout } from "../src/browser/browser.qc.sheet.ts";
import type { QcRun } from "../src/browser/browser.qc.ts";
import { readSessions, updateSession } from "../src/browser/browser.registry.ts";
import { useCommandRig } from "./browser/command.rig";

const ID = "b-abcdef12-1";
const t = useCommandRig();
let ran: string[][] = [];
/** What each view of the stand-in page finds. */
let hits: object[] = [];
let href = "http://app.test/settings?key=1";

const ok = (value: unknown) => ({ success: true, error: null, result: { result: JSON.stringify(value) } });
function answer([verb, arg]: string[]): object {
  if (verb === "console") return { success: true, result: { messages: [] } };
  if (verb === "errors") return { success: true, result: { errors: [] } };
  if (verb === "network") return { success: true, result: { requests: [] } };
  if (verb === "a11y") return { success: true, result: { violations: [], incomplete: [] } };
  if (verb !== "eval") return { success: true, result: { ok: true } };
  if (arg!.includes("devicePixelRatio,")) return ok({ width: 1000, height: 700, scale: 2, dark: true, calm: false });
  if (arg!.includes(".look(")) return ok({ same: false });
  if (arg!.includes(".view(")) return ok({ hits, ellipsis: 0, partial: false });
  if (arg!.includes("qcPage") || arg!.includes("page.begin()")) return ok({ href, title: "Settings", type: "text/html", began: 1, empty: false, restless: false });
  if (arg!.includes(".end()")) return ok({ marks: [] });
  return ok({ texts: ["#a"], names: [], unasked: 0, unnamed: 0 });
}

beforeEach(async () => {
  ran = [];
  hits = [];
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
    await expect(t.run(["qc", ...args])).rejects.toThrow(text);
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

  test("an address opens there first; a caller without a browser gets one on it", async () => {
    expect(await t.run(["qc", `${t.page()}?a=1`, "--no-picture", "--session", ID])).toBe(0);
    expect(ran.filter((s) => s[0] === "open")).toEqual([["open", `${t.page()}?a=1`]]);
    await t.run(["close", ID]);
    ran = [];
    expect(await t.run(["qc", t.page(), "--no-picture"])).toBe(0);
    expect(ran.some((s) => s[0] === "open")).toBe(false); // openSession has opened it
    expect(readSessions()).toHaveLength(1);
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
    expect(t.said.join("\n")).toContain('all sizes, light and dark: text is cut off to the side: p.note "***"');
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

const fault = (over: Partial<Fault>): Fault => ({ kind: "small", id: "1", name: "button", text: "", detail: "18x18", theme: "light", size: "phone", ...over });
const runOf = (faults: Fault[], over: Partial<QcRun> = {}): QcRun => ({
  page: { href: "http://a.test/", title: "T", type: "text/html", empty: false, restless: false }, same: false, marks: [], faults, counted: { ellipsis: 0, unsure: 0 }, unchecked: [],
  views: (["light", "dark"] as const).flatMap((theme) => (["phone", "tablet", "desktop"] as const).map((size) => ({ theme, size }))), ...over,
});
const say = (run: QcRun) => reportLines(run, mergeFaults(run.faults), 1, null).split("\n");

describe("browser qc: what is said", () => {
  test("the same fault in three sizes and two themes is one line, with the worst contrast", () => {
    const run = runOf([]);
    const lines = say({ ...run, faults: run.views.map((v) => fault({ kind: "cut", name: "p.x", detail: "at the bottom", ...v })) });
    expect(lines.filter((l) => /^\d+\./.test(l))).toEqual(["1. all sizes, light and dark: text is cut off at the bottom: p.x"]);
    const two = mergeFaults([fault({ kind: "contrast", detail: "4.1 where 4.5 is needed", size: null }), fault({ kind: "contrast", detail: "2.9 where 4.5 is needed", theme: "dark", size: null })]);
    expect(two.map((f) => f.detail)).toEqual(["2.9 where 4.5 is needed"]);
  });

  test("more than three alike become one line, more than twelve lines a number", () => {
    const alike = (n: number) => Array.from({ length: n }, (_, i) => fault({ id: String(i), text: `B${i}` }));
    expect(say(runOf(alike(3))).filter((l) => /^\d/.test(l))).toHaveLength(3);
    expect(say(runOf(alike(4)))[1]).toBe('1. phone, light only: too small to tap, 18x18 where 24x24 is needed: button "B0" (and 3 more like it)');
    const kinds = ["sideways", "covered", "cut", "small", "picture"] as const;
    const many = kinds.flatMap((kind) => [1, 2, 3].map((n) => fault({ kind, id: String(n), text: "word ".repeat(40) })));
    const lines = say(runOf(many));
    expect(lines.filter((l) => /^\d+\. /.test(l))).toHaveLength(11);
    expect(lines).toContain("And 4 more; --json has them all.");
    expect(lines.join("\n").length).toBeLessThan(1700); // about 400 tokens
    expect(lines[1]).toContain(`"${"word ".repeat(6).slice(0, 29)}…"`);
  });

  test("what was not checked is never called fine", () => {
    const text = say(runOf([], { unchecked: ["contrast in light (time out)", "names (time out)"], views: [{ theme: "light", size: "desktop" }] })).join("\n");
    expect(text).toContain("Not checked: contrast in light (time out); names (time out).");
    for (const word of ["easy to read", "has a name", "enough to tap"]) expect(text).not.toContain(word);
    expect(say(runOf([], { page: { href: "http://a.test/", title: "", type: "text/html", empty: true, restless: false } })).join("\n")).not.toContain("Fine");
  });
});

describe("browser qc: what axe, the console and the network say", () => {
  const page = { href: "http://a.test/x", title: "", type: "text/html", began: 1000, empty: false, restless: false };

  test("an element is named by tag, id or class and text; a password field shows no text", () => {
    expect(nameOf('<span class="hint small" data-x="a>b">Tom &amp; Jerry</span>')).toEqual({ name: "span.hint", text: "Tom & Jerry" });
    expect(nameOf('<button id="go" aria-label="Go on"><svg></svg></button>')).toEqual({ name: "button#go", text: "Go on" });
    expect(nameOf('<input type="password" placeholder="secret">')).toEqual({ name: "input", text: "" });
    expect(nameOf('<p title="a>b">Hello<b class="cut off he')).toEqual({ name: "p", text: "Hello" });
    expect(nameOf("")).toEqual({ name: "element", text: "" });
  });

  test("contrast is told with both numbers; what axe cannot tell is counted; frames are left out", () => {
    const failureSummary = "Element has insufficient color contrast of 2.9 (…). Expected contrast ratio of 4.5:1";
    const r = readAxe({ violations: [{ id: "color-contrast", nodes: [{ html: "<p>a</p>", target: ["p"], failureSummary }, { html: "<p>b</p>", target: ["iframe", "p"], failureSummary }] }, { id: "html-has-lang", nodes: [{ html: "<html>" }] }], incomplete: [{ id: "color-contrast", nodeCount: 7 }] }, "dark");
    expect(r.unsure).toBe(7);
    expect(r.faults.map((f) => [f.kind, f.detail, f.theme])).toEqual([["contrast", "2.9 where 4.5 is needed", "dark"]]);
    expect(readAxe({}, "light")).toEqual({ faults: [], unsure: 0 });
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
