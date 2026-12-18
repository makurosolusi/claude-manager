import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { WorkerView } from "../src/host/workers.types.ts";
import type { ManagerRow } from "../src/server/managers.types.ts";
import { HomeCard } from "../src/web/components/home.card.tsx";
import { NavLiveBadge } from "../src/web/components/nav.live.badge.tsx";
import { WorkingList } from "../src/web/components/presence.menu.tsx";
import { callNameOf } from "../src/web/lib/manager.callname.ts";
import { navLive } from "../src/web/lib/nav.live.ts";
import { isRunning, isWorkingShortcut, workingShortcutLabel, workingTree } from "../src/web/lib/presence.menu.ts";
import { isNotesShortcut } from "../src/web/lib/notes.float.ts";

const NOW = Date.parse("2026-12-18T10:10:00.000Z");
const rec = (id: string, over: Partial<ManagerRow> = {}): ManagerRow => ({
  id, cwd: `/w/${id}`, projectKey: id, brainKey: id, agent: "manager", mode: "chat", pinned: false, status: "waiting", transcriptPath: null,
  createdAt: "2026-12-18T10:00:00.000Z", lastEventAt: "2026-12-18T10:09:59.000Z", pid: 1, exit: null, restarts: [], ...over,
});
const worker = (over: Partial<WorkerView> = {}): WorkerView => ({ taskId: "t1", agentId: null, type: "coder", description: "Add the login form", status: "running", by: null, startedAt: "2026-12-18T10:06:00.000Z", lastTool: null, unsafe: false, transcriptPath: null, ...over });
const roots = [{ id: "/w/shop", name: "shop", path_display: "/w/shop" }];

describe("sidebar live counts", () => {
  test("each item counts its own thing and a zero count is left out", () => {
    const managers = [rec("a", { status: "working" }), rec("b", { status: "working" }), rec("c")];
    const live = navLive({ managers, now: NOW, browser: 3, jobs: 0 });
    expect(live["/workspace"]).toEqual({ count: 2, word: "working", pulse: true });
    expect(live["/managers"]?.count).toBeGreaterThanOrEqual(2);
    expect(live["/browser"]).toEqual({ count: 3, word: "live", pulse: true });
    expect("/jobs" in live).toBe(false);
    expect(navLive({ managers: [], now: NOW, browser: 0, jobs: 2 })).toEqual({ "/jobs": { count: 2, word: "active", pulse: false } });
  });

  test("the badge says its count in words after the label and pulses only without reduced motion", () => {
    const html = renderToStaticMarkup(createElement(NavLiveBadge, { live: { count: 2, word: "working", pulse: true } }));
    expect(html).toContain(", 2 working");
    expect(html).toContain("motion-safe:animate-pulse");
    expect(html).not.toContain(" animate-pulse");
    expect(renderToStaticMarkup(createElement(NavLiveBadge, { live: { count: 2, word: "active", pulse: false } }))).not.toContain("animate-pulse");
  });
});

describe("working menu", () => {
  const managers = [
    rec("m1", { cwd: "/w/shop/api", status: "working", callName: "parrot", animal: "parrot", workers: 1 }),
    rec("m2", { cwd: "/w/shop", status: "working", callName: "otter", animal: "otter" }),
    rec("m3", { cwd: "/w/blog", status: "waiting" }),
  ];
  const tree = workingTree(managers, { m1: [worker(), worker({ taskId: "t2", status: "completed" })] }, roots, NOW);

  test("groups by project, then manager, with the running workers only", () => {
    expect(tree.map((p) => p.name)).toEqual(["shop"]);
    expect(tree[0]!.managers.map((m) => m.call)).toEqual(["otter", "parrot"]);
    expect(tree[0]!.managers[1]!.workers).toEqual([{ id: "t1", role: "coder", title: "Add the login form", elapsed: "4m" }]);
  });

  test("a project and a manager row link to that workspace chat", () => {
    const parrot = tree[0]!.managers[1]!;
    expect(parrot.href).toBe("#/workspace?root=%2Fw%2Fshop&chat=m1");
    expect(tree[0]!.href).toBe(tree[0]!.managers[0]!.href);
    const html = renderToStaticMarkup(createElement(WorkingList, { tree }));
    expect(html).toContain('href="#/workspace?root=%2Fw%2Fshop&amp;chat=m1"');
    expect(html).toContain("parrot");
    expect(html).toContain("Add the login form");
    expect(html).toContain("4m");
  });

  test("a folder that is no known project groups under its own name; nothing running says so", () => {
    const solo = workingTree([rec("x", { cwd: "/else/docs", status: "working" })], {}, roots, NOW);
    expect(solo[0]!.name).toBe("docs");
    expect(solo[0]!.href).toBe("#/workspace?root=%2Felse%2Fdocs&chat=x");
    expect(renderToStaticMarkup(createElement(WorkingList, { tree: workingTree([rec("i")], {}, roots, NOW) }))).toContain("Nothing running");
  });

  test("workers count only while the manager is on: a stopped or ended one with fresh worker heartbeats is not working", () => {
    const at = "2026-12-18T10:09:00.000Z";
    const stopped = rec("s", { status: "suspended", exit: { reason: "owner", at }, workers: 2 } as Partial<ManagerRow>);
    const ended = rec("e", { status: "exited", exit: { reason: "owner", at }, workers: 1 } as Partial<ManagerRow>);
    const idleWithWorkers = rec("i", { status: "waiting", workers: 1 });
    expect(isRunning(stopped, NOW)).toBe(false);
    expect(isRunning(ended, NOW)).toBe(false);
    expect(isRunning(idleWithWorkers, NOW)).toBe(true);
    expect(workingTree([stopped, ended], {}, roots, NOW)).toEqual([]);
  });

  test("Alt+Shift+W opens it and does not collide with Notes", () => {
    const e = { key: "„", code: "KeyW", metaKey: false, ctrlKey: false, shiftKey: true, altKey: true };
    expect(isWorkingShortcut(e)).toBe(true);
    expect(isNotesShortcut(e)).toBe(false);
    expect(isWorkingShortcut({ ...e, shiftKey: false })).toBe(false);
    expect(workingShortcutLabel(true)).toBe("⌥⇧W");
    expect(workingShortcutLabel(false)).toBe("Alt+Shift+W");
  });
});

describe("one name for a manager", () => {
  test("the call name wins, the persona is only the fallback", () => {
    expect(callNameOf(rec("a", { callName: " parrot " }))).toBe("parrot");
    expect(callNameOf(rec("a"))).toBe("Max");
    expect(callNameOf(rec("a"), "Ezra")).toBe("Ezra");
  });

  test("a Home card names the manager by its call name", () => {
    const html = renderToStaticMarkup(createElement(HomeCard, {
      m: rec("app", { callName: "parrot", animal: "parrot" }), name: "app", detail: undefined, activity: undefined, health: undefined, spentUsd: 0, canWrite: true,
      ctl: { busyId: null, pending: {}, health: () => {}, resume: () => {}, stop: () => {} } as never, ask: () => {},
    }));
    expect(html).toContain("parrot");
    expect(html).toContain('aria-label="Open parrot (app)"');
    expect(html).not.toContain("Max");
  });
});
