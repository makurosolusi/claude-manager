import { describe, expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import { join } from "node:path";

const FAKE = join(import.meta.dir, "fixtures", "fake-claude.ts");
const FIXTURES = join(import.meta.dir, "fixtures", "stream-json");
type Msg = Record<string, any>;

/** Drives the fake like the host drives `claude`: NDJSON in, NDJSON out, one line at a time. */
function spawnFake(fixture: string, args: string[] = [], env: Record<string, string> = {}) {
  const proc = Bun.spawn(["bun", FAKE, ...args], {
    env: { PATH: process.env.PATH ?? "", FAKE_CLAUDE_FIXTURE: fixture, ...env },
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
  });
  const lines: Msg[] = [];
  let notify = null as (() => void) | null;
  const drained = (async () => {
    let buf = "";
    const dec = new TextDecoder();
    for await (const chunk of proc.stdout) {
      buf += dec.decode(chunk);
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        lines.push(JSON.parse(buf.slice(0, i)));
        buf = buf.slice(i + 1);
        notify?.();
      }
    }
  })();
  const waitFor = async (pred: (m: Msg) => boolean, ms = 5000): Promise<Msg> => {
    const deadline = Date.now() + ms;
    for (;;) {
      const hit = lines.find(pred);
      if (hit) return hit;
      if (Date.now() > deadline) throw new Error(`fake-claude ${fixture}: no matching line within ${ms} ms; got ${lines.map((l) => l.type).join(",")}`);
      await Promise.race([new Promise<void>((r) => (notify = r)), Bun.sleep(50)]);
    }
  };
  const send = (m: Msg) => {
    proc.stdin.write(JSON.stringify(m) + "\n");
    proc.stdin.flush();
  };
  const user = (text: string, uuid: string) => send({ type: "user", message: { role: "user", content: text }, parent_tool_use_id: null, uuid });
  const answer = (requestId: string, response: Msg) =>
    send({ type: "control_response", response: { subtype: "success", request_id: requestId, response } });
  const stderr = () => new Response(proc.stderr).text();
  /** Exit code, after every stdout line has been parsed. */
  const exit = async () => {
    const code = await proc.exited;
    await drained;
    return code;
  };
  return { proc, lines, waitFor, send, user, answer, stderr, exit };
}

const SID = "11111111-2222-4333-8444-555555555555"; // test-only
const isResult = (m: Msg) => m.type === "result";

describe("fixtures", () => {
  test("every fixture line is JSON and contains no absolute user paths", async () => {
    const files = readdirSync(FIXTURES).filter((f) => f.endsWith(".jsonl"));
    expect(files.sort()).toEqual(["ask-user", "compact", "crash", "interrupt", "max-budget", "multi-turn", "permission-allow", "permission-deny", "queue-turns", "resume-missing", "set-model-error", "set-model-ok", "set-model-silent", "team-delegate", "worker-tasks"].map((n) => `${n}.jsonl`));
    for (const f of files) {
      const text = await Bun.file(join(FIXTURES, f)).text();
      expect(text).not.toMatch(/\/Users\/|apiKeySource|email/);
      for (const line of text.trim().split("\n")) expect(() => JSON.parse(line)).not.toThrow();
    }
  });
});

describe("fake-claude", () => {
  test("multi-turn: one process, init per turn, deltas, replayed uuid, cost on each result, alive after", async () => {
    const f = spawnFake("multi-turn", ["--session-id", SID]);
    expect(f.lines).toHaveLength(0); // nothing before the first user message, like the real CLI
    f.user("the codeword is PELICAN", "u-1");
    const r1 = await f.waitFor(isResult);
    f.user("what is the codeword?", "u-2");
    const r2 = await f.waitFor((m) => isResult(m) && m.user_message_uuid === "u-2");
    const init = f.lines.find((m) => m.type === "system" && m.subtype === "init")!;
    expect(init.session_id).toBe(SID);
    expect(init.capabilities).toContain("interrupt_receipt_v1");
    expect(f.lines.filter((m) => m.subtype === "init")).toHaveLength(2);
    expect(f.lines.some((m) => m.type === "stream_event" && m.event?.delta?.type === "text_delta")).toBe(true);
    expect(f.lines.find((m) => m.type === "user" && m.isReplay)!.uuid).toBe("u-1");
    expect(r1.user_message_uuid).toBe("u-1");
    expect(typeof r1.total_cost_usd).toBe("number");
    expect(r2.result).toBe("PELICAN");
    expect(f.proc.exitCode).toBeNull();
    f.proc.stdin.end();
    expect(await f.exit()).toBe(0); // idle stdin close = clean exit
  });

  test("interrupt: waits for the control_request, echoes its id, ends with result", async () => {
    const f = spawnFake("interrupt");
    f.user("run sleep 60", "u-1");
    await f.waitFor((m) => m.type === "assistant");
    await Bun.sleep(100);
    expect(f.lines.some(isResult)).toBe(false);
    f.send({ type: "control_request", request_id: "i1", request: { subtype: "interrupt" } });
    const cr = await f.waitFor((m) => m.type === "control_response");
    expect(cr.response).toEqual({ subtype: "success", request_id: "i1", response: { still_queued: [] } });
    expect((await f.waitFor(isResult)).subtype).toBe("error_during_execution");
    expect(f.proc.exitCode).toBeNull();
    f.proc.stdin.end();
    expect(await f.exit()).toBe(0);
  });

  test("permission-allow: blocks on can_use_tool until allowed, then runs the tool", async () => {
    const f = spawnFake("permission-allow");
    f.user("run git status", "u-1");
    const req = await f.waitFor((m) => m.type === "control_request");
    expect(req.request.subtype).toBe("can_use_tool");
    expect(req.request.tool_name).toBe("Bash");
    // real 2.1.332 extras (PLAN/13 F5): display_name, description, permission_suggestions
    expect(req.request.permission_suggestions[0]).toMatchObject({ type: "addRules", behavior: "allow", destination: "localSettings" });
    await Bun.sleep(100);
    expect(f.lines.some(isResult)).toBe(false);
    f.answer(req.request_id, { behavior: "allow", updatedInput: req.request.input });
    expect((await f.waitFor(isResult)).subtype).toBe("success");
    f.proc.stdin.end();
    expect(await f.exit()).toBe(0);
  });

  test("permission-deny: a deny continues the turn; an allow there is rejected with exit 2", async () => {
    const ok = spawnFake("permission-deny");
    ok.user("run git status", "u-1");
    const req = await ok.waitFor((m) => m.type === "control_request");
    ok.answer(req.request_id, { behavior: "deny", message: "no" });
    expect((await ok.waitFor(isResult)).permission_denials).toHaveLength(1);
    ok.proc.stdin.end();
    expect(await ok.exit()).toBe(0);

    const bad = spawnFake("permission-deny");
    bad.user("run git status", "u-1");
    const req2 = await bad.waitFor((m) => m.type === "control_request");
    bad.answer(req2.request_id, { behavior: "allow", updatedInput: {} });
    expect(await bad.exit()).toBe(2);
    expect(await bad.stderr()).toContain("expected deny for p1, got allow");
  });

  test("ask-user: AskUserQuestion arrives as can_use_tool and accepts updatedInput answers", async () => {
    const f = spawnFake("ask-user");
    f.user("ask me which color", "u-1");
    const req = await f.waitFor((m) => m.type === "control_request");
    expect(req.request.tool_name).toBe("AskUserQuestion");
    expect(req.request.input.questions[0].header).toBe("Color");
    f.answer(req.request_id, { behavior: "allow", updatedInput: { ...req.request.input, answers: { "Which color?": "Blue" } } });
    expect((await f.waitFor(isResult)).result).toBe("Blue it is.");
    f.proc.stdin.end();
    await f.exit();
  });

  test("compact (real 2.1.332 capture): /compact ends with compact_boundary, a synthetic summary and a paired result", async () => {
    const f = spawnFake("compact");
    f.user("Reply with only: ok", "u-1");
    const r1 = await f.waitFor((m) => isResult(m) && m.user_message_uuid === "u-1");
    expect(Object.values(r1.modelUsage).map((m: any) => m.contextWindow)).toEqual([1_000_000]);
    f.user("/compact", "u-2");
    const r2 = await f.waitFor((m) => isResult(m) && m.user_message_uuid === "u-2");
    const boundary = f.lines.find((m) => m.subtype === "compact_boundary")!;
    expect(boundary.compact_metadata).toMatchObject({ trigger: "manual", pre_tokens: expect.any(Number), post_tokens: expect.any(Number) });
    expect(f.lines.some((m) => m.type === "user" && m.isSynthetic === true && m.isReplay === false)).toBe(true);
    expect(f.lines.filter((m) => m.subtype === "init")).toHaveLength(2); // init repeats after the compaction
    expect(r2).toMatchObject({ subtype: "success", num_turns: 0, result: "", local_command: "compact" });
    expect(r2.terminal_reason).toBeUndefined();
    expect(r2.total_cost_usd).toBeGreaterThan(r1.total_cost_usd); // cumulative per process
    f.proc.stdin.end();
    expect(await f.exit()).toBe(0);
  });

  test("resume-missing: one error result, exit 1, stable stderr naming the session", async () => {
    const f = spawnFake("resume-missing", ["--resume", SID]);
    expect(await f.exit()).toBe(1);
    const r = f.lines.find(isResult)!;
    expect(r.subtype).toBe("error_during_execution");
    expect(r.errors).toEqual([`No conversation found with session ID: ${SID}`]);
    expect(await f.stderr()).toBe(`No conversation found with session ID: ${SID}\n`);
  });

  test("crash: exits 1 mid-turn without a result", async () => {
    const f = spawnFake("crash");
    f.user("write a long essay", "u-1");
    expect(await f.exit()).toBe(1);
    expect(f.lines.some(isResult)).toBe(false);
    expect(f.lines.some((m) => m.type === "stream_event")).toBe(true);
  });

  test("FAKE_CLAUDE_CRASH_AFTER cue exits 1 after N printed lines", async () => {
    const f = spawnFake("multi-turn", [], { FAKE_CLAUDE_CRASH_AFTER: "3" });
    f.user("hi", "u-1");
    expect(await f.exit()).toBe(1);
    expect(f.lines).toHaveLength(3);
    expect(await f.stderr()).toContain("crash after 3 lines");
  });

  test("stdin closed mid-turn (waiting on an approval) exits 1", async () => {
    const f = spawnFake("permission-allow");
    f.user("run git status", "u-1");
    await f.waitFor((m) => m.type === "control_request");
    f.proc.stdin.end();
    expect(await f.exit()).toBe(1);
  });

  test("set_model is acked by default; a fixture that waits for it answers (or stays silent) itself", async () => {
    const f = spawnFake("multi-turn");
    f.send({ type: "control_request", request_id: "sm1", request: { subtype: "set_model", model: "haiku" } });
    const ack = await f.waitFor((m) => m.type === "control_response");
    expect(ack.response).toEqual({ subtype: "success", request_id: "sm1", response: { model: "haiku" } });
    f.user("hi", "u-1"); // the replay still runs after the ack
    await f.waitFor(isResult);
    f.proc.stdin.end();
    expect(await f.exit()).toBe(0);

    const quiet = spawnFake("set-model-silent");
    quiet.send({ type: "control_request", request_id: "sm2", request: { subtype: "set_model", model: "haiku" } });
    await Bun.sleep(300);
    expect(quiet.lines.some((m) => m.type === "control_response")).toBe(false);
    quiet.proc.stdin.end();
    await quiet.exit();
  });

  test("a missing fixture fails loudly", async () => {
    const f = spawnFake("does-not-exist");
    expect(await f.exit()).toBe(64);
    expect(await f.stderr()).toContain("fixture not found");
  });
});
