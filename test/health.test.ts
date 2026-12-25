import { test, expect, describe } from "bun:test";
import { health, orphansWarning, stateCorruptWarning, versionBelow, type HealthContext } from "../src/host/health.ts";
import { CONTEXT_CHECKPOINT_PCT } from "../src/host/host.brain.ts";
import type { ManagerRecord } from "../src/host/host.types.ts";

const NOW = Date.parse("2026-11-28T12:00:00Z");
const DAY = 86_400_000;
const rec = (over: Partial<ManagerRecord> = {}): ManagerRecord => ({
  id: "s1", cwd: "/p", projectKey: "-p", brainKey: "-p", agent: "manager", mode: "chat", pinned: true, status: "waiting", transcriptPath: "/t.jsonl",
  createdAt: "2026-11-01T00:00:00Z", lastEventAt: null, pid: null, exit: null, restarts: [], ...over,
});
const ctx = (over: Partial<HealthContext> = {}): HealthContext => ({
  now: NOW, transcriptExists: true, vaultCopy: true, cleanupPeriodDays: 30, transcriptMtimeMs: NOW - DAY, contextPct: 10,
  resumeBroken: false, brainFailure: null, claudeVersion: "2.1.400",
  managedBlocking: [], crashMaxResumes: 3, ...over,
});
const exit = (reason: NonNullable<ManagerRecord["exit"]>["reason"], detail?: string) => ({ code: 1, signal: null, at: "2026-11-28T11:00:00Z", reason, detail });
const codes = (w: ReturnType<typeof health>) => w.map((x) => x.code);

describe("health", () => {
  test("healthy manager has no warnings", () => {
    expect(health(rec(), ctx())).toEqual([]);
  });
  test("transcript missing with vault copy restores from vault", () => {
    const [w] = health(rec(), ctx({ transcriptExists: false }));
    expect(w?.code).toBe("session-missing");
    expect(w?.primaryAction).toEqual({ label: "Restore from vault and continue", verb: "recover", args: { how: "vault" } });
  });
  test("transcript missing without vault copy starts a new manager from the brain", () => {
    const [w] = health(rec(), ctx({ transcriptExists: false, vaultCopy: false }));
    expect(w?.code).toBe("session-missing-no-vault");
    expect(w?.severity).toBe("error");
    expect(w?.primaryAction).toEqual({ label: "Start a new manager with the project brain", verb: "recover", args: { how: "brain" } });
  });
  test("a resume with no conversation offers Restore when a vault copy exists, else a new manager", () => {
    const [w] = health(rec({ exit: exit("missing-transcript") }), ctx());
    expect(w?.code).toBe("missing-transcript");
    expect(w?.primaryAction).toEqual({ label: "Restore from vault and continue", verb: "recover", args: { how: "vault" } });
    expect(health(rec({ exit: exit("missing-transcript") }), ctx({ vaultCopy: false }))[0]?.primaryAction.args).toEqual({ how: "brain" });
  });
  test("a host restart mid-turn offers a resume with the note", () => {
    const [w] = health(rec({ exit: exit("host-restart") }), ctx());
    expect(w?.code).toBe("host-restart");
    expect(w?.primaryAction.args).toEqual({ how: "resume", note: true });
    expect([w?.message, w?.primaryAction.label]).toEqual(["Cut off by a restart in the middle of the work.", "Resume"]);
  });
  test("a manager that never found its transcript is not reported missing", () => {
    expect(health(rec({ transcriptPath: null }), ctx({ transcriptExists: false }))).toEqual([]);
  });
  test("transcript near cleanup age is info with Continue", () => {
    const [w] = health(rec(), ctx({ transcriptMtimeMs: NOW - 26 * DAY }));
    expect(w?.code).toBe("transcript-aging");
    expect(w?.severity).toBe("info");
    expect(w?.message).toContain("Saved in vault");
    expect(w?.primaryAction.label).toBe("Continue manager");
    expect(health(rec(), ctx({ transcriptMtimeMs: NOW - 24 * DAY }))).toEqual([]);
  });
  test("session broken", () => {
    const [w] = health(rec(), ctx({ resumeBroken: true }));
    expect(w?.code).toBe("session-broken");
    expect(w?.primaryAction).toEqual({ label: "Start a new manager with the project brain", verb: "recover", args: { how: "brain" } });
  });
  test("crash loop offers Resume", () => {
    const [w] = health(rec({ exit: exit("crash-loop") }), ctx());
    expect(w?.code).toBe("crash-loop");
    expect(w?.primaryAction).toEqual({ label: "Resume", verb: "recover", args: { how: "resume" } });
  });
  test("unsafe crash offers Resume and tell it what happened", () => {
    const [w] = health(rec({ exit: exit("crash-unsafe") }), ctx());
    expect(w?.code).toBe("crash-unsafe");
    expect(w?.primaryAction).toEqual({ label: "Resume and tell it what happened", verb: "recover", args: { how: "resume", note: true } });
  });
  test("a pending automatic resume shows the countdown and Resume now", () => {
    const pending = rec({ exit: exit("crash"), restarts: ["2026-11-28T11:59:00Z"], resumeAt: new Date(NOW + 59_500).toISOString() });
    expect(health(pending, ctx())).toEqual([{
      code: "crash-resuming", severity: "warn", message: "Resuming after crash in 60 s · 1/3", facts: { secs: 60, tries: 1, max: 3 },
      primaryAction: { label: "Resume now", verb: "recover", args: { how: "resume" } },
    }]);
    expect(health({ ...pending, exit: exit("crash-loop") }, ctx())[0]?.code).toBe("crash-loop");
  });
  test("plain crash and startup failure", () => {
    expect(health(rec({ exit: exit("crash") }), ctx())[0]?.primaryAction.label).toBe("Resume");
    const [w] = health(rec({ exit: exit("startup-failed", "auth failed") }), ctx());
    expect(w?.message).toContain("auth failed");
    expect(w?.primaryAction.label).toBe("Retry");
  });
  test("a session running in the background offers Copy to a new manager through the continue verb", () => {
    const [w] = health(rec({ exit: exit("bg-session") }), ctx());
    expect(w).toMatchObject({ code: "bg-session", message: "This session is running in the background in another claude process." });
    expect(w?.primaryAction).toEqual({ label: "Copy to a new manager", verb: "continue", args: { sessionId: "s1", mode: "fork" } });
  });
  test("host-level warnings offer Dismiss with their own code", () => {
    expect(stateCorruptWarning("state.json.corrupt-x")).toEqual({
      code: "state-corrupt", severity: "warn", message: "State file was corrupt; saved as state.json.corrupt-x", facts: { file: "state.json.corrupt-x" },
      primaryAction: { label: "Dismiss", verb: "health.dismiss", args: { code: "state-corrupt" } },
    });
    expect(orphansWarning(2).primaryAction.args).toEqual({ code: "orphans-stopped" });
  });
  test("owner exit raises nothing", () => {
    expect(health(rec({ exit: exit("owner") }), ctx())).toEqual([]);
  });
  test("a filling context raises nothing: the host checkpoints by itself", () => {
    expect(CONTEXT_CHECKPOINT_PCT).toBe(80);
    expect(health(rec(), ctx({ contextPct: 99 }))).toEqual([]);
  });
  test("brain failing says it in plain words, keeps the cause as a fact, and offers Retry", () => {
    const [w] = health(rec(), ctx({ brainFailure: "brain summarizer failed: timed out after 120000 ms" }));
    expect(w?.message).toBe("Project memory isn't saved yet. It is tried again by itself.");
    expect(w?.facts).toEqual({ why: "brain summarizer failed: timed out after 120000 ms", kind: "timeout" });
    expect(w?.primaryAction.label).toBe("Retry");
  });
  test("brain failing names a limit or a sign-in, only for the model run's own error", () => {
    const say = (brainFailure: string) => health(rec(), ctx({ brainFailure }))[0]?.message;
    expect(say("brain summarizer failed: API Error: 429 rate limit")).toContain("usage limit");
    expect(say("brain summarizer failed: 401 authentication_error")).toContain("sign in");
    expect(say("brain checkpoint -p: write failed: EACCES: permission denied")).not.toContain("sign in");
  });
  test("claude version below minimum", () => {
    const [w] = health(rec(), ctx({ claudeVersion: "2.0.9" }));
    expect(w?.code).toBe("claude-outdated");
    expect(w?.severity).toBe("error"); // known-breaking (tested-versions table); slightly below the floor is only a warning
    expect(w?.primaryAction.label).toBe("Update Claude Code");
    expect(health(rec(), ctx({ claudeVersion: null }))).toEqual([]);
  });
  test("managed settings blocking", () => {
    const [w] = health(rec(), ctx({ managedBlocking: ["hooks", "permissions"] }));
    expect(w?.code).toBe("managed-blocking");
    expect(w?.primaryAction.args).toEqual({ keys: ["hooks", "permissions"] });
  });
  test("every warning has exactly one non-empty primary action", () => {
    const all = health(rec({ exit: exit("crash-loop") }), ctx({
      transcriptExists: false, resumeBroken: true, contextPct: 90, brainFailure: "x", claudeVersion: "1.0.0", managedBlocking: ["a"],
    }));
    expect(codes(all).length).toBe(6);
    for (const w of all) {
      expect(w.primaryAction.label).not.toBe("");
      expect(w.primaryAction.verb).not.toBe("");
    }
  });
});

describe("versionBelow", () => {
  test("compares numerically per part", () => {
    expect(versionBelow("2.1.9", "2.1.10")).toBe(true);
    expect(versionBelow("2.1.10", "2.1.9")).toBe(false);
    expect(versionBelow("2.1", "2.1.0")).toBe(false);
    expect(versionBelow("2.1.100", "2.1.100")).toBe(false);
  });
});
