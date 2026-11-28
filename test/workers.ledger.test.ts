import { describe, expect, test } from "bun:test";
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { HandlerContext } from "../src/host/host.socket.ts";
import { workersHandlers } from "../src/host/workers.control.ts";
import { TerminalWorkers, termLedgerPath, type LedgerLine } from "../src/host/workers.ledger.ts";
import { workersUnsafePath, type WorkersFile } from "../src/host/workers.unsafe.ts";
import { useTempHome } from "./test.home.ts";

const MID = "11111111-2222-4333-8444-555555555555"; // test-only
const TS = "2026-11-28T10:00:00.000Z"; // test-only
const home = useTempHome();

function setup() {
  const ledger = join(home.home, "ledger.jsonl");
  writeFileSync(ledger, "");
  const main = join(home.home, "proj", `${MID}.jsonl`);
  const files: (WorkersFile | null)[] = [];
  const w = new TerminalWorkers({ managerId: MID, ledgerPath: ledger, transcriptOf: (id) => (id === MID ? main : null), writeFile: (_id, f) => void files.push(f) });
  const add = (...lines: LedgerLine[]) => appendFileSync(ledger, lines.map((l) => `${JSON.stringify(l)}\n`).join(""));
  return { w, add, files, ledger, subagents: join(home.home, "proj", MID, "subagents") };
}

const start = (id: string, type = "coder"): LedgerLine => ({ ts: TS, ev: "subagent_start", agent_id: id, agent_type: type });
const stop = (id: string, o: Partial<LedgerLine> = {}): LedgerLine => ({ ts: TS, ev: "subagent_stop", agent_id: id, agent_type: "coder", ...o });

describe("TerminalWorkers", () => {
  test("a start lists the worker running; a stop completes it; other events are ignored", () => {
    const s = setup();
    s.add(start("ag1"), { ts: TS, ev: "prompt" }, { ts: TS, ev: "notify", kind: "permission_prompt" });
    expect(s.w.list()).toEqual([{
      taskId: "ag1", agentId: "ag1", type: "coder", description: "", status: "running", by: null, startedAt: TS, lastTool: null, unsafe: false, transcriptPath: null,
    }]);
    s.add(stop("ag1"));
    expect(s.w.find("ag1")?.status).toBe("completed");
  });

  test("stop via drain: stopping until its SubagentStop, then stopped; pause ends paused", () => {
    const s = setup();
    s.add(start("ag1"), start("ag2"));
    expect(s.w.markControlled("ag1", "stopping", "owner")).toBe(true);
    s.w.markControlled("ag2", "stopping", "owner", "paused");
    expect(s.files.at(-1)).toEqual({ unsafe: [], drain: [{ id: "ag1", why: "stop" }, { id: "ag2", why: "pause" }] });
    expect(s.w.find("ag1")).toMatchObject({ status: "stopping", by: "owner" });
    s.add(stop("ag1"), stop("ag2"));
    expect(s.w.list().map((w) => [w.status, w.by])).toEqual([["stopped", "owner"], ["paused", "owner"]]);
    expect(s.files.at(-1)).toEqual({ unsafe: [] });
    expect(s.w.markControlled("nope", "stopping", "owner")).toBe(false);
  });

  test("the internal empty-type SubagentStop with no start is ignored, and an empty-type stop never ends a worker", () => {
    const s = setup();
    s.add(start("ag1"), stop("internal1", { agent_type: "" }), stop("ag1", { agent_type: "" }));
    expect(s.w.list()).toMatchObject([{ taskId: "ag1", status: "running" }]);
  });

  test("a new start of an ended worker (SendMessage revival) reopens it running", () => {
    const s = setup();
    s.add(start("ag1"));
    s.w.markControlled("ag1", "stopping", "owner", "paused");
    s.add(stop("ag1"));
    expect(s.w.find("ag1")?.status).toBe("paused");
    s.add(start("ag1"));
    expect(s.w.find("ag1")?.status).toBe("running");
  });

  test("brief = the first user line of the subagent transcript; the stop's transcript path wins", () => {
    const s = setup();
    s.add(start("ag1"));
    expect(s.w.brief("ag1")).toBeNull(); // no transcript yet
    mkdirSync(s.subagents, { recursive: true });
    const sub = join(s.subagents, "agent-ag1.jsonl");
    writeFileSync(sub, [
      JSON.stringify({ type: "user", message: { role: "user", content: "Build the parser." } }),
      JSON.stringify({ type: "user", message: { role: "user", content: [{ type: "text", text: "later" }] } }),
    ].join("\n"));
    expect(s.w.find("ag1")?.transcriptPath).toBe(sub);
    expect(s.w.brief("ag1")).toEqual({ type: "coder", description: "", prompt: "Build the parser." });
    const other = join(home.home, "other.jsonl");
    writeFileSync(other, `{"partial\n${JSON.stringify({ type: "user", message: { content: [{ type: "text", text: "From the stop." }] } })}\n`);
    s.add(stop("ag1", { transcript: other }));
    expect(s.w.brief("ag1")?.prompt).toBe("From the stop.");
    expect(s.w.find("ag1")?.transcriptPath).toBe(other);
  });

  test("a line still being written waits; a malformed line is skipped with a log", () => {
    const s = setup();
    const logs: string[] = [];
    const w = new TerminalWorkers({ managerId: MID, ledgerPath: s.ledger, transcriptOf: () => null, writeFile: () => undefined, log: (l) => logs.push(l) });
    appendFileSync(s.ledger, `not json\n${JSON.stringify(start("ag1")).slice(0, 10)}`);
    expect(w.list()).toEqual([]);
    expect(logs).toHaveLength(1);
    appendFileSync(s.ledger, `${JSON.stringify(start("ag1")).slice(10)}\n`);
    expect(w.list().map((x) => x.taskId)).toEqual(["ag1"]);
  });

  test("default paths: the ledger under host/term and the drain file under host/workers", () => {
    expect(termLedgerPath(MID)).toBe(join(home.app, "host", "term", `${MID}.jsonl`));
    mkdirSync(join(home.app, "host", "term"), { recursive: true });
    writeFileSync(termLedgerPath(MID), `${JSON.stringify(start("ag1"))}\n`);
    const w = new TerminalWorkers({ managerId: MID, transcriptOf: () => null });
    w.markControlled("ag1", "stopping", "owner");
    expect(JSON.parse(readFileSync(workersUnsafePath(MID), "utf8"))).toEqual({ unsafe: [], drain: [{ id: "ag1", why: "stop" }] });
    w.dispose();
  });

  test("workers.control over a terminal ledger: stop drains via hook, no turn is sent", async () => {
    const s = setup();
    s.add(start("ag1"));
    const sent: string[] = [];
    const live = { workers: s.w, stopTask: async () => "draining", send: async (t: string) => void sent.push(t), note: async (t: string) => void sent.push(t), pid: () => 1 };
    const h = workersHandlers({ live: () => live, list: () => s.w.list(), audit: () => null, log: () => undefined });
    const { results } = await h["workers.control"]({ managerId: MID, by: "loopback", taskId: "ag1", action: "stop" }, {} as HandlerContext);
    expect(results).toEqual([{ taskId: "ag1", outcome: "stopping", reason: "via hook" }]);
    expect(sent).toEqual([]);
    s.add(stop("ag1"));
    expect(s.w.find("ag1")).toMatchObject({ status: "stopped", by: "owner" });
  });

  test("rejects a manager id that is not a plain id", () => {
    expect(() => new TerminalWorkers({ managerId: "../x" })).toThrow("invalid manager id");
  });
});
