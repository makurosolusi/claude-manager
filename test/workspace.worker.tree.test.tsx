import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { DivisionView } from "../src/server/divisions.types.ts";
import type { WorkerView } from "../src/host/workers.types.ts";
import { DelegatedCard } from "../src/web/components/workspace.delegation.tsx";
import { TeamView } from "../src/web/components/workspace.team.tsx";
import { WorkerPanel } from "../src/web/components/workspace.worker.panel.tsx";
import type { ToolCall } from "../src/web/lib/managers.model.ts";
import { botsOf } from "../src/web/lib/workspace.team.ts";
import { cardOf, cardStateOf, childrenOf, findWorker, runningUnder } from "../src/web/lib/workspace.workers.ts";

// Background and nested workers in a Workspace chat (owner, 2026-12-06): a background launch is never "Handed back", a
// manager worker shows debugger and coder under it, and the team popover counts them as working.

// test-only fixtures
const ago = (s: number) => new Date(Date.now() - s * 1000).toISOString();
const w = (over: Partial<WorkerView>): WorkerView => ({ taskId: "t", agentId: null, type: "coder", description: "", status: "running", by: null, startedAt: ago(30), lastTool: null, unsafe: false, transcriptPath: null, ...over });
const call = (over: Partial<ToolCall> = {}): ToolCall => ({ id: "toolu_m", name: "Agent", input: { subagent_type: "manager", description: "Web client", name: "wkr-manager-web-client-01" }, status: "done", ...over });
const MANAGER = w({ taskId: "aM", type: "manager", name: "wkr-manager-web-client-01", status: "completed", toolUseId: "toolu_m", endedAt: ago(5) });
const DEBUGGER = w({ taskId: "aD", type: "debugger", description: "Stress-testing sw-download e2e test", toolUseId: "toolu_d", parentToolUseId: "toolu_m", tokens: 37_000, lastTool: "Bash" });
const CODER = w({ taskId: "aC", type: "coder", name: "wkr-web-integration", description: "track D", toolUseId: "toolu_c", parentToolUseId: "toolu_m", startedAt: ago(2) });
const ALL = [MANAGER, DEBUGGER, CODER];

describe("card state of a background launch", () => {
  test("an async launch with no listed worker yet is working, not handed back; a plain returned call is done", () => {
    expect(cardStateOf(call({ preview: "Async agent launched successfully.\nagentId: aM" }), undefined)).toBe("working");
    expect(cardStateOf(call({ input: { subagent_type: "coder", run_in_background: true } }), undefined)).toBe("working");
    expect(cardStateOf(call({ preview: "Here is the report." }), undefined)).toBe("done");
    expect(cardStateOf(call({ status: "error" }), undefined)).toBe("failed");
    expect(cardStateOf(call(), w({ status: "running" }))).toBe("working");
  });

  test("the card shows the task in words, without the number it begins with", () => {
    const html = renderToStaticMarkup(<DelegatedCard call={call({ input: { subagent_type: "coder", description: "T-12 A: the page's listener" } })} />);
    expect(html).toContain("A: the page&#x27;s listener");
    expect(html).not.toContain("T-12");
  });

  test("the card of a launch says Working, never Handed back", () => {
    const html = renderToStaticMarkup(<DelegatedCard call={call({ preview: "async_launched agentId: aM" })} />);
    expect(html).toContain("Working");
    expect(html).not.toContain("Handed back");
    expect(html).toContain("works in the background");
  });
});

describe("nested workers", () => {
  test("children, running descendants and the card a nested worker belongs to", () => {
    expect(childrenOf("toolu_m", ALL).map((x) => x.taskId)).toEqual(["aD", "aC"]);
    expect(runningUnder("toolu_m", ALL).map((x) => x.taskId)).toEqual(["aD", "aC"]);
    expect(runningUnder("toolu_d", ALL)).toEqual([]);
    expect(cardOf("toolu_c", ALL)).toBe("toolu_m");
    expect(cardOf("toolu_m", ALL)).toBe("toolu_m");
    expect(findWorker("toolu_d", ALL)?.taskId).toBe("aD");
    // A parent loop in bad data ends instead of spinning.
    expect(cardOf("x", [w({ toolUseId: "x", parentToolUseId: "y" }), w({ toolUseId: "y", parentToolUseId: "x" })])).toBeString();
  });

  test("a manager that handed back while its workers run is waiting on them, with each child in a tree row that opens its panel", () => {
    const html = renderToStaticMarkup(<DelegatedCard call={call()} worker={MANAGER} ctx={{ workers: ALL, onOpenWorker: () => {} }} />);
    expect(html).toContain("Waiting on 2 helpers");
    expect(html).not.toContain("Handed back");
    expect(html).toContain("debugger");
    expect(html).toContain("Stress-testing sw-download e2e test");
    expect(html).toContain("wkr-web-integration");
    expect(html).toContain("37.0K tokens");
    expect(html).toContain("Running commands");
    expect(html).not.toContain("Getting started</dd>"); // the manager itself only waits
    expect(html).toContain("Open its live view");
  });

  test("the team popover counts nested workers as working, first, with a task; the division name links to its page", () => {
    const team = { id: "default", name: "Default", purpose: "", roster: ["coder", "tester", "debugger"] } as unknown as DivisionView;
    const bots = botsOf(team, [], ALL, {});
    expect(bots.filter((b) => b.state === "working").map((b) => b.name)).toEqual(["coder", "debugger"]);
    const html = renderToStaticMarkup(<TeamView team={team} bots={bots} managerId="m" workers={ALL} readOnly onOpenWorker={() => {}} />);
    expect(html).toContain("2 working now");
    expect(html).toContain("Cody (coder), working. Open its live view");
    expect(html).toContain("Tess (tester), Idle. Actions");
    expect(html).toContain('href="#/divisions/default"');
  });
});

describe("worker panel", () => {
  test("a running worker shows its state, tokens, the workers it started and a Stop button; read-only hides Stop", () => {
    const props = { managerId: "m", worker: MANAGER, workers: ALL, groups: [], onClose: () => {}, onOpenWorker: () => {} };
    const running = { ...props, worker: { ...DEBUGGER, toolUseId: "toolu_d" } };
    const html = renderToStaticMarkup(<WorkerPanel {...running} readOnly={false} />);
    expect(html).toContain("37.0K tokens");
    expect(html).toContain("Stop ");
    expect(html).toContain("Loading its steps");
    expect(renderToStaticMarkup(<WorkerPanel {...running} readOnly />)).not.toContain("Stop ");
    expect(renderToStaticMarkup(<WorkerPanel {...props} readOnly={false} />)).toContain("Helpers it started");
  });
});
