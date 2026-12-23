import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { ManagerRecord } from "../src/host/host.types.ts";
import type { WorkerView } from "../src/host/workers.types.ts";
import type { DivisionView } from "../src/server/divisions.types.ts";
import { Composer } from "../src/web/components/manager.chat.composer.tsx";
import { DivisionSwitch, divisionOf } from "../src/web/components/manager.session.division.tsx";
import { LiveWorkers } from "../src/web/components/manager.session.worker.list.tsx";
import { managerPersona } from "../src/web/lib/bot.persona.ts";
import { busyByRole, TeamPanel } from "../src/web/components/manager.team.tsx";

// test-only fixtures
const team = (id: string, over: Partial<DivisionView> = {}): DivisionView => ({
  id, name: id === "default" ? "Default" : "Frontend", purpose: "", manager: "manager", agent: id === "default" ? "manager" : `${id}-manager`, implicit: id === "default",
  roster: ["coder", "tester"], rules: "", scope: "", labels: {}, template: null, icon: null, color: "blue", pack: null, scope_missing: false, warning: null, projects: [], ...over,
});
const TEAMS = [team("default"), team("frontend")];
const rec = (over: Partial<ManagerRecord> = {}): ManagerRecord => ({
  id: "m1", cwd: "/w/shop-web", projectKey: "s", brainKey: "s", agent: "frontend-manager", mode: "chat", pinned: false, status: "working", transcriptPath: null,
  createdAt: "2026-11-28T10:00:00.000Z", lastEventAt: null, pid: null, exit: null, restarts: [], ...over,
});
const worker = (over: Partial<WorkerView> = {}): WorkerView => ({ taskId: "t", agentId: null, type: "coder", description: "Fix it", status: "running", by: null, startedAt: "2026-11-28T10:00:00.000Z", lastTool: null, unsafe: false, transcriptPath: null, ...over });
const noop = () => {};

describe("division switch", () => {
  test("a chip in the division's colour with a menu of divisions, never a native select", () => {
    const h = renderToStaticMarkup(<DivisionSwitch manager={rec()} teams={TEAMS} readOnly={false} />);
    expect(h).not.toContain("<select");
    expect(h).toContain('aria-label="Division: Frontend. Change division"');
    expect(h).toMatch(/role="menuitemradio" aria-checked="true"[^>]*>.*Frontend/);
    expect(h).toContain(`${managerPersona("frontend").nickname} leads`); // a division is led by its own manager persona
  });
  test("read-only shows the chip only; the id comes from the agent", () => {
    const h = renderToStaticMarkup(<DivisionSwitch manager={rec()} teams={TEAMS} readOnly />);
    expect(h).toContain("Frontend");
    expect(h).not.toContain("menuitemradio");
    expect([divisionOf("manager", TEAMS), divisionOf("frontend-manager", TEAMS), divisionOf("ui-ux", TEAMS)]).toEqual(["default", "frontend", ""]);
  });
});

describe("team tab", () => {
  test("counts who works per role", () => {
    expect(busyByRole([worker(), worker({ taskId: "b" }), worker({ taskId: "c", type: "tester", status: "completed" })])).toEqual({ coder: 2 });
  });
  test("the manager by call name on top (persona nickname without one); no path as its name", () => {
    const h = renderToStaticMarkup(<TeamPanel manager={rec({ callName: "otter" })} workers={[]} workerViews={[worker()]} tools={{}} readOnly />);
    expect(h).toContain(">otter<");
    expect(h).not.toContain(`>${managerPersona("frontend").nickname}<`);
    expect(renderToStaticMarkup(<TeamPanel manager={rec()} workers={[]} workerViews={[worker()]} tools={{}} readOnly />)).toContain(`>${managerPersona("frontend").nickname}<`);
    expect(h).toContain("Manager · shop-web"); // the division list is not loaded in a static render
    expect(h).toContain("Cody");
  });
  test("no workers yet is the shared empty state", () => {
    const h = renderToStaticMarkup(<LiveWorkers managerId="m1" workers={[]} readOnly />);
    expect(h).toContain("No helpers yet");
    expect(h).toContain('role="group" aria-label="No helpers yet"');
  });
});

describe("composer", () => {
  test("the quick prompts wrap instead of clipping", () => {
    expect(renderToStaticMarkup(<Composer onSend={noop} sending={false} />)).toMatch(/class="flex flex-wrap gap-1.5" role="group" aria-label="Message templates"/);
  });
});
