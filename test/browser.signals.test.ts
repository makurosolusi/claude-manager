import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readSessionRows, type LedgerRow } from "../src/browser/browser.ledger.ts";
import { observedSignals } from "../src/browser/browser.observe.ts";
import { anomaliesOf, BLANK_MS, emptySignals, foldSignals, IDLE_MS, isBlankUrl, type AnomalyContext } from "../src/browser/browser.signals.ts";
import { execVerb, openSession } from "../src/browser/browser.session.ts";
import type { BrowserDeps } from "../src/browser/browser.deps.ts";
import { hostPath } from "../src/browser/browser.audit.ts";
import { start as startPage, type PageServer } from "./browser/page.server";
import { caller, makeRig, type Rig } from "./browser/session.deps";

// The lines are what agent-browser 0.45.1 printed for a local page whose click threw and fetched a 404 and a refused port.
const REAL_OUT = `✓ Done
observation r2 unchanged
network: waited 102ms for 2 request(s)
network: failed GET 127.0.0.1:1/x net::ERR_UNSAFE_PORT
network: failed GET /missing404 404
`;
const REAL_ERR = "✓ Done\nobservation r1 full\npage error: Error: boom uncaught\n- button \"err\" [ref=e1]\n";

const T0 = 1_700_000_000_000; // test-only
const row = (over: Partial<LedgerRow> = {}): LedgerRow => ({ ts: T0, session: "b-a-1", agent: "w", profile: "p", target: "x", verb: "click", decision: "allow", result: "ok", ...over });
const ctx = (over: Partial<AnomalyContext> = {}): AnomalyContext => ({ now: T0, control: "agent", needsYou: false, createdAt: T0, ...over });

describe("observed signal lines", () => {
  test("counts failed requests and page errors from the real line formats, and nothing else", () => {
    expect(observedSignals(REAL_OUT)).toEqual({ net: 2, pageErr: 0 });
    expect(observedSignals(REAL_ERR)).toEqual({ net: 0, pageErr: 1 });
    expect(observedSignals('observation r3 full\n- text "network: failed GET /x 500"\nconsole.error nope')).toEqual({ net: 0, pageErr: 0 });
  });
});

describe("folding rows", () => {
  test("counts steps, failed requests and page errors; the loop count clears on a step that changed the page", () => {
    let s = emptySignals();
    s = foldSignals(s, row({ ts: T0, net: 2, pageErr: 1, change: "full" }));
    s = foldSignals(s, row({ ts: T0 + 1, decision: "deny", result: "denied", reason: "loop", loop: 3 }));
    s = foldSignals(s, row({ ts: T0 + 2, decision: "deny", result: "denied", reason: "loop", loop: 3 }));
    expect(s).toMatchObject({ steps: 3, lastStepAt: T0 + 2, net: 2, pageErr: 1, loop: 2, loopAt: T0 + 2 });
    s = foldSignals(s, row({ ts: T0 + 3, change: "unchanged" }));
    expect(s.loop).toBe(2); // an unchanged page does not clear it
    s = foldSignals(s, row({ ts: T0 + 4, change: "delta" }));
    expect(s).toMatchObject({ loop: 0, loopAt: T0 + 2, net: 2 });
  });
});

describe("anomalies", () => {
  test("errors, failed requests and loops show while counted", () => {
    expect(anomaliesOf({ ...emptySignals(), pageErr: 1, net: 1, loop: 1, lastStepAt: T0 }, ctx())).toEqual(["errors", "network", "loop"]);
    expect(anomaliesOf({ ...emptySignals(), lastStepAt: T0 }, ctx())).toEqual([]);
  });

  test("a blank page counts after 15 s, not before", () => {
    const s = { ...emptySignals(), lastStepAt: T0, blankSince: T0 };
    expect(anomaliesOf(s, ctx({ now: T0 + BLANK_MS - 1 }))).toEqual([]);
    expect(anomaliesOf(s, ctx({ now: T0 + BLANK_MS }))).toEqual(["blank"]);
    expect(isBlankUrl(hostPath("about:blank"))).toBe(true);
    expect(isBlankUrl("example.com/a")).toBe(false);
  });

  test("idle needs the agent in control, over 120 s since its last step, and no ask for the owner", () => {
    const s = { ...emptySignals(), lastStepAt: T0 };
    expect(anomaliesOf(s, ctx({ now: T0 + IDLE_MS }))).toEqual([]);
    expect(anomaliesOf(s, ctx({ now: T0 + IDLE_MS + 1 }))).toEqual(["idle"]);
    expect(anomaliesOf(s, ctx({ now: T0 + IDLE_MS + 1, control: "owner" }))).toEqual([]);
    expect(anomaliesOf(s, ctx({ now: T0 + IDLE_MS + 1, needsYou: true }))).toEqual([]);
    expect(anomaliesOf(emptySignals(), ctx({ now: T0 + IDLE_MS + 1 }))).toEqual(["idle"]); // no step yet: counts from the open
  });
});

describe("ledger fields of a run verb", () => {
  let rig: Rig;
  let site: PageServer;
  beforeEach(async () => {
    rig = makeRig();
    site = await startPage();
  });
  afterEach(async () => {
    await site.stop();
    rig.stop();
  });

  test("a click records its duration, change kind and signal counts; a loop refusal records the repeat count; no text is stored", async () => {
    let clock = T0;
    const deps: BrowserDeps = {
      ...rig.deps,
      now: () => clock,
      run: async (argv, stdin) => {
        const r = await rig.deps.run(argv, stdin);
        if (!argv.includes("click")) return r;
        clock += 250;
        return { ...r, out: `${r.out}\nnetwork: failed GET /secret-path?token=abc 404\npage error: Error: leaked text` };
      },
    };
    const s = await openSession({ url: `${site.url}/account`, profile: "admin", task: "t" }, caller(), deps);
    const who = caller();
    expect((await execVerb(s.id, ["click", "@e1"], who, deps)).code).toBe(0);
    for (let i = 0; i < 2; i++) await execVerb(s.id, ["click", "@e1"], who, deps);
    expect((await execVerb(s.id, ["click", "@e1"], who, deps)).code).toBe(0);
    expect((await execVerb(s.id, ["click", "@e1"], who, deps)).code).toBe(1); // the 4th identical call
    const rows = (await readSessionRows(s.id)).filter((r) => r.verb === "click");
    expect(rows[0]).toMatchObject({ ms: 250, change: "full", net: 1, pageErr: 1, decision: "allow" });
    expect(rows[1]?.change).toBe("unchanged");
    expect(rows.at(-1)).toMatchObject({ decision: "deny", reason: "loop", loop: 3 });
    expect(rows.at(-1)?.ms).toBeUndefined();
    expect(JSON.stringify(rows)).not.toMatch(/secret-path|token|leaked/);
  });
});
