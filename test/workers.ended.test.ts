import { describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ENDED_TAIL_BYTES, endFinishedWorkers, transcriptEnded } from "../src/host/workers.ended.ts";
import { WorkerRegistry } from "../src/host/workers.registry.ts";
import { agentCall, BG, MID, result, T0 } from "./workers.registry.fixture.ts";
import { useTempHome } from "./test.home.ts";

const home = useTempHome();
const main = () => join(home.home, "proj", `${MID}.jsonl`);
const dir = () => join(home.home, "proj", MID, "subagents");

// The line shapes of a real Claude Code 2.1.345 subagent transcript: attachments and api-request lines trail the last message.
const asst = (stop: string | null, content: object[]) => JSON.stringify({ type: "assistant", isSidechain: true, message: { role: "assistant", stop_reason: stop, content } });
const user = JSON.stringify({ type: "user", isSidechain: true, message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "ok" }] } });
const noise = [JSON.stringify({ type: "attachment", attachment: { type: "deferred_tools_record" } }), JSON.stringify({ type: "api-request", id: "x" })];
const FINAL = [user, asst("end_turn", [{ type: "text", text: "done" }]), ...noise];
const WORKING = [asst("tool_use", [{ type: "tool_use", id: "t1", name: "Bash", input: {} }]), ...noise];

function put(agentId: string, lines: string[]): string {
  mkdirSync(dir(), { recursive: true });
  const p = join(dir(), `agent-${agentId}.jsonl`);
  writeFileSync(p, `${lines.join("\n")}\n`);
  return p;
}

function setup() {
  const running: unknown[] = [];
  const logs: string[] = [];
  const r = new WorkerRegistry({ managerId: MID, now: () => T0, transcriptOf: () => main(), writeUnsafe: () => {}, writeRunning: (_p, d) => void running.push(d), log: (l) => void logs.push(l) });
  return { r, running, logs };
}
const ids = (d: unknown) => ((d as { running: { id: string }[] } | null)?.running ?? []).map((x) => x.id);

describe("transcriptEnded", () => {
  test("a final assistant message ends it, trailing attachment and api-request lines notwithstanding", async () => {
    expect(await transcriptEnded(put("a1", FINAL))).toBe(true);
  });
  test("a tool call, a tool result after it, or a revival user line keeps it working", async () => {
    expect(await transcriptEnded(put("a2", WORKING))).toBe(false);
    expect(await transcriptEnded(put("a3", [...FINAL, user, ...noise]))).toBe(false);
  });
  test("a half-written last line, no file and a huge line are not an end", async () => {
    mkdirSync(dir(), { recursive: true });
    const p = join(dir(), "agent-a5.jsonl");
    writeFileSync(p, `${FINAL[1]}\n{"type":"assistant","message":{"stop_reas`);
    expect(await transcriptEnded(p)).toBe(true); // the unfinished line is ignored, the one before it decides
    expect(await transcriptEnded(join(dir(), "agent-none.jsonl"))).toBe(false);
    expect(await transcriptEnded(put("a6", [asst("end_turn", [{ type: "text", text: "x".repeat(ENDED_TAIL_BYTES) }])]))).toBe(false);
  });
});

describe("endFinishedWorkers", () => {
  test("a sync worker whose end event was missed leaves running and drops out of running.json", async () => {
    const { r, running } = setup();
    r.onEvent(agentCall("c1", { subagent_type: "coder", description: "d", prompt: "p" }));
    r.onEvent({ type: "worker", parentToolUseId: "c1", agentId: "s1", kind: "assistant" });
    put("s1", FINAL);
    expect(ids(running.at(-1))).toEqual(["c1"]);
    expect(await endFinishedWorkers(r, () => {})).toBe(1);
    expect(r.list()[0]).toMatchObject({ status: "completed", by: "host" });
    expect(r.list()[0]!.endedAt).toBeDefined();
    expect(running.at(-1)).toBeNull();
  });

  test("a background worker (launch receipt only) leaves running once its transcript ends", async () => {
    const { r, running } = setup();
    r.onEvent(agentCall("c2", BG));
    r.onEvent(result("c2", "Async agent launched successfully.\nagentId: b1"));
    put("b1", FINAL);
    expect(r.list()[0]!.status).toBe("running");
    expect(await endFinishedWorkers(r, () => {})).toBe(1);
    expect(r.list()[0]!.status).toBe("completed");
    expect(running.at(-1)).toBeNull();
  });

  test("a worker still working stays running and listed; one with no transcript yet too", async () => {
    const { r, running } = setup();
    r.onEvent(agentCall("c3", BG));
    r.onEvent(result("c3", "Async agent launched successfully.\nagentId: w1"));
    r.onEvent(agentCall("c4", BG));
    r.onEvent(result("c4", "Async agent launched successfully.\nagentId: w2"));
    put("w1", WORKING);
    expect(await endFinishedWorkers(r, () => {})).toBe(0);
    expect(r.list().map((w) => w.status)).toEqual(["running", "running"]);
    expect(ids(running.at(-1))).toEqual(["c3", "c4"]);
  });

  test("a failing read is logged and leaves the worker running", async () => {
    const { r, logs } = setup();
    r.onEvent(agentCall("c5", BG));
    r.onEvent(result("c5", "Async agent launched successfully.\nagentId: e1"));
    mkdirSync(join(dir(), "agent-e1.jsonl"), { recursive: true }); // a directory where the file should be
    expect(await endFinishedWorkers(r, (l) => logs.push(l))).toBe(0);
    expect(r.list()[0]!.status).toBe("running");
    expect(logs.join("\n")).toContain("worker end check failed");
  });
});
