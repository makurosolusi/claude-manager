import { describe, expect, test } from "bun:test";
import { decide, nodePolicyFs, parseSnapshot } from "../src/policy/policy.eval.ts";
import {
  applySleep, assertSleep, asleepAt, clockOf, parseSleep, parseUntil, SLEEP_DONE_MARKER, SLEEP_MAIN_ROW, sleepContext, sleepMainRow,
  sleepRoots, stopDecision, type StopInput,
} from "../src/policy/policy.sleep.ts";
import type { Capability, HookInput, PolicyConfig, PolicySnapshot } from "../src/policy/policy.types.ts";
import { snapshotFor, useProject } from "./policy.eval.fixture.ts";

// test-only: local wall times, so clockOf gives "07:30" in any machine zone.
const NOW = new Date(2026, 10, 28, 23, 0);
const UNTIL = new Date(2026, 10, 29, 7, 30).toISOString();
const AFTER = new Date(2026, 10, 29, 8, 0);
const AT = "07:30";

const { ctx, write } = useProject();
type Preset = "strict" | "balanced";
const asleep = (preset: Preset = "balanced", escalate = false, overrides: PolicyConfig["overrides"] = {}): PolicySnapshot => {
  const mainRow = sleepMainRow(preset, snapshotFor(preset, overrides).matrix.main!, overrides.main);
  return snapshotFor(preset, overrides, { escalate, sleep: { since: NOW.toISOString(), until: UNTIL, projectDir: ctx.project, maxContinues: 10, mainRow } });
};
const main = (snap: PolicySnapshot, tool_name: string, tool_input: unknown, more: HookInput = {}, now = NOW) =>
  decide({ tool_name, tool_input, cwd: ctx.project, ...more }, snap, nodePolicyFs, { HOME: ctx.home }, now);
const queued = (noun: string) =>
  `claude-manager sleep mode: the owner is asleep until ${AT}. ${noun} is owner-only tonight; do not retry. ` +
  `Add it under "Queued for the owner" in your sleep report (exact command and why), then continue with other work.`;

describe("decide while asleep: main row", () => {
  const cases: [Capability, string, () => unknown, string][] = [
    ["read", "Read", () => ({ file_path: `${ctx.project}/a.ts` }), "Reading files"],
    ["edit", "Edit", () => ({ file_path: `${ctx.project}/a.ts` }), "Editing files"],
    ["test", "Bash", () => ({ command: "bun test" }), "Running tests"],
    ["git", "Bash", () => ({ command: "git commit -m x" }), "Changing git history"],
    ["shell", "Bash", () => ({ command: "ls" }), ""],
    ["web", "WebFetch", () => ({ url: "https://example.invalid" }), "Web access"],
    ["agents", "Agent", () => ({ prompt: "x" }), "Managing agents"],
    ["mcp", "mcp__x__y", () => ({}), ""],
  ];
  for (const preset of ["strict", "balanced"] as const) {
    test(`${preset}: every capability follows the compiled sleep main row`, () => {
      write(`${ctx.project}/a.ts`);
      for (const [cap, tool, input, noun] of cases) {
        const snap = asleep(preset);
        const r = main(snap, tool, input());
        const cell = snap.sleep!.mainRow[cap];
        if (cell === "allow") expect([cap, r]).toMatchObject([cap, { decision: "allow", row: "main", cap, rule: `asleep:role:main.${cap}` }]);
        if (cell === "default") expect([cap, r]).toMatchObject([cap, { decision: "default", cap, rule: `role:main.${cap}`, reason: "" }]);
        if (cell === "ask") {
          expect([cap, r]).toEqual([cap, { decision: "deny", row: "main", cap, rule: `asleep:queued:role:main.${cap}`, reason: queued(noun) }]);
        }
      }
    });
  }
  test("test is never raised: it keeps the awake main cell in both presets", () => {
    for (const preset of ["strict", "balanced"] as const) {
      expect(SLEEP_MAIN_ROW[preset].test).toBeUndefined();
      expect(asleep(preset).sleep!.mainRow.test).toBe("default");
      expect(main(asleep(preset), "Bash", { command: "bun test" })).toMatchObject({ decision: "default", cap: "test", rule: "role:main.test" });
    }
  });
  test("an owner override on main wins over the sleep row (edit: deny stays deny)", () => {
    write(`${ctx.project}/a.ts`);
    const snap = asleep("balanced", false, { main: { edit: "deny" } });
    expect(snap.sleep!.mainRow.edit).toBe("deny");
    expect(snap.sleep!.mainRow.read).toBe("allow");
    expect(main(snap, "Edit", { file_path: `${ctx.project}/a.ts` })).toMatchObject({ decision: "deny", row: "main", cap: "edit" });
  });
  test("git is queued in strict and allowed in balanced", () => {
    expect(main(asleep("strict"), "Bash", { command: "git commit -m x" }).decision).toBe("deny");
    expect(main(asleep("balanced"), "Bash", { command: "git commit -m x" }).decision).toBe("allow");
  });
  test("owner-only push and `git -C . push` → queued deny", () => {
    for (const command of ["git push", "git -C . push", "npm publish"]) {
      expect([command, main(asleep(), "Bash", { command })]).toEqual([command, {
        decision: "deny", row: "main", cap: "push", rule: "asleep:queued:owner-only:push", reason: queued("Push"),
      }]);
    }
  });
  test("uncertain shell text → queued deny, never echoing the input", () => {
    const r = main(asleep(), "Bash", { command: "git commit -m zz-marker-{a,b}" });
    expect(r).toMatchObject({ decision: "deny", cap: "git", rule: "asleep:queued:owner-check-uncertain", reason: queued("Changing git history") });
    expect(r.reason).not.toContain("zz-marker");
  });
  test("secret → default (settings deny rules handle main)", () => {
    expect(main(asleep(), "Read", { file_path: `${ctx.project}/.env` })).toMatchObject({ decision: "default", rule: "secret", cap: null });
  });
  test("an edit outside the project is not allowed", () => {
    expect(main(asleep(), "Edit", { file_path: `${ctx.outside}/a.ts` })).toMatchObject({ decision: "default", rule: "outside-project" });
    expect(main(asleep(), "Edit", { file_path: `${ctx.project}/.git/config` })).toMatchObject({ decision: "default", rule: "outside-project" });
  });
  test("AskUserQuestion → deny on main and worker rows", () => {
    const reason = `The owner is asleep until ${AT}. Decide yourself, log the decision in your sleep report and continue.`;
    expect(main(asleep(), "AskUserQuestion", { questions: [] })).toMatchObject({ decision: "deny", row: "main", rule: "asleep:ask-user", reason });
    expect(main(asleep(), "AskUserQuestion", {}, { agent_id: "a1", agent_type: "coder" })).toMatchObject({ decision: "deny", row: "coder", rule: "asleep:ask-user" });
  });
});

describe("decide while asleep: unchanged outcomes", () => {
  const sample: [string, unknown, HookInput][] = [
    ["Edit", { file_path: "a.ts" }, {}], ["Bash", { command: "git push" }, {}], ["WebFetch", { url: "x" }, {}],
    ["Bash", { command: "ls" }, { agent_id: "a1", agent_type: "coder" }], ["AskUserQuestion", {}, {}],
  ];
  const awake = (snap: PolicySnapshot) => snapshotFor("balanced", {}, { escalate: snap.escalate });
  test("another project → awake behaviour", () => {
    for (const [tool, input, more] of sample) {
      const other = { cwd: ctx.outside, ...more };
      expect(main(asleep(), tool, input, other)).toEqual(main(awake(asleep()), tool, input, other));
    }
    expect(main(asleep(), "Bash", { command: "git push" }, { cwd: ctx.outside }).decision).toBe("ask");
  });
  test("a sibling directory sharing the prefix is another project", () => {
    const sibling = `${ctx.project}-two`;
    write(`${sibling}/x`);
    expect(main(asleep(), "Bash", { command: "git push" }, { cwd: sibling })).toMatchObject({ decision: "ask", rule: "owner-only:push" });
  });
  test("CLAUDE_PROJECT_DIR inside the project counts", () => {
    const r = decide({ tool_name: "Bash", tool_input: { command: "git push" }, cwd: ctx.outside }, asleep(), nodePolicyFs,
      { HOME: ctx.home, CLAUDE_PROJECT_DIR: ctx.project }, NOW);
    expect(r.rule).toBe("asleep:queued:owner-only:push");
  });
  test("a set CLAUDE_PROJECT_DIR wins over cwd; cwd is only the fallback", () => {
    const env = (dir?: string) => ({ HOME: ctx.home, ...(dir ? { CLAUDE_PROJECT_DIR: dir } : {}) });
    expect(sleepRoots({ cwd: ctx.project }, env(ctx.outside), nodePolicyFs)).toEqual([ctx.outside]);
    expect(sleepRoots({ cwd: ctx.project }, env(), nodePolicyFs)).toEqual([ctx.project]);
    const r = decide({ tool_name: "Bash", tool_input: { command: "git push" }, cwd: ctx.project }, asleep(), nodePolicyFs, env(ctx.outside), NOW);
    expect(r).toMatchObject({ decision: "ask", rule: "owner-only:push" });
  });
  test("after until → awake", () => {
    for (const [tool, input, more] of sample) expect(main(asleep(), tool, input, more, AFTER)).toEqual(main(awake(asleep()), tool, input, more, AFTER));
  });
  test("worker rows are unchanged (escalation on and off)", () => {
    for (const escalate of [false, true]) {
      const snap = asleep("balanced", escalate);
      for (const [tool, input] of [["Bash", { command: "ls" }], ["Bash", { command: "git push" }], ["Edit", { file_path: `${ctx.project}/a.ts` }]] as const) {
        const more = { agent_id: "a1", agent_type: "coder" };
        expect(main(snap, tool, input, more)).toEqual(main(awake(snap), tool, input, more));
      }
    }
  });
  test("applySleep is a no-op when awake", () => {
    const r = { decision: "ask" as const, row: "main", cap: "push" as const, rule: "owner-only:push", reason: "x" };
    expect(applySleep(r, { asleep: false, until: UNTIL, tool: "Bash" })).toBe(r);
  });
});

describe("asleepAt", () => {
  test("needs a window, a time before until and a root inside the project", () => {
    expect(asleepAt(asleep(), NOW, [ctx.project])).toBe(true);
    expect(asleepAt(asleep(), NOW, [`${ctx.project}/sub`])).toBe(true);
    expect(asleepAt(asleep(), AFTER, [ctx.project])).toBe(false);
    expect(asleepAt(asleep(), NOW, [ctx.outside])).toBe(false);
    expect(asleepAt(asleep(), NOW, [])).toBe(false);
    expect(asleepAt(snapshotFor("balanced"), NOW, [ctx.project])).toBe(false);
  });
});

describe("stopDecision", () => {
  const base: StopInput = {
    asleep: true, sessionOk: true, until: UNTIL, maxContinues: 3, count: 0, lastHash: null, message: "working", stopHookActive: false, permissionMode: "default",
  };
  test("blocks and increments while work remains", () => {
    const r = stopDecision(base);
    expect(r).toMatchObject({ decision: "block", nextCount: 1 });
    if (r.decision !== "block") throw new Error("expected block");
    expect(r.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(r.reason).toBe(
      `claude-manager sleep mode: the owner is asleep until ${AT} (continuation 1 of 3). Continue the remaining tasks. ` +
        `When everything is done, or the rest needs the owner, write your sleep report and end it with the line ${SLEEP_DONE_MARKER}.`,
    );
    expect(stopDecision({ ...base, count: 2, lastHash: "other", stopHookActive: true })).toMatchObject({ decision: "block", nextCount: 3 });
  });
  test("done / plan / idle / cap / off", () => {
    expect(stopDecision({ ...base, message: `Report\n${SLEEP_DONE_MARKER}\n` })).toEqual({ decision: "allow", rule: "sleep:done" });
    expect(stopDecision({ ...base, message: `mentions ${SLEEP_DONE_MARKER} inline` }).decision).toBe("block");
    expect(stopDecision({ ...base, permissionMode: "plan" })).toEqual({ decision: "allow", rule: "sleep:plan" });
    const first = stopDecision(base);
    const hash = first.decision === "block" ? first.hash : "";
    expect(stopDecision({ ...base, count: 1, lastHash: hash, stopHookActive: true })).toEqual({ decision: "allow", rule: "sleep:idle" });
    expect(stopDecision({ ...base, count: 1, lastHash: hash, stopHookActive: false }).decision).toBe("block");
    expect(stopDecision({ ...base, count: 3 })).toEqual({ decision: "allow", rule: "sleep:cap" });
    expect(stopDecision({ ...base, maxContinues: 0 })).toEqual({ decision: "allow", rule: "sleep:cap" });
    expect(stopDecision({ ...base, asleep: false })).toEqual({ decision: "allow", rule: "sleep:off" });
    expect(stopDecision({ ...base, sessionOk: false })).toEqual({ decision: "allow", rule: "sleep:off" });
  });
});

describe("parseUntil", () => {
  test("HH:MM is the next local occurrence, rolling past midnight", () => {
    expect(parseUntil("07:30", NOW)).toBe(UNTIL);
    expect(parseUntil("23:30", NOW)).toBe(new Date(2026, 10, 28, 23, 30).toISOString());
    expect(parseUntil("23:00", NOW)).toBe(new Date(2026, 10, 29, 23, 0).toISOString());
    expect(clockOf(parseUntil("6:05", NOW))).toBe("06:05");
  });
  test("an explicit zone", () => {
    const now = new Date("2026-11-28T20:00:00Z");
    expect(parseUntil("07:00", now, "UTC")).toBe("2026-11-29T07:00:00.000Z");
    expect(parseUntil("07:00", now, "Asia/Jakarta")).toBe("2026-11-29T00:00:00.000Z"); // 03:00 WIB now → 07:00 WIB same day
  });
  test("ISO and the default", () => {
    expect(parseUntil("2026-11-29T06:00:00Z", NOW)).toBe("2026-11-29T06:00:00.000Z");
    expect(parseUntil(undefined, NOW)).toBe(new Date(NOW.getTime() + 8 * 3_600_000).toISOString());
    expect(parseUntil("  ", NOW)).toBe(new Date(NOW.getTime() + 8 * 3_600_000).toISOString());
  });
  test("rejects junk", () => {
    for (const bad of ["25:00", "7:3", "tomorrow"]) expect(() => parseUntil(bad, NOW)).toThrow(/bad time/);
  });
});

describe("assertSleep", () => {
  const cfg = (extra: Record<string, unknown> = {}) => ({ since: NOW.toISOString(), until: UNTIL, projectDir: "/p", maxContinues: 10, ...extra });
  const min = (m: number) => new Date(NOW.getTime() + m * 60_000).toISOString();
  test("accepts the bounds", () => {
    expect(() => assertSleep(cfg(), NOW)).not.toThrow();
    expect(() => assertSleep(cfg({ until: min(11), maxContinues: 0 }), NOW)).not.toThrow();
    expect(() => assertSleep(cfg({ until: min(24 * 60), maxContinues: 50 }), NOW)).not.toThrow();
  });
  test("rejects out-of-range values", () => {
    expect(() => assertSleep(cfg({ until: min(10) }), NOW)).toThrow(/sleep.until/);
    expect(() => assertSleep(cfg({ until: min(-5) }), NOW)).toThrow(/sleep.until/);
    expect(() => assertSleep(cfg({ until: min(24 * 60 + 1) }), NOW)).toThrow(/sleep.until/);
    expect(() => assertSleep(cfg({ until: "nope" }), NOW)).toThrow(/sleep.until/);
    expect(() => assertSleep(cfg({ maxContinues: 51 }), NOW)).toThrow(/maxContinues/);
    expect(() => assertSleep(cfg({ maxContinues: -1 }), NOW)).toThrow(/maxContinues/);
    expect(() => assertSleep(cfg({ maxContinues: 1.5 }), NOW)).toThrow(/maxContinues/);
    expect(() => assertSleep(cfg({ projectDir: "rel/dir" }), NOW)).toThrow(/projectDir/);
    expect(() => assertSleep(null, NOW)).toThrow(/sleep/);
  });
});

describe("parseSleep and parseSnapshot", () => {
  test("missing → undefined; valid → the known fields", () => {
    expect(parseSleep(undefined)).toBeUndefined();
    const snap = asleep();
    expect(parseSnapshot(JSON.stringify(snapshotFor("balanced"))).sleep).toBeUndefined();
    expect(parseSnapshot(JSON.stringify(snap)).sleep).toEqual(snap.sleep!);
    expect(parseSleep({ ...snap.sleep, extra: 1 })).toEqual(snap.sleep!);
  });
  test("malformed → throws", () => {
    const good = asleep().sleep!;
    const bads: unknown[] = [
      null, "x", { ...good, until: "nope" }, { ...good, projectDir: "rel" }, { ...good, maxContinues: -1 },
      { ...good, mainRow: { ...good.mainRow, push: "maybe" } }, { ...good, mainRow: { read: "allow" } }, { ...good, mainRow: undefined },
    ];
    for (const bad of bads) expect(() => parseSleep(bad)).toThrow("policy snapshot: bad sleep");
    expect(() => parseSnapshot(JSON.stringify({ ...asleep(), sleep: { ...good, since: 5 } }))).toThrow("policy snapshot: bad sleep");
  });
});

describe("sleepContext", () => {
  test("asleep inside the project: owner-asleep guidance", () => {
    const text = sleepContext(asleep(), NOW, [ctx.project])!;
    expect(text).toContain(`the owner is asleep until ${AT}`);
    expect(text).toContain("Decide yourself");
    expect(text).toContain("reversible");
    expect(text).toContain('"Queued for the owner"');
    expect(text.endsWith(`end it with the line ${SLEEP_DONE_MARKER}.`)).toBe(true);
  });
  test("after until inside the project: ended notice", () => {
    expect(sleepContext(asleep(), AFTER, [ctx.project])).toBe(
      `Sleep mode ended at ${AT}. Tell the owner to run "claude-manager sleep off" to restore prompts.`,
    );
  });
  test("another project or no window → null", () => {
    expect(sleepContext(asleep(), NOW, [ctx.outside])).toBeNull();
    expect(sleepContext(asleep(), AFTER, [ctx.outside])).toBeNull();
    expect(sleepContext(snapshotFor("balanced"), NOW, [ctx.project])).toBeNull();
  });
});
