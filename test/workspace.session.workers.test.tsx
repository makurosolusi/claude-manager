import { describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { claudeDir } from "../src/app.paths.ts";
import type { WorkerView } from "../src/host/workers.types.ts";
import { findTranscript, readPage } from "../src/managers/transcript.read.ts";
import { writeBeat } from "../src/policy/heartbeat.ts";
import { terminalModule } from "../src/server/terminal.api.ts";
import { emptyView } from "../src/web/components/manager.session.model.tsx";
import { ChatThread } from "../src/web/components/workspace.chat.tsx";
import { mergeWorkers } from "../src/web/lib/workspace.workers.ts";
import { CLAUDE_SPEAKER } from "../src/web/lib/workspace.persona.ts";
import { RW, TOKEN } from "./claude.fixture.ts";
import { useTempHome } from "./test.home.ts";

// A host chat whose session a terminal runs (owner, 2026-12-06): the host lists none of its workers, so the cards read
// the session's own files (heartbeats + subagents/, linked by the launch receipt's agentId), not the Agent call status.

useTempHome();
const SID = "eeeeeeee-0000-4000-8000-000000000001"; // test-only
const lines = (...l: unknown[]) => l.map((x) => JSON.stringify(x)).join("\n") + "\n";
const usage = { input_tokens: 10, cache_read_input_tokens: 52_000, cache_creation_input_tokens: 0, output_tokens: 590 };

function fixture(): void {
  const dir = join(claudeDir(), "projects", "-repo-nguirim");
  mkdirSync(join(dir, SID, "subagents"), { recursive: true });
  writeFileSync(join(dir, `${SID}.jsonl`), lines(
    { type: "user", uuid: "u1", message: { role: "user", content: "Redesign the hero" } },
    { type: "assistant", uuid: "a1", message: { role: "assistant", content: [
      { type: "tool_use", id: "tr1", name: "Read", input: { file_path: "/repo/src/Hero.tsx" } },
      { type: "tool_use", id: "tu1", name: "Agent", input: { subagent_type: "coder", description: "Reading wordlist.data.ts and WORDLIST callers", name: "wkr-coder-wordlist-id-01", prompt: "p1", run_in_background: true } },
    ] } },
    { type: "user", uuid: "r1", message: { content: [{ type: "tool_result", tool_use_id: "tu1", content: "Async agent launched successfully.\nagentId: ab12" }] } },
  ));
  writeFileSync(join(dir, SID, "subagents", "agent-ab12.jsonl"), lines(
    { type: "user", isSidechain: true, message: { role: "user", content: "p1" } },
    { type: "assistant", isSidechain: true, message: { content: [{ type: "tool_use", id: "s1", name: "Grep", input: { pattern: "WORDLIST" } }], usage } },
  ));
  writeBeat(SID, "ab12", { v: 1, ts: Date.now(), ev: "tool", type: "coder", tool: "Read" });
}

describe("session-file workers for a host chat held by a terminal", () => {
  test("the workers route links the running background worker to its call, with tokens and its live step", async () => {
    fixture();
    const r = new Request(`http://127.0.0.1/api/managers/${SID}/terminal/workers`, { headers: { "x-cm-token": TOKEN } });
    const { workers } = (await (await terminalModule.read(undefined as never, new URL(r.url), r, RW))!.json()) as { workers: WorkerView[] };
    expect(workers).toEqual([expect.objectContaining({ agentId: "ab12", toolUseId: "tu1", status: "running", description: "Reading wordlist.data.ts and WORDLIST callers", name: "wkr-coder-wordlist-id-01", tokens: 52_600, lastTool: "Grep" })]);
  });

  test("the reloaded chat shows the card Working (not Done) and the tool step by name, not 'Used 1 tool'", async () => {
    fixture();
    const r = new Request(`http://127.0.0.1/api/managers/${SID}/terminal/workers`, { headers: { "x-cm-token": TOKEN } });
    const { workers } = (await (await terminalModule.read(undefined as never, new URL(r.url), r, RW))!.json()) as { workers: WorkerView[] };
    const items = readPage(findTranscript(SID)!, { showUserText: true }).items;
    const merged = mergeWorkers(null, workers);
    const html = renderToStaticMarkup(<ChatThread view={{ ...emptyView(), workerViews: merged }} earlier={{ items, before: null, loading: false, error: null }} onLoadEarlier={() => {}} hasTranscript pending={[]} onDismissPending={() => {}} running={false} crew={{ speaker: CLAUDE_SPEAKER, workers: merged }} />);
    expect(html).toContain("Working");
    expect(html).not.toContain(">Done<");
    expect(html).toContain("Reading wordlist.data.ts and WORDLIST callers");
    expect(html).not.toContain("Used 1 tool");
    // A finished call folds into "1 work step" (journey card, c644b8af); the fold still names the step.
    expect(html).toContain('title="Read 1 file"');
  });

  test("host workers win; session-file workers fill in only the ones the host doesn't list", () => {
    const w = (agentId: string, toolUseId: string) => ({ taskId: agentId, agentId, toolUseId }) as WorkerView;
    expect(mergeWorkers([w("a", "t1")], [w("a", "t1"), w("b", "t2")])!.map((x) => x.agentId)).toEqual(["a", "b"]);
    expect(mergeWorkers(null, [])).toBeNull();
  });
});
