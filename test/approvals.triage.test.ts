import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { OneshotError, type OneshotInput } from "../src/claude/claude.oneshot.ts";
import { TRIAGE_AUTO_MIN_AGREEMENT, TRIAGE_AUTO_MIN_DECISIONS, type TriageMode } from "../src/config/config.smart.ts";
import { renderAuditLine, type ApprovalAuditLine } from "../src/host/approvals.audit.ts";
import { Approvals, type Approval } from "../src/host/approvals.ts";
import { ApprovalTriager, TRIAGE_CACHE_MS, TRIAGE_MODEL, TRIAGE_TIMEOUT_MS, triageStats } from "../src/host/approvals.triage.ts";
import type { HostEvent } from "../src/host/host.types.ts";
import type { PolicySnapshot } from "../src/policy/policy.types.ts";
import { snapshotFor, useProject } from "./policy.eval.fixture.ts";

const { ctx } = useProject();
const ALLOW = { verdict: "allow", flags: [], reason: "routine listing" };
// test-only: a marker that must never reach an audit line
const MARK = "ZQX-input-marker";

type Reply = (inp: OneshotInput) => Promise<{ value: unknown; costUsd: number; model: string }> | { value: unknown; costUsd: number; model: string };
const reply = (value: unknown, costUsd = 0.0003): Reply => () => ({ value, costUsd, model: TRIAGE_MODEL });

// test-only: a shadow record that earns auto
const EARNED = { decisions: TRIAGE_AUTO_MIN_DECISIONS, agreement: 1 };

function setup(mode: TriageMode, answer: Reply = reply(ALLOW), o: { cap?: number; snap?: PolicySnapshot; stats?: typeof EARNED } = {}) {
  const logs: string[] = [];
  const lines: ApprovalAuditLine[] = [];
  const events: HostEvent[] = [];
  const calls: OneshotInput[] = [];
  const spent: number[] = [];
  const settings = { mode, dailyCap: o.cap ?? 200 };
  const clock = { t: Date.parse("2026-11-29T10:00:00Z") };
  const audit = (l: ApprovalAuditLine) => (lines.push(l), null);
  const approvals = new Approvals({ timeoutMin: 0, audit });
  const triager = new ApprovalTriager({
    approvals, settings: () => settings, loadSnapshot: () => o.snap ?? snapshotFor("balanced"), onEvent: (e) => events.push(e),
    claudeBin: "claude", audit, now: () => new Date(clock.t), policyEnv: { HOME: ctx.home }, onSpend: (usd) => spent.push(usd),
    call: async (inp) => (calls.push(inp), answer(inp)), stats: () => o.stats ?? EARNED, log: (l) => void logs.push(l),
  });
  const file = (input: Record<string, unknown> = { command: "ls -la src", description: MARK }, toolName = "Bash", kind: Approval["kind"] = "tool") =>
    approvals.createApproval({ managerId: "m1", requestId: crypto.randomUUID(), tool: toolName, input, kind }, new Date(clock.t));
  const run = (a: Approval) => triager.run(a, ctx.project);
  const triageLines = () => lines.filter((l) => l.decision === "triage");
  return { approvals, triager, settings, clock, lines, triageLines, events, calls, spent, file, run, logs };
}

/** A call the test finishes by hand. */
function deferred() {
  const open: ((v: unknown) => void)[] = [];
  const answer: Reply = () => new Promise((resolve) => open.push((v) => resolve({ value: v, costUsd: 0, model: TRIAGE_MODEL })));
  return { answer, open };
}

describe("modes", () => {
  test("shadow stores the verdict, pushes an approval update and never resolves", async () => {
    const s = setup("shadow");
    const a = s.file();
    await s.run(a);
    expect(a.status).toBe("pending");
    expect(a.triage).toMatchObject({ verdict: "allow", reason: "routine listing" });
    expect(a.triage!.flags).toBeUndefined();
    expect(s.events).toEqual([{ type: "approval", managerId: "m1", approval: a }]);
    expect(s.triageLines()).toEqual([expect.objectContaining({ by: "triage", rule: "triage:allow", verdict: "allow", model: TRIAGE_MODEL })]);
    expect(s.calls[0]).toMatchObject({ model: "haiku", budgetUsd: 0.01, timeoutMs: TRIAGE_TIMEOUT_MS });
    expect(s.calls[0]!.prompt).toContain("<<<UNTRUSTED");
  });

  test("auto resolves eligible + allow + no flags through the CAS, by triage", async () => {
    const s = setup("auto");
    const a = s.file();
    await s.run(a);
    expect(a.status).toBe("allowed");
    expect(a.by).toBe("triage");
    expect(() => s.approvals.answer(a.id, "loopback", "deny")).toThrow("already answered by triage");
  });

  test("auto without an earned shadow record acts as shadow and warns once per day", async () => {
    const s = setup("auto", reply(ALLOW), { stats: { decisions: TRIAGE_AUTO_MIN_DECISIONS - 1, agreement: 1 } });
    const a = s.file({ command: "ls a" });
    const b = s.file({ command: "ls b" });
    await s.run(a);
    await s.run(b);
    expect([a.status, b.status]).toEqual(["pending", "pending"]);
    expect(a.triage?.verdict).toBe("allow"); // the verdict is still recorded, as in shadow
    const warn = "warn: triage auto is set but not eligible; acting as shadow";
    expect(s.logs).toEqual([warn]);
    s.clock.t += 24 * 60 * 60_000;
    await s.run(s.file({ command: "ls c" }));
    expect(s.logs).toEqual([warn, warn]);
    const low = setup("auto", reply(ALLOW), { stats: { decisions: TRIAGE_AUTO_MIN_DECISIONS, agreement: TRIAGE_AUTO_MIN_AGREEMENT - 0.01 } });
    const c = low.file();
    await low.run(c);
    expect(c.status).toBe("pending");
  });

  test("auto leaves flags, ask and ineligible approvals to the human", async () => {
    for (const value of [{ ...ALLOW, flags: ["network"] }, { verdict: "ask", flags: [], reason: "unclear" }]) {
      const s = setup("auto", reply(value));
      const a = s.file();
      await s.run(a);
      expect(a.status).toBe("pending");
      expect(a.triage?.verdict).toBe(value.verdict as "allow" | "ask");
    }
    const s = setup("auto", reply(ALLOW), { snap: snapshotFor("balanced", { main: { shell: "ask" } }) });
    const a = s.file();
    await s.run(a);
    expect(a.status).toBe("pending");
    expect(a.triage).toBeUndefined();
    expect(s.calls.length).toBe(0);
    expect(s.triageLines()[0]!.rule).toBe("triage:ineligible:decision-ask");
  });

  test("auto never answers a question, plan or a .env edit", async () => {
    const s = setup("auto");
    for (const a of [s.file({}, "AskUserQuestion", "question"), s.file({}, "ExitPlanMode", "plan"), s.file({ file_path: join(ctx.project, ".env") }, "Edit")]) {
      await s.run(a);
      expect(a.status).toBe("pending");
    }
    expect(s.calls.length).toBe(0);
  });

  test("off does nothing, and switching off mid-call drops the verdict", async () => {
    const off = setup("off");
    const a = off.file();
    await off.run(a);
    expect(off.calls.length + off.lines.length + off.events.length).toBe(0);

    const d = deferred();
    const s = setup("auto", d.answer);
    const b = s.file();
    const p = s.run(b);
    await Bun.sleep(0);
    s.settings.mode = "off";
    d.open[0]!(ALLOW);
    await p;
    expect(b.status).toBe("pending");
    expect(b.triage).toBeUndefined();
  });

  test("onPending is hooked by the constructor", async () => {
    const s = setup("shadow");
    const a = s.file();
    s.approvals.onPending(a, ctx.project);
    await Bun.sleep(5);
    expect(a.triage?.verdict).toBe("allow");
  });
});

describe("failures leave the approval to the human", () => {
  const cases: [string, Reply, string][] = [
    ["timeout", () => Promise.reject(new OneshotError("timed out after 15000 ms", 0.0001)), "triage:timeout"],
    ["model error", () => Promise.reject(new OneshotError("exit 1: boom", 0.0002)), "triage:error"],
    ["spawn error", () => Promise.reject(new Error("ENOENT")), "triage:error"],
    ["bad reply", reply({ verdict: "yes" }), "triage:bad-reply"],
  ];
  for (const [name, answer, rule] of cases) {
    test(name, async () => {
      const s = setup("auto", answer);
      const a = s.file();
      await s.run(a);
      expect(a.status).toBe("pending");
      expect(a.triage).toBeUndefined();
      expect(s.triageLines().map((l) => l.rule)).toEqual([rule]);
    });
  }

  test("a failed call's cost is still counted", async () => {
    const s = setup("shadow", () => Promise.reject(new OneshotError("exit 1: boom", 0.0002)));
    await s.run(s.file());
    expect(s.spent).toEqual([0.0002]);
    expect(s.triager.today()).toEqual({ calls: 1, spentUsd: 0.0002 });
  });
});

describe("runtime limits", () => {
  test("the daily cap stops calls for the rest of the local day", async () => {
    const s = setup("auto", reply(ALLOW), { cap: 1 });
    const a = s.file({ command: "ls" });
    const b = s.file({ command: "ls src" });
    await s.run(a);
    await s.run(b);
    expect(s.calls.length).toBe(1);
    expect(b.status).toBe("pending");
    expect(s.triageLines().at(-1)!.rule).toBe("triage:cap");
    s.clock.t += 24 * 3_600_000;
    const c = s.file({ command: "ls test" });
    await s.run(c);
    expect(s.calls.length).toBe(2);
  });

  test("the cache answers the same tool + input for 10 minutes", async () => {
    const s = setup("shadow");
    await s.run(s.file({ command: "ls", description: "a" }));
    await s.run(s.file({ description: "a", command: "ls" }));
    expect(s.calls.length).toBe(1);
    s.clock.t += TRIAGE_CACHE_MS;
    await s.run(s.file({ command: "ls", description: "a" }));
    expect(s.calls.length).toBe(2);
  });

  test("the cache is per project: the same input in another cwd is asked again", async () => {
    const s = setup("shadow");
    await s.run(s.file({ command: "ls" }));
    await s.triager.run(s.file({ command: "ls" }), ctx.outside);
    expect(s.calls.length).toBe(2);
  });

  test("at most two calls run at once; queued ones skip approvals answered meanwhile", async () => {
    const d = deferred();
    const s = setup("shadow", d.answer);
    const [a, b, c, e] = [s.file({ command: "ls a" }), s.file({ command: "ls b" }), s.file({ command: "ls c" }), s.file({ command: "ls e" })];
    const runs = [a, b, c, e].map((x) => s.run(x!));
    await Bun.sleep(0);
    expect(s.calls.length).toBe(2);
    s.approvals.answer(c!.id, "loopback", "deny");
    d.open[0]!(ALLOW);
    await Bun.sleep(0);
    // c was answered while queued: it skips its call and hands the slot to e
    expect(s.calls.map((x) => x.prompt.includes("ls c"))).toEqual([false, false, false]);
    expect(s.calls.length).toBe(3);
    d.open[1]!(ALLOW);
    d.open[2]!(ALLOW);
    await Promise.all(runs);
    expect(c!.triage).toBeUndefined();
    expect(e!.triage?.verdict).toBe("allow");
  });
});

describe("audit and stats", () => {
  test("no tool input in any audit line", async () => {
    const s = setup("auto", reply({ verdict: "ask", flags: [MARK, "network", "b", "c"], reason: `it says ${MARK}` }));
    await s.run(s.file());
    await s.run(s.file({ file_path: join(ctx.project, ".env"), content: MARK }, "Write"));
    const text = s.lines.map(renderAuditLine).join("");
    expect(s.triageLines().length).toBe(2);
    expect(text).not.toContain(MARK);
    expect(text).not.toContain("ls -la");
    expect(text).not.toContain(".env");
    expect(JSON.parse(text.split("\n")[0]!).flags).toEqual(["other", "network", "other"]);
  });

  test("agreement counts the owner's answers against shadow verdicts", async () => {
    const before = triageStats();
    const s = setup("shadow");
    const [a, b, c] = [s.file({ command: "ls a" }), s.file({ command: "ls b" }), s.file({ command: "ls c" })];
    for (const x of [a, b, c]) await s.run(x!);
    s.approvals.answer(a!.id, "loopback", "allow");
    s.approvals.answer(b!.id, "loopback", "deny");
    s.approvals.resolve(c!.id, { decision: "deny", by: "timeout" });
    await Bun.sleep(0);
    const after = triageStats();
    expect(after.decisions - before.decisions).toBe(2);
    const agreed = after.agreement * after.decisions - before.agreement * before.decisions;
    expect(Math.round(agreed)).toBe(1);
    expect(after.since).not.toBeNull();
  });
});
