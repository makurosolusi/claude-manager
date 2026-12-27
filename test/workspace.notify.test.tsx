import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { WorkerView } from "../src/host/workers.types.ts";
import type { UiMessage } from "../src/managers/transcript.read.ts";
import { emptyView } from "../src/web/components/manager.session.model.tsx";
import { ChatThread } from "../src/web/components/workspace.chat.tsx";
import { DelegatedCard } from "../src/web/components/workspace.delegation.tsx";
import { CURRENT } from "../src/web/components/workspace.projects.box.ts";
import { WorkspaceRail } from "../src/web/components/workspace.rail.tsx";
import type { ManagerRow } from "../src/server/managers.types.ts";
import { isInjected, noteLine, noteState, notesByCard, parseNotification } from "../src/web/lib/workspace.notify.ts";
import { CLAUDE_SPEAKER } from "../src/web/lib/workspace.persona.ts";

// `<task-notification>` and other injected turns become an event line on the worker's card, never an owner bubble;
// the selected chat sub-row carries the selection highlight.

import { keepChatsOpen } from "./chats.open.ts";

keepChatsOpen();
const OUTPUT = "/private/tmp/tasks/a7f.output"; // test-only
const note = (status: string, summary: string) => `<task-notification>
<task-id>a7f</task-id>
<output-file>${OUTPUT}</output-file>
<status>${status}</status>
<summary>${summary}</summary>
<note>Read the output file to see its progress.</note>
<result>Shipped the web client.</result>
<usage><subagent_tokens>129812</subagent_tokens><tool_uses>53</tool_uses><duration_ms>3300000</duration_ms></usage>
</task-notification>`;
const WAITING = note("running", "Agent wkr-manager-web-client-01 is waiting on its own background work");
const W: WorkerView = { taskId: "t-1", agentId: "a7f", type: "manager", description: "Build the web client", status: "running", by: null, startedAt: "2026-12-06T09:00:00Z", lastTool: null, unsafe: false, transcriptPath: null, toolUseId: "tu1" };
const call = { id: "tu1", name: "Agent", input: { subagent_type: "manager", description: "Build the web client", name: "wkr-manager-web-client-01" }, status: "done" as const };

describe("task notifications", () => {
  test("parsed without the output file; the line reads who, state, time, tokens and tools", () => {
    const n = parseNotification(WAITING)!;
    expect(n).toMatchObject({ taskId: "a7f", tokens: 129812, tools: 53, ms: 3300000, result: "Shipped the web client." });
    expect(JSON.stringify(n)).not.toContain(OUTPUT);
    expect(noteState(n)).toBe("waiting");
    expect(noteState(parseNotification(note("completed", "Agent x completed"))!)).toBe("done");
    expect(noteLine(n, "wkr-manager-web-client-01")).toBe("wkr-manager-web-client-01 · waiting on its own work · 55m 00s · 129.8K tokens · 53 tools");
    expect(isInjected("<system-reminder>\nx</system-reminder>")).toBe(true);
    expect(isInjected("Fix <b>this</b>")).toBe(false);
    expect(parseNotification("hello")).toBeNull();
  });

  test("the card shows the line and its state: waiting on its own work = Waiting on helpers, completed = Done with the result", () => {
    const { byCard } = notesByCard([{ id: "u9", text: WAITING }], [W]);
    const waiting = renderToStaticMarkup(<DelegatedCard call={call} worker={W} ctx={{ notes: byCard }} />);
    expect(waiting).toContain("wkr-manager-web-client-01 · waiting on its own work");
    expect(waiting).toContain("Waiting on helpers");
    expect(waiting).not.toContain(OUTPUT);
    const done = notesByCard([{ id: "u9", text: note("completed", "Agent wkr-manager-web-client-01 completed") }], [W]).byCard;
    const html = renderToStaticMarkup(<DelegatedCard call={call} worker={W} ctx={{ notes: done }} />);
    expect(html).toContain("Done");
    expect(html).toContain("Shipped the web client.");
  });

  test("the thread never shows a notification or reminder as an owner bubble; an unclaimed one is a single event line", () => {
    const items: UiMessage[] = [
      { id: "a1", role: "assistant", ts: null, text: "Delegating.", tools: ["Agent"], agents: [{ id: "tu1", input: call.input }] },
      { id: "u9", role: "user", ts: null, text: WAITING, tools: [] },
      { id: "u10", role: "user", ts: null, text: "<system-reminder>be brief</system-reminder>", tools: [] },
      { id: "u11", role: "user", ts: null, text: note("completed", "Agent wkr-other-02 completed").replace("a7f", "zzz"), tools: [] },
    ];
    const html = renderToStaticMarkup(<ChatThread view={{ ...emptyView(), workerViews: [W] }} earlier={{ items, before: null, loading: false, error: null }} onLoadEarlier={() => {}} hasTranscript pending={[]} onDismissPending={() => {}} running={false} crew={{ speaker: CLAUDE_SPEAKER, workers: [W] }} />);
    expect(html).not.toContain("task-notification");
    expect(html).not.toContain("be brief");
    expect(html).not.toContain(OUTPUT);
    expect(html).toContain("waiting on its own work");
    expect(html).toContain("wkr-other-02 · completed");
  });
});

test("the project in view and its open chat are both current and filled, each in its own list", () => {
  const root = { id: "/p/api", name: "api", path_display: "/p/api" };
  const chat = { id: "c1", cwd: "/p/api", title: "chat c1", status: "waiting", createdAt: "2026-12-06T09:00:00Z" } as ManagerRow;
  const html = renderToStaticMarkup(<WorkspaceRail roots={[root]} root={root} chatId="c1" recents={{ live: [chat], past: [], loaded: true, more: false, loadMore: () => {} }} onNavigate={() => {}} />);
  // The project's chats stay folded here, so its row is the one highlight in that list.
  // The tree's fill is its own (workspace.projects.box.ts): stronger than the list's, whose tint does not show on a group's ground.
  const row = /aria-label="api[^"]*"[^>]*aria-current="page"[^>]*><div class="([^"]*)"/.exec(html)?.[1];
  expect(row?.split(" ")).toContain(CURRENT.split(" ")[0]!);
  expect(html).toMatch(/data-chat-row="c1"[^>]*><a [^>]*aria-current="page"[^>]*class="[^"]*bg-tone-info-bg"/);
});
