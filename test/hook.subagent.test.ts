import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beatSessions, readBeats } from "../src/policy/heartbeat.ts";
import { hookEnv, runHookProc } from "./hook.fixture.ts";

const CLI = ["bun", join(import.meta.dir, "../src/cli.ts")];

describe("hook subagent-beat / subagent-stop / pre-tool-use beats (CLI)", () => {
  let e: ReturnType<typeof hookEnv>;
  afterEach(() => e.cleanup());
  const run = async (event: string, stdin: object, env: Record<string, string> = {}) => {
    const proc = Bun.spawn([...CLI, "hook", event], { env: { ...e.env, ...env }, stdin: new Blob([JSON.stringify(stdin)]), stdout: "pipe", stderr: "pipe" });
    const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
    return { stdout, stderr, code };
  };
  const beatsIn = (key: string) => {
    process.env.CLAUDE_MANAGER_HOME = e.app;
    return readBeats(key);
  };

  test("subagent-beat writes the start beat and exits 0 at once, also under the host env", async () => {
    e = hookEnv();
    const t0 = performance.now();
    const r = await run("subagent-beat", { session_id: "s1", agent_id: "a1", agent_type: "coder" }, { CLAUDE_MANAGER_HOST_SESSION: "h1" });
    expect(r.code).toBe(0);
    expect(performance.now() - t0).toBeLessThan(5000);
    expect(beatsIn("h1").get("a1")?.ev).toBe("start");
  });

  test("every beat carries cwd (capped at 200 chars), so beatSessions finds it whichever beat is newest", async () => {
    e = hookEnv();
    const long = `/${"d".repeat(300)}`;
    await run("subagent-beat", { session_id: "s1", agent_id: "a1", agent_type: "coder", cwd: e.project });
    await run("subagent-stop", { session_id: "s1", agent_id: "a1", agent_type: "coder", cwd: long });
    expect(beatsIn("s1").get("a1")?.cwd).toBe(long.slice(0, 200));
    await runHookProc(CLI, e.env, JSON.stringify({ session_id: "s2", agent_id: "a2", agent_type: "coder", tool_name: "Read", tool_input: { file_path: join(e.project, "a.ts") }, cwd: e.project }));
    expect(beatSessions(60_000).find((s) => s.key === "s2")?.cwd).toBe(e.project);
    expect(beatSessions(60_000).find((s) => s.key === "s1")?.cwd).toBe(long.slice(0, 200));
  });


  test("subagent-stop writes a stop beat; the internal empty-type agent is ignored", async () => {
    e = hookEnv();
    expect((await run("subagent-stop", { session_id: "s1", agent_id: "a1", agent_type: "coder" })).code).toBe(0);
    expect((await run("subagent-stop", { session_id: "s1", agent_id: "x9", agent_type: "" })).code).toBe(0);
    const beats = beatsIn("s1");
    expect(beats.get("a1")?.ev).toBe("stop");
    expect(beats.has("x9")).toBe(false);
  });

  test("a typeless worker (empty agent_type) that started or worked still gets its stop beat", async () => {
    e = hookEnv();
    await run("subagent-beat", { session_id: "s1", agent_id: "t1", agent_type: "" });
    await run("subagent-stop", { session_id: "s1", agent_id: "t1", agent_type: "" });
    expect(beatsIn("s1").get("t1")).toMatchObject({ ev: "stop", type: "worker" });
    await runHookProc(CLI, e.env, JSON.stringify({ session_id: "s1", agent_id: "t2", tool_name: "Read", tool_input: { file_path: join(e.project, "a.ts") }, cwd: e.project }));
    await run("subagent-stop", { session_id: "s1", agent_id: "t2" });
    expect(beatsIn("s1").get("t2")).toMatchObject({ ev: "stop", type: "worker" });
  });

  test("a worker's pre-tool-use writes a tool beat even when the call is denied", async () => {
    e = hookEnv();
    const stdin = JSON.stringify({ session_id: "s1", agent_id: "a1", agent_type: "coder", tool_name: "Read", tool_input: { file_path: join(e.project, ".env") }, cwd: e.project });
    const r = await runHookProc(CLI, e.env, stdin);
    expect(JSON.parse(r.stdout).hookSpecificOutput.permissionDecision).toBe("deny");
    expect(beatsIn("s1").get("a1")).toMatchObject({ ev: "tool", tool: "Read", type: "coder", cwd: e.project });
  });

  test("a beat that can't be written costs one stderr line, never the decision", async () => {
    e = hookEnv();
    writeFileSync(join(e.app, "heartbeat"), "not a dir");
    const stdin = JSON.stringify({ session_id: "s1", agent_id: "a1", agent_type: "coder", tool_name: "Edit", tool_input: { file_path: join(e.project, "a.ts") }, cwd: e.project });
    const r = await runHookProc(CLI, e.env, stdin);
    expect(JSON.parse(r.stdout).hookSpecificOutput.permissionDecision).toBe("allow");
    expect(r.stderr).toContain("heartbeat skipped");
  });

  test("main session: the context nudge rides on the output, and is skipped on deny", async () => {
    e = hookEnv(true, { matrix: { main: { secrets: "deny" } } });
    const t = join(e.root, "t.jsonl");
    const usage = { input_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 130_000 };
    const line = JSON.stringify({ type: "assistant", message: { model: "claude-sonnet-4-5", usage } });
    writeFileSync(t, `${JSON.stringify({ type: "user", pad: "x".repeat(300_000) })}\n${line}\n`);
    const main = (tool_input: object, tool_name = "Read") => JSON.stringify({ session_id: "s1", tool_name, tool_input, cwd: e.project, transcript_path: t });
    const denied = JSON.parse((await runHookProc(CLI, e.env, main({ file_path: join(e.project, ".env") }))).stdout).hookSpecificOutput;
    expect(denied.permissionDecision).toBe("deny");
    expect(denied.additionalContext).toBeUndefined();
    const out = JSON.parse((await runHookProc(CLI, e.env, main({ file_path: join(e.project, "a.ts") }, "Edit"))).stdout).hookSpecificOutput;
    expect(out).toEqual({ hookEventName: "PreToolUse", additionalContext: expect.stringMatching(/^Context is at ~65% \(130k of 200k\)\./) });
    expect(JSON.parse(readFileSync(join(e.app, "heartbeat", "s1", "_context.json"), "utf8")).band).toBe(60);
    expect((await runHookProc(CLI, e.env, main({ file_path: join(e.project, "a.ts") }, "Edit"))).stdout).toBe(""); // once per band
  });
});
