// QC T-408 re-run (95e125eb): persona names ("Max") still lead a manager that has a call name ("parrot").
// Seen live at 1440 dark (qc-shots-8: 10-managers-list, 12-manager-peek-open, 13-manager-profile). Each test fails on purpose until fixed.
import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { ManagerRecord } from "../src/host/host.types.ts";
import type { WorkerView } from "../src/host/workers.types.ts";
import type { DivisionView } from "../src/server/divisions.types.ts";
import { TeamPanel } from "../src/web/components/manager.team.tsx";
import { ManagerPeek } from "../src/web/components/managers.peek.tsx";
import { ManagerCell } from "../src/web/components/managers.unified.cells.tsx";
import { unifiedRows } from "../src/web/lib/managers.unified.ts";

// test-only fixtures
const TEAMS: DivisionView[] = [{
  id: "default", name: "Default", purpose: "", manager: "manager", agent: "manager", implicit: true, roster: ["researcher", "reviewer"], rules: "", scope: "", labels: {},
  template: null, icon: null, color: null, pack: null, scope_missing: false, warning: null, projects: [],
}];
const parrot: ManagerRecord = {
  id: "m1", cwd: "/w/p0", projectKey: "p0", brainKey: "p0", agent: "manager", mode: "chat", pinned: true, status: "waiting", transcriptPath: null,
  createdAt: "2026-12-18T08:00:00.000Z", lastEventAt: "2026-12-18T09:10:00.000Z", pid: 1, exit: null, restarts: [], name: "chat 0", callName: "parrot", animal: "parrot", workers: 2,
} as ManagerRecord;
const worker: WorkerView = { taskId: "ar1", agentId: "ar1", type: "researcher", description: "Find 2025 regional sales sources", status: "running", by: "host", startedAt: "2026-12-18T09:00:00.000Z", lastTool: null, unsafe: false, transcriptPath: null };
const [row] = unifiedRows({ managers: [parrot], others: [], now: Date.parse("2026-12-18T09:11:00Z"), home: "/Users/dev" }).running;
const noop = () => {};

describe("QC T-408 re-run: call names, not persona names, for a manager with a call name", () => {
  test("Managers table row (managers.unified.cells.tsx:31) shows parrot, not Max", () => {
    const h = renderToStaticMarkup(<ManagerCell r={row!} teams={TEAMS} />);
    expect(h).toContain("parrot");
    expect(h).not.toContain("Max");
  });

  test("manager peek body lead (managers.peek.tsx:42) shows parrot, not Max (title already says parrot)", () => {
    const h = renderToStaticMarkup(<ManagerPeek row={row!} teams={TEAMS} workers={[worker]} onClose={noop} />);
    expect(h).toContain("Open parrot"); // baseline: the footer already uses the call name
    expect(h).not.toContain("Max");
  });

  test("manager page Team panel lead (manager.team.tsx:77) shows parrot, not Max", () => {
    const h = renderToStaticMarkup(<TeamPanel manager={parrot} workers={[]} workerViews={[worker]} tools={{}} readOnly />);
    expect(h).toContain("parrot");
    expect(h).not.toMatch(/>Max</);
  });
});
