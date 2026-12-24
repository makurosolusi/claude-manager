import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { hookEnv, makeSnapshot } from "./hook.fixture.ts";
import { expectMode } from "./test.platform.ts";

const CLI = join(import.meta.dir, "../src/cli.ts");
const SINCE = "2026-11-28T01:00:00.000Z";
const STAMP = "2026-11-28T01-00-00Z";
const MARKER = "SLEEP-REPORT: DONE";
const HOUR = 3_600_000;

let e: ReturnType<typeof hookEnv>;
afterEach(() => e.cleanup());

// test-only: hand-written sleep window; mainRow is the strict sleep row shape.
function setup(opts: { untilMs?: number; max?: number; projectDir?: string; protect?: string } = {}) {
  e = hookEnv();
  const mainRow = { read: "allow", edit: "allow", test: "allow", git: "ask", shell: "default", web: "ask", agents: "allow", mcp: "default", push: "ask" };
  const sleep = { since: SINCE, until: new Date(Date.now() + (opts.untilMs ?? 2 * HOUR)).toISOString(), projectDir: opts.projectDir ?? e.project, maxContinues: opts.max ?? 3, mainRow };
  writeFileSync(join(e.app, "policy.compiled.json"), JSON.stringify({ ...makeSnapshot(), ...(opts.protect ? { protect: opts.protect } : {}), sleep }));
  return sleep;
}

async function call(stdin: string) {
  const proc = Bun.spawn(["bun", CLI, "hook", "sleep"], { env: e.env, stdin: new Blob([stdin]), stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  return { stdout, stderr, code };
}
const ev = (hook_event_name: string, extra: Record<string, unknown> = {}) =>
  JSON.stringify({ hook_event_name, session_id: "sess-1", cwd: e.project, permission_mode: "default", ...extra });
const stopEv = (msg: string, extra: Record<string, unknown> = {}) => ev("Stop", { last_assistant_message: msg, ...extra });
const reportDir = () => join(e.app, "sleep", STAMP);

describe("hook sleep: AskUserQuestion", () => {
  test("denied while asleep, audited without text", async () => {
    setup();
    const r = await call(ev("PreToolUse", { tool_name: "AskUserQuestion", tool_input: { question: "secret question" } }));
    const o = JSON.parse(r.stdout).hookSpecificOutput;
    expect(o.hookEventName).toBe("PreToolUse");
    expect(o.permissionDecision).toBe("deny");
    expect(o.permissionDecisionReason).toMatch(/^The owner is asleep until \d\d:\d\d\. Decide yourself, log the decision in your sleep report and continue\.$/);
    const [line] = e.auditLines();
    expect(JSON.parse(line!)).toMatchObject({ tool: "PreToolUse", decision: "deny", rule: "asleep:ask-user" });
    expect(line).not.toContain("secret question");
  });

  test("denied with protection off too: nobody is there to answer", async () => {
    setup({ protect: "off" });
    const r = await call(ev("PreToolUse", { tool_name: "AskUserQuestion" }));
    expect(JSON.parse(r.stdout).hookSpecificOutput.permissionDecision).toBe("deny");
  });

  test("nothing when awake or in another project", async () => {
    setup({ untilMs: -HOUR });
    expect((await call(ev("PreToolUse", { tool_name: "AskUserQuestion" }))).stdout).toBe("");
    setup({ projectDir: "/nonexistent-other-project" });
    expect((await call(ev("PreToolUse", { tool_name: "AskUserQuestion" }))).stdout).toBe("");
    expect((await call(ev("PreToolUse", { tool_name: "Edit" }))).stdout).toBe("");
    expect(e.auditLines()).toEqual([]);
  });
});

describe("hook sleep: SessionStart and UserPromptSubmit", () => {
  test.each(["SessionStart", "UserPromptSubmit"])("%s: asleep context, ended text, else nothing", async (event) => {
    setup();
    const asleep = JSON.parse((await call(ev(event))).stdout).hookSpecificOutput;
    expect(asleep.hookEventName).toBe(event);
    expect(asleep.additionalContext).toContain("the owner is asleep until");
    expect(asleep.additionalContext.length).toBeLessThanOrEqual(10_000);
    setup({ untilMs: -HOUR });
    expect(JSON.parse((await call(ev(event))).stdout).hookSpecificOutput.additionalContext).toContain("Sleep mode ended at");
    setup({ projectDir: "/nonexistent-other-project" });
    expect((await call(ev(event))).stdout).toBe("");
    expect(e.auditLines()).toEqual([]);
  });
});

describe("hook sleep: Stop", () => {
  test("blocks exactly maxContinues times, then allows with sleep:cap", async () => {
    setup({ max: 2 });
    for (const n of [1, 2]) {
      const r = await call(stopEv(`progress ${n}`));
      const o = JSON.parse(r.stdout);
      expect(o.decision).toBe("block");
      expect(o.reason).toContain(`continuation ${n} of 2`);
      expect(o.reason).toContain(MARKER);
    }
    expect((await call(stopEv("progress 3"))).stdout).toBe("");
    const rules = e.auditLines().map((l) => JSON.parse(l).rule);
    expect(rules).toEqual(["sleep:continue", "sleep:continue", "sleep:cap"]);
  });

  test("done marker allows at once", async () => {
    setup();
    const r = await call(stopEv(`all finished\n${MARKER}`));
    expect(r.stdout).toBe("");
    expect(JSON.parse(e.auditLines()[0]!)).toMatchObject({ tool: "Stop", decision: "allow", rule: "sleep:done" });
  });

  test("idle repeat with stop_hook_active is allowed", async () => {
    setup();
    expect(JSON.parse((await call(stopEv("same"))).stdout).decision).toBe("block");
    expect((await call(stopEv("same", { stop_hook_active: true }))).stdout).toBe("");
    expect(JSON.parse(e.auditLines()[1]!).rule).toBe("sleep:idle");
  });

  test("plan mode is allowed", async () => {
    setup();
    expect((await call(stopEv("planning", { permission_mode: "plan" }))).stdout).toBe("");
    expect(JSON.parse(e.auditLines()[0]!).rule).toBe("sleep:plan");
  });

  test("report accumulates messages with mode 0600", async () => {
    setup();
    await call(stopEv("first message"));
    await call(stopEv("second message"));
    const file = join(reportDir(), "sess-1.md");
    const text = readFileSync(file, "utf8");
    expect(text).toContain("first message");
    expect(text).toContain("second message");
    expectMode(file, 0o600);
  });

  test("the report holds no task markers", async () => {
    setup();
    await call(stopEv("## [T-3] Login\n[T-4] done"));
    const text = readFileSync(join(reportDir(), "sess-1.md"), "utf8");
    expect(text).toContain("## Login\ndone");
    expect(text).not.toContain("[T-");
  });

  test("bad session_id writes no file and prints nothing", async () => {
    setup();
    const r = await call(stopEv("hello", { session_id: "../evil" }));
    expect(r).toEqual({ stdout: "", stderr: "", code: 0 });
    expect(existsSync(join(e.app, "sleep"))).toBe(false);
  });

  test("worker agent_id produces nothing", async () => {
    setup();
    const r = await call(stopEv("worker done", { agent_id: "a-1", agent_type: "coder" }));
    expect(r.stdout).toBe("");
    expect(existsSync(join(e.app, "sleep"))).toBe(false);
  });

  test("awake: no report, no output", async () => {
    setup({ untilMs: -HOUR });
    expect((await call(stopEv("late"))).stdout).toBe("");
    expect(existsSync(join(e.app, "sleep"))).toBe(false);
  });

  test("audit lines never contain message text", async () => {
    setup();
    await call(stopEv("TOP-SECRET-MESSAGE-BODY"));
    await call(stopEv(`TOP-SECRET-MESSAGE-BODY\n${MARKER}`));
    expect(e.auditLines().length).toBe(2);
    expect(readFileSync(join(e.app, "policy-audit.jsonl"), "utf8")).not.toContain("TOP-SECRET");
    expect(readdirSync(reportDir()).sort()).toEqual(["sess-1.md", "sess-1.state.json"]);
  });
});

describe("hook sleep: fail-open", () => {
  test("garbage stdin: empty output, exit 0, one stderr line, no input echoed", async () => {
    setup();
    const r = await call("{not json");
    expect(r.stdout).toBe("");
    expect(r.code).toBe(0);
    expect(r.stderr.split("\n").filter(Boolean)).toHaveLength(1);
    expect(r.stderr).not.toContain("not json");
    expect(JSON.parse(e.auditLines()[0]!)).toMatchObject({ decision: "error", rule: "hook-error:parse" });
  });

  test("unknown event: nothing", async () => {
    setup();
    expect((await call(ev("Notification"))).stdout).toBe("");
  });
});

test("import graph of hook sleep excludes sqlite and the config store", async () => {
  e = hookEnv();
  const res = await Bun.build({ entrypoints: [join(import.meta.dir, "../src/commands/hook.sleep.ts")], target: "bun" });
  expect(res.success).toBe(true);
  const code = await res.outputs[0]!.text();
  for (const heavy of ["bun:sqlite", "react-dom", "commands.registry", "Bun.serve", "config.store"]) expect(code).not.toContain(heavy);
});
