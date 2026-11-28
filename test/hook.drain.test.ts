import { describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { DRAIN_PAUSE_REASON, DRAIN_RULE, DRAIN_STOP_REASON, drainResult, workersFilePath } from "../src/policy/policy.drain.ts";
import { hookEnv, runHookProc } from "./hook.fixture.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const MID = "aaaaaaaa-0000-4000-8000-0000000000bb"; // test-only
const CLI = ["bun", join(resolve(import.meta.dir, ".."), "src", "cli.ts")];
const call = (extra: Record<string, unknown> = {}) => ({ session_id: MID, tool_name: "Bash", tool_input: { command: "ls" }, ...extra });

function writeWorkers(app: string | null, body: unknown) {
  const path = app ? join(app, "host", "workers", `${MID}.json`) : workersFilePath(MID);
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, typeof body === "string" ? body : JSON.stringify(body));
}

describe("drainResult", () => {
  test("denies a drained agent_id with the stop or pause text; others and main pass", () => {
    writeWorkers(null, { unsafe: [], drain: [{ id: "a-stop", why: "stop" }, { id: "a-pause", why: "pause" }] });
    expect(drainResult(call({ agent_id: "a-stop" }), {})).toEqual({ decision: "deny", row: "unknown", cap: null, rule: DRAIN_RULE, reason: DRAIN_STOP_REASON });
    expect(drainResult(call({ agent_id: "a-pause" }), {})?.reason).toBe(DRAIN_PAUSE_REASON);
    expect(drainResult(call({ agent_id: "a-other" }), {})).toBeNull();
    expect(drainResult(call(), {})).toBeNull(); // main session: never drained
  });

  test("the host session env picks the manager file over session_id", () => {
    writeWorkers(null, { unsafe: [], drain: [{ id: "a1", why: "stop" }] });
    expect(drainResult(call({ session_id: "other", agent_id: "a1" }), { CLAUDE_MANAGER_HOST_SESSION: MID })?.rule).toBe(DRAIN_RULE);
    expect(drainResult(call({ session_id: "other", agent_id: "a1" }), {})).toBeNull();
  });

  test("missing, corrupt or drain-less files fail open", () => {
    expect(drainResult(call({ agent_id: "a1" }), {})).toBeNull();
    writeWorkers(null, "{broken");
    expect(drainResult(call({ agent_id: "a1" }), {})).toBeNull();
    writeWorkers(null, { unsafe: ["a1"] });
    expect(drainResult(call({ agent_id: "a1" }), {})).toBeNull();
    expect(drainResult(call({ session_id: "../x", agent_id: "a1" }), {})).toBeNull();
  });

  test("stays light: 1000 checks of a missing file and of a present one", () => {
    const t0 = performance.now();
    for (let i = 0; i < 1000; i++) drainResult(call({ agent_id: "a1" }), {});
    writeWorkers(null, { unsafe: [], drain: [{ id: "a1", why: "stop" }] });
    for (let i = 0; i < 1000; i++) drainResult(call({ agent_id: "a1" }), {});
    const perCall = (performance.now() - t0) / 2000;
    console.log(`drain check: ${(perCall * 1000).toFixed(1)}us per call`);
    expect(perCall).toBeLessThan(1); // ms; the compiled-binary budget is in hook.perf.test.ts
  });
});

describe("hook pre-tool-use with the drain and no snapshot", () => {
  test("a drained worker is denied even with no policy snapshot; main gets no decision and no error line", async () => {
    const e = hookEnv(false);
    try {
      writeWorkers(e.app, { unsafe: [], drain: [{ id: "w1", why: "stop" }] });
      const env = { ...e.env, CLAUDE_MANAGER_HOST_SESSION: MID };
      const r = await runHookProc(CLI, env, JSON.stringify(call({ agent_id: "w1", agent_type: "coder" })));
      expect(JSON.parse(r.stdout).hookSpecificOutput).toEqual({ hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: DRAIN_STOP_REASON });
      expect(e.auditLines().map((l) => JSON.parse(l).rule)).toEqual([DRAIN_RULE]);
      const main = await runHookProc(CLI, env, JSON.stringify(call()));
      expect({ out: main.stdout, err: main.stderr, code: main.code }).toEqual({ out: "", err: "", code: 0 });
      expect(e.auditLines()).toHaveLength(1); // noise fix: no hook-error:snapshot line for a host child
    } finally {
      e.cleanup();
    }
  });

  test("outside a host child a missing snapshot is still a hook-error:snapshot", async () => {
    const e = hookEnv(false);
    try {
      const r = await runHookProc(CLI, e.env, JSON.stringify(call()));
      expect(r.stdout).toBe("");
      expect(e.auditLines().map((l) => JSON.parse(l).rule)).toEqual(["hook-error:snapshot"]);
    } finally {
      e.cleanup();
    }
  });
});
