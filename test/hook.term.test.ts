import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { handleTerm, TERM_LINE_MAX_BYTES, termLedgerPath, termLine } from "../src/commands/hook.term.ts";
import { lifecycleHooks } from "../src/install/lifecycle.hooks.ts";
import { termSettings, TERM_NOTIFY_MATCHER } from "../src/install/term.hooks.ts";
import { hookGroup } from "../src/policy/policy.hook.ts";
import { hookEnv } from "./hook.fixture.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const MID = "aaaaaaaa-0000-4000-8000-0000000000aa"; // test-only
const ENV = { CLAUDE_MANAGER_HOST_SESSION: MID };
const CLI = join(resolve(import.meta.dir, ".."), "src", "cli.ts");
const lines = () => (existsSync(termLedgerPath(MID)) ? readFileSync(termLedgerPath(MID), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
const SECRET = "probe-text-must-not-leak"; // test-only

describe("term ledger lines", () => {
  test("each event maps to its shape; notify keeps only notification_type", () => {
    handleTerm({ hook_event_name: "SubagentStart", agent_id: "a1", agent_type: "coder", transcript_path: "/parent.jsonl", prompt: SECRET }, ENV);
    handleTerm({ hook_event_name: "SubagentStop", agent_id: "a1", agent_type: "coder", agent_transcript_path: "/p/subagents/agent-a1.jsonl", last_assistant_message: SECRET }, ENV);
    handleTerm({ hook_event_name: "UserPromptSubmit", prompt: SECRET }, ENV);
    handleTerm({ hook_event_name: "Stop", last_assistant_message: SECRET }, ENV);
    handleTerm({ hook_event_name: "Notification", notification_type: "permission_prompt", message: SECRET }, ENV);
    const got = lines();
    expect(got.map(({ ts, ...rest }) => (expect(typeof ts).toBe("string"), rest))).toEqual([
      { ev: "subagent_start", agent_id: "a1", agent_type: "coder" },
      { ev: "subagent_stop", agent_id: "a1", agent_type: "coder", transcript: "/p/subagents/agent-a1.jsonl" },
      { ev: "prompt" },
      { ev: "stop" },
      { ev: "notify", kind: "permission_prompt" },
    ]);
    expect(readFileSync(termLedgerPath(MID), "utf8")).not.toContain(SECRET);
  });

  test("the internal SubagentStop with an empty agent_type is dropped; other events are ignored", () => {
    handleTerm({ hook_event_name: "SubagentStop", agent_id: "x9", agent_type: "" }, ENV);
    handleTerm({ hook_event_name: "PreToolUse", tool_name: "Bash" }, ENV);
    expect(lines()).toEqual([]);
  });

  test("lines stay under 512 B: long or unsafe fields are omitted", () => {
    const line = termLine({ hook_event_name: "SubagentStop", agent_id: "a".repeat(400), agent_type: "t".repeat(400), agent_transcript_path: `/${"p".repeat(1000)}` });
    expect(line).toBeNull(); // the over-long agent_type reads as empty
    const long = termLine({ hook_event_name: "SubagentStop", agent_id: "a".repeat(64), agent_type: "t".repeat(64), agent_transcript_path: `/${"p".repeat(255)}` })!;
    expect(long.transcript).toHaveLength(256);
    expect(Buffer.byteLength(`${JSON.stringify(long)}\n`)).toBeLessThanOrEqual(TERM_LINE_MAX_BYTES);
    expect(termLine({ hook_event_name: "SubagentStop", agent_id: "a1", agent_type: "c", agent_transcript_path: `/${"p".repeat(256)}` })).not.toHaveProperty("transcript");
  });

  test("nothing without the host session env; an invalid id throws", () => {
    handleTerm({ hook_event_name: "Stop" }, {});
    expect(lines()).toEqual([]);
    expect(() => handleTerm({ hook_event_name: "Stop" }, { CLAUDE_MANAGER_HOST_SESSION: "../x" })).toThrow("invalid");
  });

  test("file 0600, dir 0700", () => {
    handleTerm({ hook_event_name: "Stop" }, ENV);
    expect(statSync(termLedgerPath(MID)).mode & 0o777).toBe(0o600);
    expect(statSync(dirname(termLedgerPath(MID))).mode & 0o777).toBe(0o700);
  });

  test("the CLI fails open: bad stdin prints nothing and exits 0", async () => {
    const e = hookEnv(false);
    try {
      const proc = Bun.spawn(["bun", CLI, "hook", "term"], { env: { ...e.env, ...ENV }, stdin: new Blob(["{not json"]), stdout: "pipe", stderr: "pipe" });
      const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
      expect({ out, code }).toEqual({ out: "", code: 0 });
      expect(err).toContain("hook term: failed");
      const ok = Bun.spawn(["bun", CLI, "hook", "term"], { env: { ...e.env, ...ENV }, stdin: new Blob([JSON.stringify({ hook_event_name: "Stop" })]), stdout: "pipe" });
      expect([await new Response(ok.stdout).text(), await ok.exited]).toEqual(["", 0]);
      expect(readFileSync(join(e.app, "host", "term", `${MID}.jsonl`), "utf8")).toContain('"ev":"stop"');
    } finally {
      e.cleanup();
    }
  });
});

describe("termSettings", () => {
  const exec = process.execPath; // bun: the dev command, allowed by useTempHome's opt-in env

  test("every group is present; Notification has the prompt matcher; relay only when enabled", () => {
    const s = termSettings(exec, "manager");
    for (const ev of ["PreToolUse", "SessionStart", "PreCompact", "Stop", "SessionEnd", "SubagentStart", "SubagentStop", "UserPromptSubmit", "Notification"]) {
      expect([ev, s.hooks[ev]?.length ?? 0]).not.toEqual([ev, 0]);
    }
    expect(s.hooks.Notification![0]!.matcher).toBe(TERM_NOTIFY_MATCHER);
    expect(s.hooks.SubagentStart![0]!.hooks[0]!.args!.slice(-2)).toEqual(["hook", "term"]);
    expect(s.hooks.PermissionRequest).toBeUndefined();
    const r = termSettings(exec, "manager", { permissionRelay: true, approvalTimeoutMin: 5 });
    const relay = r.hooks.PermissionRequest![0]!.hooks[0]!;
    expect(relay.args!.slice(-4)).toEqual(["hook", "permission-request", "--timeout-min", "5"]);
    expect(relay.timeout).toBeGreaterThan(5 * 60 + 60);
  });

  test("policy and lifecycle groups are identical to the installed ones (Claude Code dedupes them)", () => {
    const s = termSettings(exec, "manager");
    expect(s.hooks.PreToolUse![0]).toEqual(hookGroup(exec));
    for (const h of lifecycleHooks(exec, "manager")) expect(s.hooks[h.event]).toContainEqual(h.group);
    expect(s.hooks.Stop).toHaveLength(2); // lifecycle stop + term stop, distinct args
  });
});
