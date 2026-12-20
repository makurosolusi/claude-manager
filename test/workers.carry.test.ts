import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { WORKER_PROMPT_MAX_BYTES, WORKERS_CARRY_MAX, loadCarried, saveCarried } from "../src/host/workers.carry.ts";
import { WorkerRegistry } from "../src/host/workers.registry.ts";
import type { CarriedWorker } from "../src/host/workers.types.ts";
import { useTempHome } from "./test.home.ts";
import { expectMode } from "./test.platform.ts";

const MID = "11111111-2222-4333-8444-555555555555"; // test-only
const T0 = Date.parse("2026-11-28T10:00:00.000Z"); // test-only
const home = useTempHome();
const path = () => join(home.app, "host", "workers", `${MID}.carried.json`);

const carried = (i: number, prompt = `brief ${i}`): CarriedWorker => ({
  view: {
    taskId: `w${i}`, agentId: `w${i}`, type: "coder", description: `job ${i}`, status: "stopped", by: "host",
    startedAt: "2026-11-28T10:00:00.000Z", lastTool: null, unsafe: false, transcriptPath: null,
  },
  brief: { type: "coder", description: `job ${i}`, prompt },
});

describe("carried workers file", () => {
  test("round trip: newest WORKERS_CARRY_MAX kept, prompts capped, file 0600 in a 0700 dir", () => {
    const list = Array.from({ length: WORKERS_CARRY_MAX + 3 }, (_, i) => carried(i));
    list[WORKERS_CARRY_MAX + 2] = carried(WORKERS_CARRY_MAX + 2, "x".repeat(WORKER_PROMPT_MAX_BYTES + 10));
    saveCarried(MID, list);
    expectMode(path(), 0o600);
    expectMode(join(home.app, "host", "workers"), 0o700);
    expect(JSON.parse(readFileSync(path(), "utf8")).version).toBe(1);
    const back = loadCarried(MID);
    expect(back.map((w) => w.view.taskId)).toEqual(list.slice(-WORKERS_CARRY_MAX).map((w) => w.view.taskId));
    expect(back.at(-1)!.brief.prompt).toHaveLength(WORKER_PROMPT_MAX_BYTES);
    expect(back[0]).toEqual(carried(3));
  });

  test("no file is an empty list; an empty save removes the file", () => {
    expect(loadCarried(MID)).toEqual([]);
    saveCarried(MID, [carried(1)]);
    saveCarried(MID, []);
    expect(existsSync(path())).toBe(false);
  });

  test("a bad file throws with its path; bad entries are dropped", () => {
    mkdirSync(join(home.app, "host", "workers"), { recursive: true });
    writeFileSync(path(), "{nope");
    expect(() => loadCarried(MID)).toThrow(`parse carried workers ${path()}`);
    writeFileSync(path(), JSON.stringify({ version: 2, workers: [] }));
    expect(() => loadCarried(MID)).toThrow("not a version 1 file");
    writeFileSync(path(), JSON.stringify({ version: 1, workers: [carried(1), { view: {} }, null] }));
    expect(loadCarried(MID)).toEqual([carried(1)]);
  });

  test("rejects a manager id that is not a plain id", () => {
    expect(() => saveCarried("../x", [])).toThrow("invalid manager id");
  });

  test("registry export, save, load and import keep a stopped worker resumable with its brief", () => {
    const prev = new WorkerRegistry({ managerId: MID, now: () => T0, writeUnsafe: () => undefined, transcriptOf: () => null });
    prev.onEvent({ type: "message", msgId: "m", text: "", toolUses: [{ id: "toolu_1", name: "Agent", input: { subagent_type: "coder", prompt: "do it", run_in_background: true } }] });
    prev.onEvent({ type: "tool_result", toolUseId: "toolu_1", isError: false, preview: "async_launched agentId: ag1" });
    prev.markControlled("ag1", "paused", "owner");
    saveCarried(MID, prev.exportCarried());
    const next = new WorkerRegistry({ managerId: MID, now: () => T0, writeUnsafe: () => undefined, transcriptOf: () => null });
    next.importCarried(loadCarried(MID));
    expect(next.list()).toMatchObject([{ taskId: "ag1", agentId: "ag1", status: "paused", by: "owner" }]);
    expect(next.brief("ag1")).toEqual({ type: "coder", description: "", prompt: "do it" });
  });

  test("noted survives save and load; export drops a host-stopped worker older than 7 days", () => {
    saveCarried(MID, [{ ...carried(1), noted: true }, carried(2)]);
    expect(loadCarried(MID).map((w) => w.noted)).toEqual([true, undefined]);
    const reg = new WorkerRegistry({ managerId: MID, now: () => T0, writeUnsafe: () => undefined, transcriptOf: () => null });
    const at = (i: number, ms: number): CarriedWorker => ({ ...carried(i), view: { ...carried(i).view, endedAt: new Date(T0 - ms).toISOString() } });
    reg.importCarried([{ ...at(1, 8 * 86_400_000), noted: true }, { ...at(2, 6 * 86_400_000), noted: true }]);
    expect(reg.exportCarried().map((w) => [w.view.taskId, w.noted])).toEqual([["w2", true]]);
  });
});
