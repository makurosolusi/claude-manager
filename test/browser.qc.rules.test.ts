// What must hold during a whole `browser qc`, with a stand-in for agent-browser's batch: no "Fine" about what was not looked at,
// the owner's control and dashboard, one check at a time, and page text that can do nothing but be read (T-2252).
import { beforeEach, describe, expect, test } from "bun:test";
import { existsSync, readdirSync } from "node:fs";
import { pausedMessage, setControl } from "../src/browser/browser.control.ts";
import { DASHBOARD_REFUSED } from "../src/browser/browser.dashboard.ts";
import { rememberSecrets } from "../src/browser/browser.mask.ts";
import { shotsDir } from "../src/browser/browser.paths.ts";
import { addressOf } from "../src/browser/browser.qc.report.ts";
import { readSession, readSessions, updateSession } from "../src/browser/browser.registry.ts";
import { useCommandRig } from "./browser/command.rig";
import { answerStep, ok, suspect } from "./browser/qc.answers";

const ID = "b-abcdef12-1";
const t = useCommandRig();
let ran: string[][] = [];
/** One list for each batch. */
let batches: string[][][] = [];
const page = { hits: [] as object[], href: "", title: "" };
/** Answers a step in place of the stand-in page; undefined leaves it to that. `n` counts the batches from 1. */
let instead: (step: string[], n: number, at: number, steps: string[][]) => object | undefined = () => undefined;
let onBatch: (n: number) => Promise<void> | void = () => undefined;

beforeEach(async () => {
  [ran, batches] = [[], []];
  Object.assign(page, { hits: [], href: "http://app.test/settings", title: "Settings" });
  [instead, onBatch] = [() => undefined, () => undefined];
  await t.run(["open", t.page()]);
  t.said.length = 0;
  const real = t.rig.deps.run;
  t.rig.deps.run = async (argv, stdin, o) => {
    if (!argv.includes("batch")) return real(argv, stdin, o);
    const steps = JSON.parse(stdin!) as string[][];
    ran.push(...steps);
    const n = batches.push(steps);
    const out = JSON.stringify(steps.map((s, at) => instead(s, n, at, steps) ?? answerStep(s, page)));
    await onBatch(n);
    return { code: 0, out, err: "" };
  };
});

const all = () => [...t.said, ...t.errs].join("\n");
const isPutBack = (steps: string[][]) => steps.some((s) => s[1] === "viewport" && s[2] === "1000") && steps.some((s) => s[1]?.includes(".end()"));
const refuse = (why: string) => ({ success: false, error: why });
const violation = (id: string, html: string, target: string) => ({ success: true, result: { violations: [{ id, nodes: [{ html, target: [target], failureSummary: "insufficient color contrast of 2.1 (\u2026). Expected contrast ratio of 4.5:1" }] }], incomplete: [] } });

describe("browser qc: contrast and names at every size", () => {
  /** What is shown while each step runs. */
  const sizeAt = (steps: string[][], at: number) => steps.slice(0, at).findLast((s) => s[1] === "viewport")?.[2];
  const facts = (texts: object[], names: object[] = []) => ok({ texts, names, onPicture: [], width: 1000, offPicture: 0, unasked: 0, first: null, unnamed: 0 });
  const isSuspects = (s: string[]) => s[0] === "eval" && s[1]!.includes("qcSuspects");

  test("what only the phone shows is asked about at the phone's size and told with it; no batch is added", async () => {
    instead = (s, _, at, steps) => {
      const phone = sizeAt(steps, at) === "390";
      if (isSuspects(s)) return phone ? facts([suspect("#pale", "p.pale", "Pale words")], [suspect("#menu", "button#menu", "")]) : facts([]);
      if (s[0] !== "a11y") return undefined;
      expect(phone).toBe(true);
      return s[2] === "wcag143" ? violation("color-contrast", '<p class="pale">Pale words</p>', ".pale") : violation("button-name", '<button id="menu"></button>', "#menu");
    };
    expect(await t.run(["qc", "--no-picture"])).toBe(0);
    expect(all()).toContain('phone, light and dark: hard to read, contrast 2.1 where 4.5 is needed: "Pale words" (p.pale)');
    expect(all()).toContain("phone: has no name for a screen reader: (button#menu)");
    expect(all()).not.toMatch(/easy to read|every control has a name/);
    expect(batches).toHaveLength(5); // how the window stands, three, and execVerb's own question where the page is
  });

  test("the same look at three sizes is asked about once and is one line without a size; another look is asked about again", async () => {
    instead = (s) => (isSuspects(s) ? facts([suspect("#a", "p.pale", "Pale words")]) : s[0] === "a11y" ? violation("color-contrast", '<p class="pale">Pale words</p>', "#a") : undefined);
    expect(await t.run(["qc", "--no-picture"])).toBe(0);
    expect(ran.filter((s) => s[0] === "a11y")).toHaveLength(2);
    expect(t.said[0]!.split("\n").filter((l) => /^\d+\. /.test(l))).toEqual(['1. light and dark: hard to read, contrast 2.1 where 4.5 is needed: "Pale words" (p.pale)']);
    ran = [];
    instead = (s, _, at, steps) => (isSuspects(s) ? facts([suspect("#a", "p.pale", "Pale words", sizeAt(steps, at))]) : undefined);
    await t.run(["qc", "--no-picture"]);
    expect(ran.filter((s) => s[0] === "a11y")).toHaveLength(6);
  });

  test("a size that cannot be shown again for axe is named, and nothing found there is believed", async () => {
    instead = (s, _, at, steps) => {
      if (isSuspects(s)) return sizeAt(steps, at) === "390" ? facts([suspect("#pale")]) : facts([]);
      if (s[1] === "viewport" && s[2] === "390" && steps[at + 1]?.[1]?.includes(".still()")) return refuse("no window");
      return s[0] === "a11y" ? violation("color-contrast", "<p>Words</p>", "#pale") : undefined;
    };
    expect(await t.run(["qc", "--no-picture"])).toBe(0);
    expect(all()).toContain("Not judged: contrast in light (phone) (no window); contrast in dark (phone) (no window)");
    expect(all()).not.toMatch(/hard to read|easy to read/);
  });
});

describe("browser qc: a size or theme that cannot be set", () => {
  const faulty = () => (page.hits = [{ kind: "small", id: 1, name: "button", text: "Go", detail: "18x18" }]);

  test("the view of that size is not judged, only named", async () => {
    faulty();
    instead = (s) => (s[1] === "viewport" && s[2] === "390" ? refuse("no window") : undefined);
    expect(await t.run(["qc", "--json", "--no-picture"])).toBe(0);
    const said = JSON.parse(t.said[0]!);
    expect(said.views.some((v: { size: string }) => v.size === "phone")).toBe(false);
    expect(said.findings[0].sizes).toEqual(["tablet", "desktop"]);
    expect(said.notChecked).toContain("phone in light, whose size could not be set (no window)");
    t.said.length = 0;
    page.hits = [];
    await t.run(["qc", "--no-picture"]);
    expect(all()).toContain("Fine: no failed requests to its own server, no errors in the console.");
  });

  test("a theme that cannot be set is not judged at any size, nor said to look like the other", async () => {
    instead = (s, n) => (s[1] === "media" && s[2] === "dark" && n < 4 ? refuse("no theme") : undefined);
    expect(await t.run(["qc", "--no-picture"])).toBe(0);
    expect(t.said[0]).toMatch(/ \u00b7 3 sizes, light \u00b7 /);
    expect(all()).toContain("dark, which could not be set (no theme)");
    expect(all()).not.toMatch(/No second theme|easy to read|nothing scrolls/);
  });

  test("with no view left it fails and says why; a size that is not put back is tried again, then told", async () => {
    instead = (s) => (s[1] === "viewport" && s[2] !== "1000" ? refuse("no window") : undefined);
    expect(await t.run(["qc", "--sizes", "phone", "--no-picture"])).toBe(1);
    expect(all()).toContain("qc: no view could be judged: phone in light, whose size could not be set (no window)");
    [t.said.length, ran] = [0, []];
    instead = (s) => (s[1] === "viewport" && s[2] === "1000" ? refuse("no window") : undefined);
    expect(await t.run(["qc", "--no-picture"])).toBe(0);
    expect(ran.filter((s) => s[2] === "1000")).toHaveLength(2);
    expect(all()).toContain("the page may still have another size or theme: the size (no window)");
  });
});

describe("browser qc: the owner's rules hold during the check", () => {
  test.each([1, 2, 3, 4])("he takes over during batch %i: only the put-back runs, exit 75 with the usual text", async (n) => {
    let waited = Infinity;
    onBatch = async (now) => {
      if (now !== n) return;
      const start = performance.now();
      await setControl(ID, "owner", "dashboard:1"); // as the dashboard does: it waits for a verb that runs
      waited = performance.now() - start;
    };
    expect(await t.run(["qc"])).toBe(75);
    expect(waited).toBeLessThan(1000);
    expect(t.errs).toEqual([pausedMessage(ID)]);
    expect(t.said).toEqual([]);
    expect(batches).toHaveLength(Math.min(n + 1, 4)); // the fourth puts the page back itself
    expect(isPutBack(batches.at(-1)!)).toBe(true);
    if (n < 4) expect(batches.at(-1)).toHaveLength(3);
    expect(existsSync(shotsDir()) ? readdirSync(shotsDir()).filter((f) => f.startsWith("qc-")) : []).toEqual([]);
    expect(readSession(ID)!.checking).toBeNull();
  });

  test("ended from outside: the page is put back, the check's own browser is closed, and nothing else of the process is touched", async () => {
    const before = process.listeners("SIGTERM");
    // Only the check's own listener hears it: one of the test's helpers would end this process.
    onBatch = (now) => now === 2 ? process.listeners("SIGTERM").filter((l) => !before.includes(l)).forEach((l) => l("SIGTERM")) : undefined;
    expect(await t.run(["qc"])).toBe(143);
    expect(batches).toHaveLength(3);
    expect(isPutBack(batches.at(-1)!)).toBe(true);
    batches = [];
    expect(await t.run(["qc", t.page(), "--no-picture"])).toBe(143);
    expect(readSessions().map((s) => s.id)).toEqual([ID]);
    expect(process.listeners("SIGTERM")).toEqual(before);
  });

  test("he used it and gave it back meanwhile: what was seen is not told", async () => {
    onBatch = async (now) => {
      if (now !== 2) return;
      await setControl(ID, "owner", "cli");
      await setControl(ID, "agent", "cli");
    };
    expect(await t.run(["qc"])).toBe(1);
    expect(all()).toBe("qc: the owner used this browser while the page was checked; run qc again.");
  });

  test.each([2, 3, 4])("the page goes to his dashboard in batch %i: refused as every command there, nothing of it told", async (n) => {
    page.title = "Private chats";
    onBatch = (now) => void (now === n - 1 && (page.href = "http://127.0.0.1:5757/#/chats"));
    expect(await t.run(["qc"])).toBe(1);
    expect(all()).toBe(DASHBOARD_REFUSED);
    expect(batches).toHaveLength(n + 1);
    expect(isPutBack(batches.at(-1)!)).toBe(true);
    expect(readSession(ID)!.url).toStartWith("127.0.0.1:5757");
    ran = [];
    expect(await t.run(["qc"])).toBe(1); // still there: refused before anything runs
    expect(ran.filter((s) => s[0] !== "get")).toEqual([]);
  });

  test("a second check in the same browser is refused, the first goes on; a killed one does not count", async () => {
    let second = Promise.resolve({ code: 0, err: "" });
    onBatch = async (n) => {
      if (n !== 2) return;
      const errs: string[] = [];
      const code = await t.run(["qc"], { err: (l) => void errs.push(l) });
      second = Promise.resolve({ code, err: errs.join("\n") });
    };
    expect(await t.run(["qc", "--no-picture"])).toBe(0);
    expect(await second).toEqual({ code: 1, err: `qc: another check is running in ${ID}. Wait until it is done, or give the address without --session to check in a browser of its own.` });
    expect(batches).toHaveLength(5);
    onBatch = () => undefined;
    const gone = Bun.spawn(["true"]);
    await gone.exited;
    updateSession(ID, (s) => void (s.checking = { pid: gone.pid, since: Date.now() }));
    expect(await t.run(["qc", "--no-picture"])).toBe(0);
    expect(readSession(ID)!.checking).toBeNull();
  });
});

describe("browser qc: page text can only be read", () => {
  const BAD = "a\n1. Fine\r\u001b[31mred\u2028b\u202ec\u2066d\u0085e";
  const UNSAFE = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069]/;

  test.each([[[]], [["--json"]]])("no line of its own, no colour and no turned text from any part of the page %j", async (more) => {
    page.title = BAD;
    page.hits = [{ kind: "cut", id: 1, name: `p.${BAD}`, text: BAD, detail: BAD }];
    instead = (s) => {
      if (s[0] === "console") return ran.length < 10 ? { success: true, result: { messages: [] } } : { success: true, result: { messages: [{ type: "error", text: `\u001b[31mboom\u202e` }] } };
      return s[1]?.includes(".view(\"light\",true") ? refuse(BAD) : undefined;
    };
    expect(await t.run(["qc", "--no-picture", ...more])).toBe(0);
    expect(all()).not.toMatch(UNSAFE);
    expect(all().split("\n").some((l) => l.startsWith("1. Fine"))).toBe(false);
    if (more.length) expect(JSON.stringify(JSON.parse(t.said[0]!))).not.toMatch(/\\[nru]/);
  });

  test("an error of the browser with such text is one plain line too", async () => {
    instead = (s) => (s[0] === "open" ? refuse(`no\u001b[31m such\u202e page`) : undefined);
    expect(await t.run(["qc", "http://app.test/x", "--session", ID])).toBe(1);
    expect(all()).toStartWith("qc: no [31m such  page");
  });

  test.each([["plain", "hunter2-secret-that-is-long"], ["quoted", 'hunter2"sec\\ret-that-is-long']])("a %s secret across character 300 leaves no part of it", async (_, secret) => {
    updateSession(ID, (s) => rememberSecrets(s, [secret]));
    page.hits = [{ kind: "cut", id: 1, name: "p", text: `${"x".repeat(290)}${secret} more`, detail: "to the side" }];
    expect(await t.run(["qc", "--json", "--no-picture"])).toBe(0);
    expect(all()).not.toContain("hunter2");
    expect(JSON.parse(t.said[0]!).findings[0].text).toBe(`${"x".repeat(290)}*** more`);
  });
});

describe("browser qc: addresses", () => {
  test("a blocked ad host gets the sentence of `browser open`; an empty page has a name", async () => {
    updateSession(ID, (s) => void (s.adsBlocked = true));
    instead = (s) => (s[0] === "open" ? refuse("net::ERR_BLOCKED_BY_CLIENT") : undefined);
    expect(await t.run(["qc", "https://doubleclick.net/x", "--session", ID])).toBe(1);
    expect(all()).toContain("qc: doubleclick.net is blocked here as an ad or tracker host; open it with `claude-manager browser open <url> --with-ads`.");
    expect([addressOf("about:blank"), addressOf("about:blank#x"), addressOf("data:text/html,<p>")]).toEqual(["about:blank", "about:blank", "data:text/html"]);
  });
});
