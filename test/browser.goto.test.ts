import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openPage, PAGE_LOAD_MS, PAGE_PARSE_MS, STILL_LOADING_NOTE } from "../src/browser/browser.goto.ts";
import { readSessions, removeSession } from "../src/browser/browser.registry.ts";
import { realRunner, type RunResult } from "../src/browser/browser.runner.ts";
import { execVerb, openSession } from "../src/browser/browser.session.ts";
import { policyAuditFilePath } from "../src/policy/policy.paths.ts";
import { start, type PageServer } from "./browser/page.server";
import { caller, makeRig, type Rig } from "./browser/session.deps";

// The fake CLI does the opening; its answer to `open` is then replaced by agent-browser 0.45.1's timeout messages.
const STILL_LOADING = { code: 1, out: "", err: "✗ Timed out after 5000ms waiting for load state 'load'\n" };
const NOT_STARTED = { code: 1, out: "", err: "✗ Timed out after 5000ms waiting for the page to start navigating\n" };
const NEVER_PARSED = { code: 1, out: "", err: "✗ Wait timed out after 20000ms\n" };
/** What a batch of `get url` and `get title` answers on Chrome's error page. */
const ON_ERROR_PAGE = { code: 0, out: JSON.stringify([{ result: { url: "chrome-error://chromewebdata/" } }, { result: { title: "" } }]), err: "" };

let rig: Rig;
let site: PageServer;
/** Every `open` and `wait` call, with the page limit it was given. */
let calls: { verb: "open" | "wait"; argv: string[]; ms?: number }[];
beforeEach(async () => {
  rig = makeRig();
  site = await start();
});
afterEach(async () => {
  await site.stop();
  rig.stop();
});

/** Answers every `open` with `opened`, every `wait` with `wait` and every batch with `batch`; the fake's own answer when one is left out. */
function script({ opened, wait, batch }: { opened?: RunResult; wait?: RunResult; batch?: RunResult } = {}) {
  const run = rig.deps.run;
  calls = [];
  rig.deps.run = async (argv, stdin, opts) => {
    const r = await run(argv.map((a) => (a === "goto" ? "open" : a)), stdin);
    if (argv.includes("batch")) return batch ?? r;
    const verb = argv.includes("wait") ? "wait" : argv.includes("open") || argv.includes("goto") ? "open" : null;
    if (!verb) return r;
    calls.push({ verb, argv, ms: opts?.pageTimeoutMs });
    return (verb === "wait" ? wait : opened) ?? r;
  };
}
const open = () => openSession({ url: `${site.url}/account`, profile: "admin", task: "t" }, caller(), rig.deps);
const goto = (id: string, ...more: string[]) => execVerb(id, ["goto", `${site.url}/login`, ...more], caller(), rig.deps);
const openAudits = () =>
  (existsSync(policyAuditFilePath()) ? readFileSync(policyAuditFilePath(), "utf8").split("\n").filter(Boolean) : []).filter((l) => /\bopen\b/.test(l));
const verbs = () => calls.map((c) => c.verb);

describe("opening a page", () => {
  test("a page that loads is opened with one call, no wait and no note", async () => {
    script();
    const rec = await open();
    expect(calls.map((c) => [c.verb, c.ms])).toEqual([["open", PAGE_LOAD_MS]]);
    expect(rec.warning ?? "").not.toContain(STILL_LOADING_NOTE);
  });

  for (const [name, opened] of [["still loading", STILL_LOADING], ["not started", NOT_STARTED]] as const) {
    test(`first page ${name}: one open, then a wait for a newer parsed document, one audit line`, async () => {
      script({ opened });
      const before = Date.now();
      const rec = await open();
      expect(verbs()).toEqual(["open", "wait"]);
      const [, , verb, flag, expression, ...rest] = calls[1]!.argv;
      expect([verb, flag, ...rest]).toEqual(["wait", "--fn", "--timeout", String(PAGE_PARSE_MS)]);
      const start = Number(/>= (\d+)/.exec(expression!)![1]);
      expect(start).toBeGreaterThanOrEqual(before);
      expect(start).toBeLessThanOrEqual(Date.now());
      expect(expression).toContain("location.href !== 'about:blank' && document.readyState !== 'loading'");
      expect(rec).toMatchObject({ title: "test page", warning: STILL_LOADING_NOTE });
      expect(readSessions().map((s) => s.id)).toEqual([rec.id]);
      expect(openAudits()).toHaveLength(1);
    });
  }

  test("about:blank as the address is not excluded from the wait", async () => {
    script({ opened: STILL_LOADING });
    const rec = await openSession({ url: "about:blank", profile: "admin", owner: { by: "test", login: false } }, caller(), rig.deps);
    expect(calls[1]!.argv.join(" ")).not.toContain("about:blank");
    expect(rec.id).toBeTruthy();
  });

  test("goto in an open session: exit 0 with the note, the page line and the new page's observation", async () => {
    const rec = await open();
    script({ opened: STILL_LOADING, wait: { code: 0, out: "true\nobservation r2 full\n- heading\n", err: "" } });
    const r = await goto(rec.id);
    expect(r).toMatchObject({ code: 0, err: "", title: "test page" });
    expect(r.out).toStartWith(`✓ test page\n  ${site.url}/login\n${STILL_LOADING_NOTE}\n`);
    expect(r.out).toContain(`page: 127.0.0.1:${site.port}/login`);
    expect(r.out).toContain("- heading");
    expect(r.out).not.toContain("true");
    expect(calls[1]!.argv).toContain("--observe");
  });

  test("--json answers with the fields a normal open has", async () => {
    const rec = await open();
    script({ opened: STILL_LOADING });
    const r = await goto(rec.id, "--json");
    expect(JSON.parse(r.out)).toEqual({ success: true, data: { url: `${site.url}/login`, title: "test page" }, error: null });
  });

  test("a navigation that ends on Chrome's error page fails, also under --json", async () => {
    const rec = await open();
    script({ opened: NOT_STARTED, batch: ON_ERROR_PAGE });
    const r = await goto(rec.id);
    expect(r.code).toBe(1);
    expect(r.err).toContain("error page");
    const json = await openPage(rig.deps, ["--session", rec.id, "open", `${site.url}/login`, "--json"]);
    expect([json.code, JSON.parse(json.out).success]).toEqual([1, false]);
  });

  test("a page that never arrives fails the open and cleans up", async () => {
    script({ opened: NOT_STARTED, wait: NEVER_PARSED });
    await expect(open()).rejects.toThrow(/could not open .*timed out after 20000ms/);
    expect(verbs()).toEqual(["open", "wait"]);
    expect(readSessions()).toEqual([]);
    expect(rig.released).toEqual(["b-abcdef12-1"]);
  });

  test("a session closed between the timeout and the wait gives the 'was closed' error", async () => {
    const { id } = await open();
    const dir = mkdtempSync(join(tmpdir(), "goto-"));
    const bin = join(dir, "ab");
    writeFileSync(bin, `#!/bin/sh\necho "${STILL_LOADING.err.trim()}" >&2\nexit 1\n`);
    chmodSync(bin, 0o755);
    const real = realRunner(async () => bin); // its own guard is what refuses a command for a closed session
    const run: typeof real = async (argv, stdin, opts) => {
      const r = await real(argv, stdin, opts);
      removeSession(id);
      return r;
    };
    const r = await openPage({ run }, ["--session", id, "open", `${site.url}/login`]);
    expect(r).toEqual({ code: 1, out: "", err: `browser session ${id} was closed` });
    rmSync(dir, { recursive: true });
  });

  test("any other failure is returned as it is, without a wait", async () => {
    script({ opened: { code: 1, out: "", err: "✗ net::ERR_NAME_NOT_RESOLVED\n" } });
    await expect(open()).rejects.toThrow("ERR_NAME_NOT_RESOLVED");
    expect(verbs()).toEqual(["open"]);
  });
});
