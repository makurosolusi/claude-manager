import { describe, expect, test } from "bun:test";
import { mkdirSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { WorkerView } from "../src/host/workers.types.ts";
import { linkWorkers } from "../src/managers/terminal.workers.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();

// Whole seconds are exact on every filesystem; copying a fractional mtimeMs back in loses digits on NTFS, so the stamp would differ.
const FIXED = 1_700_000_000;

const worker = (id: string): WorkerView => ({
  taskId: id, agentId: id, type: "general-purpose", description: "beat", status: "running", by: null, startedAt: new Date().toISOString(),
  lastTool: null, unsafe: false, transcriptPath: null, lastActiveAt: Date.now(), idleMin: 0, stalled: false,
});
const call = (toolId: string, agentId: string, description: string) => [
  JSON.stringify({ message: { content: [{ type: "tool_use", id: toolId, name: "Agent", input: { subagent_type: "x", description } }] } }),
  JSON.stringify({ toolUseResult: { agentId }, message: { content: [{ type: "tool_result", tool_use_id: toolId, content: "ok" }] } }),
].join("\n") + "\n";

function session(id: string, body: string) {
  const dir = join(ctx.claude, "projects", `-p-${id}`);
  mkdirSync(join(dir, id, "subagents"), { recursive: true });
  const main = join(dir, `${id}.jsonl`);
  writeFileSync(main, body);
  return { main, log: join(dir, id, "subagents", "agent-w1.jsonl") };
}

describe("linkWorkers reads", () => {
  test("a main transcript or worker log that is missing is no data, not an error", () => {
    const { main } = session("gone1", call("t1", "w1", "first"));
    expect(linkWorkers([worker("w1")], main, "gone1")[0]!.description).toBe("first"); // no worker log at all
    unlinkSync(main);
    expect(linkWorkers([worker("w1")], main, "gone1")[0]!.description).toBe("beat");
  });

  test("an unchanged file (same size and mtime) is not read again; a changed one is", () => {
    const { main } = session("cache1", call("t1", "w1", "first"));
    utimesSync(main, FIXED, FIXED);
    expect(linkWorkers([worker("w1")], main, "cache1")[0]!.description).toBe("first");
    writeFileSync(main, call("t1", "w1", "other")); // same length, new content
    utimesSync(main, FIXED, FIXED);
    expect(linkWorkers([worker("w1")], main, "cache1")[0]!.description).toBe("first"); // served from the cache
    writeFileSync(main, call("t1", "w1", "other and longer"));
    expect(linkWorkers([worker("w1")], main, "cache1")[0]!.description).toBe("other and longer");
  });
});
