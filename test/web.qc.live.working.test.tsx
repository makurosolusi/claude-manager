// QC T-408 (live working indicators): regressions found in the browser run against an isolated home.
// Each test fails on purpose until the bug it names is fixed (or the owner decides the behaviour is wanted).
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import type { DivisionView } from "../src/server/divisions.types.ts";
import type { ManagerRow } from "../src/server/managers.types.ts";
import { HomeTeams } from "../src/web/components/home.teams.tsx";
import { presenceSummary } from "../src/web/components/presence.pill.tsx";
import { navLive } from "../src/web/lib/nav.live.ts";
import { workingTree } from "../src/web/lib/presence.menu.ts";

// test-only fixtures
const NOW = Date.parse("2026-12-18T10:10:00.000Z");
const rec = (id: string, over: Partial<ManagerRow> = {}): ManagerRow => ({
  id, cwd: `/w/${id}`, projectKey: id, brainKey: id, agent: "manager", mode: "chat", pinned: false, status: "waiting", transcriptPath: null,
  createdAt: "2026-12-18T10:00:00.000Z", lastEventAt: "2026-12-18T10:09:59.000Z", pid: 1, exit: null, restarts: [], ...over,
});
const team = (id: string, over: Partial<DivisionView> = {}): DivisionView => ({
  id, name: id === "default" ? "Default" : id, purpose: "", manager: "manager", agent: id === "default" ? "manager" : `${id}-manager`,
  implicit: id === "default", roster: ["coder", "tester"], rules: "", scope: "", labels: {}, template: null, icon: null, color: null, pack: null, scope_missing: false, warning: null, projects: [], ...over,
});

describe("QC T-408: a manager that waits on its running workers", () => {
  // Seen live: manager "parrot" ended its turn after delegating, 2 workers running (ManagerRow.workers = 2, status waiting).
  // The working menu lists it (isRunning counts workers), but the sidebar shows no Workspace/Managers dot and the pill reads "1 manager idle · 2 workers".
  const parrot = rec("parrot", { callName: "parrot", status: "waiting", workers: 2 });

  test("the working menu lists it (baseline, passes)", () => {
    expect(workingTree([parrot], {}, [], NOW).map((p) => p.managers.map((m) => m.call))).toEqual([["parrot"]]);
  });

  test("the sidebar Workspace item counts it, like the working menu does", () => {
    expect(navLive({ managers: [parrot], now: NOW, browser: 0, jobs: 0 })["/workspace"]?.count).toBe(1);
  });

  test("the pill does not call it idle while its workers run", () => {
    expect(presenceSummary([parrot], NOW).text).not.toContain("idle");
  });
});

describe("QC T-408: Home shows call names, never persona names", () => {
  test("the Default team tile does not say 'Max is running'", () => {
    const h = renderToStaticMarkup(<HomeTeams teams={[team("default")]} live={{ default: { running: 1, working: new Set(["coder"]) } }} />);
    expect(h).not.toContain("Max");
  });
});

describe("QC T-408: the working menu is reachable on every page", () => {
  test("Workspace (and its Tasks view) has the pill or the Alt+Shift+W shortcut", () => {
    // app.tsx hides the Topbar (the only place PresencePill mounts) when path === "/workspace", so ⌥⇧W does nothing there.
    const web = join(import.meta.dir, "..", "src", "web");
    const app = readFileSync(join(web, "app.tsx"), "utf8");
    const topbarOnlyOffWorkspace = /\{!full && <Topbar/.test(app);
    const pillElsewhere = /<PresencePill|isWorkingShortcut/.test(app) || /<PresencePill|<WorkingMenu/.test(readFileSync(join(web, "components", "workspace.active.tsx"), "utf8"));
    expect(!topbarOnlyOffWorkspace || pillElsewhere).toBe(true);
  });
});
