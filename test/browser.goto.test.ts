import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openPage, PAGE_LOAD_MS, PAGE_PARSE_MS, STILL_LOADING_NOTE } from "../src/browser/browser.goto.ts";
import { PAGE_TIMEOUT_MS } from "../src/browser/browser.launch.ts";
import { readSessions, removeSession } from "../src/browser/browser.registry.ts";
import { realRunner, type RunResult } from "../src/browser/browser.runner.ts";
import { execVerb, openSession } from "../src/browser/browser.session.ts";
import { policyAuditFilePath } from "../src/policy/policy.paths.ts";
import { start, type PageServer } from "./browser/page.server";
import { caller, makeRig, type Rig } from "./browser/session.deps";

// The fake CLI does the opening; its answer to `open` is then replaced by agent-browser 0.45.1's timeout messages.
const STILL_LOADING = { code: 1, out: "", err: "✗ Timed out after 5000ms waiting for load state 'load'\n" };
const NOT_STARTED = { code: 1, out: "", err: "✗ Timed out after 5000ms waiting for the page to start navigating\n" };
const NOT_PARSED = { code: 1, out: "", err: "✗ Timed out after 20000ms waiting for load state 'domcontentloaded'\n" };

let rig: Rig;
let site: PageServer;
/** Every `open` and `wait` call, with the page limit it was given. */
let calls: { verb: string; argv: string[]; ms?: number }[];
beforeEach(async () => {
  rig = makeRig();
  site = await start();
});
afterEach(async () => {
  await site.stop();
  rig.stop();
});

/** Answers the nth `open` with `opens[n]` (the fake's own answer when there is none) and every `wait` with `wait`. */
function script(opens: RunResult[], wait?: RunResult) {
  const run = rig.deps.run;
  calls = [];
  rig.deps.run = async (argv, stdin, opts) => {
    const verb = argv.find((a) => a === "open" || a === "goto" || a === "wait");
    const r = await run(argv.map((a) => (a === "goto" ? "open" : a)), stdin);
    if (!verb) return r;
    calls.push({ verb: verb === "wait" ? "wait" : "open", argv, ms: opts?.pageTimeoutMs });
    if (verb === "wait") return wait ?? r;
    return opens[calls.filter((c) => c.verb === "open").length - 1] ?? r;
  };
}
const open = () => openSession({ url: `${site.url}/account`, profile: "admin", task: "t" }, caller(), rig.deps);
const goto = (id: string, ...more: string[]) => execVerb(id, ["goto", `${site.url}/login`, ...more], caller(), rig.deps);
const openAudits = () =>
  (existsSync(policyAuditFilePath()) ? readFileSync(policyAuditFilePath(), "utf8").split("\n").filter(Boolean) : []).filter((l) => /\bopen\b/.test(l));

describe("opening a page", () => {
  test("a page that loads is opened with one call and no note", async () => {
    script([]);
    const rec = await open();
    expect(calls.map((c) => [c.verb, c.ms])).toEqual([["open", PAGE_LOAD_MS]]);
    expect(rec.warning ?? "").not.toContain(STILL_LOADING_NOTE);
  });

  test("first page still loading: waits for the document, keeps the session and the title, says so, one audit line", async () => {
    script([STILL_LOADING]);
    const rec = await open();
    expect(calls.map((c) => c.verb)).toEqual(["open", "wait"]);
    expect(calls[1]!.argv).toEqual(["--session", rec.id, "wait", "--load", "domcontentloaded", "--timeout", String(PAGE_PARSE_MS)]);
    expect(rec).toMatchObject({ title: "test page", warning: STILL_LOADING_NOTE });
    expect(readSessions().map((s) => s.id)).toEqual([rec.id]);
    expect(rig.released).toEqual([]);
    expect(openAudits()).toHaveLength(1);
  });

  test("goto in an open session: exit 0 with the note, the page line and the new page's observation", async () => {
    const rec = await open();
    script([STILL_LOADING]);
    const r = await goto(rec.id);
    expect(r).toMatchObject({ code: 0, err: "", title: "test page" });
    expect(r.out).toContain("✓ test page\n");
    expect(r.out).toContain(STILL_LOADING_NOTE);
    expect(r.out).toContain(`page: 127.0.0.1:${site.port}/login`);
    expect(calls[1]!.argv).toContain("--observe");
    expect(r.out).not.toContain("✓ Done");
  });

  test("--json gives the wait's answer as it is", async () => {
    const rec = await open();
    script([STILL_LOADING], { code: 0, out: '{"success":true}\n', err: "" });
    expect((await goto(rec.id, "--json")).out).toBe('{"success":true}\n');
  });

  test("navigation not started: opens once more with the full limit, then waits if that one is still loading", async () => {
    script([NOT_STARTED, STILL_LOADING]);
    await open();
    expect(calls.map((c) => [c.verb, c.ms])).toEqual([["open", PAGE_LOAD_MS], ["open", PAGE_TIMEOUT_MS], ["wait", undefined]]);
  });

  test("a second try that does not start either is an error: the old page is never waited on", async () => {
    const rec = await open();
    script([NOT_STARTED, NOT_STARTED]);
    const r = await goto(rec.id);
    expect(r.code).toBe(1);
    expect(r.err).toContain("start navigating");
    expect(calls.map((c) => c.verb)).toEqual(["open", "open"]);
  });

  test("a document that is never parsed fails the open and cleans up", async () => {
    script([STILL_LOADING], NOT_PARSED);
    await expect(open()).rejects.toThrow(/could not open .*domcontentloaded/);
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

  test("any other failure is returned as it is, without a second try", async () => {
    script([{ code: 1, out: "", err: "✗ net::ERR_NAME_NOT_RESOLVED\n" }]);
    await expect(open()).rejects.toThrow("ERR_NAME_NOT_RESOLVED");
    expect(calls.map((c) => c.verb)).toEqual(["open"]);
  });
});
