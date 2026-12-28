// Browser v3 T1: history rows say which manager drove them, the page after the step, a short masked argument and a
// readable error code; the live stream's URL and title reach the saved session.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { ARG_MAX, errorCode, stepArg } from "../src/browser/browser.audit.ts";
import { readLedger, type LedgerRow } from "../src/browser/browser.ledger.ts";
import { rememberSecrets } from "../src/browser/browser.mask.ts";
import { historyDir } from "../src/browser/browser.paths.ts";
import { readSession, updateSession } from "../src/browser/browser.registry.ts";
import { closeById, execVerb, openSession } from "../src/browser/browser.session.ts";
import { MASK } from "../src/browser/browser.secret.ts";
import { setPrivacy } from "../src/server/privacy.state.ts";
import { sessionView } from "../src/server/browser.api.ts";
import { createUpstreams, PAGE_SAVE_MS } from "../src/server/browser.upstream.ts";
import { start, type PageServer } from "./browser/page.server";
import { caller, makeRig, type Rig } from "./browser/session.deps";

let rig: Rig;
let site: PageServer;
beforeEach(async () => {
  rig = makeRig();
  site = await start();
});
afterEach(async () => {
  await site.stop();
  rig.stop();
});

const MANAGER = "mgr0001aa";
const open = () => openSession({ url: `${site.url}/account`, profile: "admin", task: "t" }, caller(MANAGER), rig.deps);
const rows = async (id: string): Promise<LedgerRow[]> => (await readLedger({ session: id })).rows.reverse();
const ledgerText = () =>
  readdirSync(historyDir(), { recursive: true }).map(String).filter((f) => f.endsWith(".jsonl")).map((f) => readFileSync(join(historyDir(), f), "utf8")).join("\n");
/** deps whose run answers `verb` with a failure carrying `err`, and passes everything else to the fake. */
const failing = (verb: string, code: number, err: string) => ({
  ...rig.deps,
  run: (argv: string[], stdin?: string) => (argv.includes(verb) ? Promise.resolve({ code, out: "", err }) : rig.deps.run(argv, stdin)),
});

describe("history rows (execVerb, open, close)", () => {
  test("every row records the manager that drove the session", async () => {
    const rec = await open();
    await execVerb(rec.id, ["click", "#go"], caller(MANAGER), rig.deps);
    await closeById(rec.id, caller(MANAGER), rig.deps);
    expect((await rows(rec.id)).map((r) => [r.verb, r.by])).toEqual([["open", MANAGER], ["click", MANAGER], ["close", MANAGER]]);
  });

  test("a navigation keeps the page it started on as target and records the page after it as to", async () => {
    const rec = await open();
    await execVerb(rec.id, ["open", `${site.url}/other?q=x`], caller(MANAGER), rig.deps);
    const row = (await rows(rec.id)).at(-1)!;
    expect(row).toMatchObject({ verb: "open", target: `127.0.0.1:${site.port}/account`, to: `127.0.0.1:${site.port}/other` });
  });

  test("agent-browser's 'Wait timed out after Nms' becomes timeout with the limit", async () => {
    const rec = await open();
    const r = await execVerb(rec.id, ["wait", "--text", "Login"], caller(MANAGER), failing("wait", 1, "✗ Wait timed out after 25000ms"));
    expect(r.code).toBe(1);
    expect((await rows(rec.id)).at(-1)).toMatchObject({ verb: "wait", result: "error", reason: "timeout", timeoutMs: 25000, arg: "--text Login" });
  });

  test("an error text that matches no known kind falls back to exit-N", async () => {
    const rec = await open();
    await execVerb(rec.id, ["press", "Enter"], caller(MANAGER), failing("press", 4, "something unexpected happened"));
    const row = (await rows(rec.id)).at(-1)!;
    expect(row).toMatchObject({ verb: "press", result: "error", reason: "exit-4", arg: "Enter" });
    expect(row.timeoutMs).toBeUndefined();
  });

  test("the value passed to fill is never stored, only the verb", async () => {
    const rec = await open();
    const r = await execVerb(rec.id, ["fill", "#email", "owner-typed-value-123"], caller(MANAGER), rig.deps);
    expect(r.code).toBe(0);
    const row = (await rows(rec.id)).at(-1)!;
    expect(row.verb).toBe("fill");
    expect(row.arg).toBeUndefined();
    expect(ledgerText()).not.toContain("owner-typed-value-123");
  });

  test("an argument that holds a remembered secret is masked in the row", async () => {
    const rec = await open();
    updateSession(rec.id, (s) => rememberSecrets(s, ["hunter2-secret"]));
    await execVerb(rec.id, ["wait", "--text", "hunter2-secret"], caller(MANAGER), rig.deps);
    expect((await rows(rec.id)).at(-1)?.arg).toBe(`--text ${MASK}`);
    expect(ledgerText()).not.toContain("hunter2-secret");
  });
});

describe("errorCode", () => {
  test("names timeouts, closed pages and missing elements, else exit-N", () => {
    expect(errorCode(1, "Wait timed out after 5000ms")).toEqual({ code: "timeout", ms: 5000 });
    expect(errorCode(1, "Timeout 25000ms exceeded.")).toEqual({ code: "timeout", ms: 25000 });
    expect(errorCode(1, "operation timed out")).toEqual({ code: "timeout" });
    expect(errorCode(1, "Target page, context or browser has been closed")).toEqual({ code: "page-closed" });
    expect(errorCode(1, "Element not found: #go")).toEqual({ code: "not-found" });
    expect(errorCode(2, "")).toEqual({ code: "exit-2" });
    expect(errorCode(3, "boom")).toEqual({ code: "exit-3" });
  });
});

describe("stepArg", () => {
  test("only wait, click, press and find keep an argument; fill, type and eval never do", () => {
    expect(stepArg("click", ["#go"], null)).toBe("#go");
    expect(stepArg("press", ["Enter"], null)).toBe("Enter");
    expect(stepArg("wait", ["--text", "Login", "--observe"], null)).toBe("--text Login");
    for (const verb of ["fill", "type", "eval", "open"]) expect(stepArg(verb, ["#a", "typed text"], null)).toBeUndefined();
  });

  test("a click on an element ref keeps nothing; find keeps the locator and action, never the text it types", () => {
    expect(stepArg("click", ["@e12"], null)).toBeUndefined();
    expect(stepArg("find", ["label", "Email", "fill", "me@example.com"], null)).toBe("label Email fill");
    expect(stepArg("find", ["role", "button", "click", "--name", "Submit"], null)).toBe("role button click");
  });

  test("flags and their values are dropped; a wait keeps only what it waits for", () => {
    expect(stepArg("click", ["#go", "--timeout", "3000", "--observe"], null)).toBe("#go");
    expect(stepArg("click", ["--timeout=3000", "@e4"], null)).toBeUndefined();
    expect(stepArg("press", ["Enter", "--timeout", "500"], null)).toBe("Enter");
    expect(stepArg("find", ["--name", "Submit", "role", "button", "click"], null)).toBe("role button click");
    expect(stepArg("wait", ["#spinner", "--state", "hidden", "--timeout", "5000"], null)).toBe("#spinner");
    expect(stepArg("wait", ["--text=Done", "--timeout=5000"], null)).toBe("--text=Done");
  });

  test("is capped at 80 characters", () => {
    const long = stepArg("wait", ["--text", "x".repeat(200)], null)!;
    expect(long).toHaveLength(ARG_MAX);
    expect(long.endsWith("…")).toBe(true);
  });
});

describe("live stream page into the saved session", () => {
  const desktop = { enabled: () => false, frame: () => Promise.reject(new Error("no desktop here")), watching: () => () => {} };
  const upstreams = () => createUpstreams({ send: () => {}, refuse: () => {}, canDrive: () => true, deps: () => rig.deps, desktop });
  const tab = (url: string, title: string) => ({ id: "t1", title, url, active: true });

  test("the URL and active title are written to the session, once the stream settles", async () => {
    const rec = await open();
    const u = upstreams();
    const feed = u.feedOf(rec.id, rec.url);
    u.setState(rec.id, feed, { url: `${site.url}/redirect?a=1`, tabs: [tab(`${site.url}/redirect?a=1`, "Wait")] });
    u.setState(rec.id, feed, { url: `${site.url}/login?next=/`, tabs: [tab(`${site.url}/login?next=/`, "Sign in - Acme")] });
    expect(readSession(rec.id)?.url).toBe(`127.0.0.1:${site.port}/account`); // debounced: not yet
    await Bun.sleep(PAGE_SAVE_MS + 100);
    expect(readSession(rec.id)).toMatchObject({ url: `127.0.0.1:${site.port}/login`, title: "Sign in - Acme" });
  });

  test("the title shows in the session view, but not in privacy mode", async () => {
    const rec = await open();
    updateSession(rec.id, (s) => void (s.title = "Sign in - Acme"));
    expect(sessionView(readSession(rec.id)!).title).toBe("Sign in - Acme");
    setPrivacy(true);
    try {
      expect(sessionView(readSession(rec.id)!).title).toBeUndefined();
    } finally {
      setPrivacy(false);
    }
  });
});
