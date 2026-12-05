import { afterEach, describe, expect, test } from "bun:test";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { ManagerRow } from "../src/server/managers.types.ts";
import type { DivisionView, DivisionsResponse } from "../src/server/divisions.types.ts";
import { HomeView, type HomeProps } from "../src/web/components/home.view.tsx";
import { ContinueCell, type Outside } from "../src/web/components/live.outside.tsx";
import { ManagerPeek } from "../src/web/components/managers.peek.tsx";
import { managerFace, projectOf, sharedTeams, TEAMS_SHARE_MS } from "../src/web/components/managers.persona.ts";
import { takeRefocus, ViewSwitch } from "../src/web/components/managers.switch.tsx";
import { managerProfileTeam } from "../src/web/pages/agent-detail.page.tsx";
import { ApiRequestError } from "../src/web/lib/api.client.ts";
import { polledTerminals } from "../src/web/lib/home.workers.ts";
import { useRowActions } from "../src/web/lib/managers.row.use.ts";
import { unifiedRows } from "../src/web/lib/managers.unified.ts";

// test-only fixtures
const team = (id: string): DivisionView => ({
  id, name: "Frontend", purpose: "", manager: "manager", agent: `${id}-manager`, implicit: false, roster: ["coder"], rules: "", scope: "", labels: {},
  template: null, icon: null, color: null, pack: null, scope_missing: false, warning: null, projects: [],
});
const rec = (id: string, over: Partial<ManagerRow> = {}): ManagerRow => ({
  id, cwd: `/w/${id}`, projectKey: id, brainKey: id, agent: "manager", mode: "chat", pinned: false, status: "waiting", transcriptPath: null,
  createdAt: "2026-11-28T10:00:00.000Z", lastEventAt: null, pid: null, exit: null, restarts: [], ...over,
});
const MASKED = "[path 1a2b3c4d]";
const noop = () => {};

/** Runs a hook as React would across renders, with a minimal dispatcher (no DOM library in this repo): state and callbacks keep their slots. */
function hookHarness<T>(hook: () => T) {
  const internals = (React as unknown as { __CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE: { H: unknown } }).__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;
  const slots: unknown[] = [];
  let i = 0;
  const slot = <S,>(init: () => S): [S, (v: S) => void] => { const n = i++; if (!(n in slots)) slots[n] = init(); return [slots[n] as S, (v) => { slots[n] = v; }]; };
  const dispatcher = {
    useState: (init: unknown) => { const [v, set] = slot(() => (typeof init === "function" ? (init as () => unknown)() : init)); return [v, (x: unknown) => set(typeof x === "function" ? (x as (p: unknown) => unknown)(slots[i]) : x)]; },
    useCallback: (fn: unknown, deps: unknown[]) => {
      const [held, set] = slot(() => ({ fn, deps }));
      if (deps.some((d, k) => d !== held.deps[k])) { set({ fn, deps }); return fn; }
      return held.fn;
    },
    useEffect: noop, // effects need a DOM; the tests drive what they would call
  };
  return () => {
    const prev = internals.H;
    internals.H = dispatcher;
    i = 0;
    try { return hook(); } finally { internals.H = prev; }
  };
}

describe("row actions", () => {
  test("clear keeps its identity across renders, so the toast timer does not restart", () => {
    const reload = noop;
    const render = hookHarness(() => useRowActions(reload));
    expect(render().clear).toBe(render().clear);
  });
});

describe("Managers ↔ Live tabs", () => {
  test("the tab picked is focused again once, after the route changed", () => {
    const g = globalThis as Record<string, unknown>;
    const saved = g.location;
    g.location = { hash: "" };
    try {
      const row = hookHarness(() => ViewSwitch({ active: "managers" }))() as React.ReactElement<{ onChange: (id: string) => void }>;
      // ViewSwitch renders PageTabs; its onChange is the switch.
      row.props.onChange("live");
      expect((g.location as { hash: string }).hash).toBe("#/live");
      expect(takeRefocus("live")).toBe("live");
      expect(takeRefocus("live")).toBeNull();
    } finally { g.location = saved; }
  });
});

describe("divisions fetched once per page", () => {
  afterEach(() => { sharedTeams(-1, async () => ({ items: [] }) as unknown as DivisionsResponse, 0); });
  test("callers of the same tick share one request; a new tick or an old answer refetches", async () => {
    let calls = 0;
    const fetch = async () => { calls++; return { items: [team("frontend")] } as unknown as DivisionsResponse; };
    const t = 1_000_000;
    const a = sharedTeams(7, fetch, t);
    const b = sharedTeams(7, fetch, t + 10);
    expect(a).toBe(b);
    expect((await a).items[0]!.id).toBe("frontend");
    sharedTeams(8, fetch, t + 20);
    sharedTeams(8, fetch, t + 20 + TEAMS_SHARE_MS);
    expect(calls).toBe(3);
  });
});

describe("Managers page polling", () => {
  test("workersOnly polls no terminal transcript; Home still does", () => {
    const rows = [["a", "chat"], ["t", "terminal"]] as const;
    expect(polledTerminals(rows)).toEqual(["t"]);
    expect(polledTerminals(rows, true)).toEqual([]);
  });
});

describe("Live Continue", () => {
  test("the button continues the session of its own row", () => {
    const runs: string[] = [];
    const o = (id: string) => ({ sessionId: id, continueOptions: ["resume"] }) as never;
    const outside = { rows: [], byId: new Map([["a", o("a")], ["b", o("b")]]), canWrite: true, cont: { busyId: null, fail: null, run: async (x: { sessionId: string }) => { runs.push(x.sessionId); } } } as unknown as Outside;
    const el = ContinueCell({ id: "b", outside }) as React.ReactElement<{ onClick: (e: unknown) => void; children: unknown }>;
    let stopped = false;
    el.props.onClick({ stopPropagation: () => { stopped = true; } });
    expect(runs).toEqual(["b"]);
    expect(stopped).toBe(true); // the row link does not open as well
    expect(renderToStaticMarkup(el)).toContain("Continue in dashboard");
    expect(ContinueCell({ id: "zzz", outside })).toBeNull();
    expect(ContinueCell({ id: "a", outside: { ...outside, canWrite: false } })).toBeNull();
  });
});

describe("#/agents/<division>-manager", () => {
  const teams = [team("frontend")];
  const notFound = new ApiRequestError("/api/agents/frontend-manager", 404, "not found");
  test("a 404 for a division's manager opens its profile", () => {
    expect(managerProfileTeam("frontend-manager", undefined, notFound, teams)?.id).toBe("frontend");
  });
  test("a real agent of that name wins; other errors and names stay on the agent page", () => {
    expect(managerProfileTeam("frontend-manager", { name: "frontend-manager" } as never, undefined, teams)).toBeUndefined();
    expect(managerProfileTeam("frontend-manager", undefined, new ApiRequestError("/x", 500, "boom"), teams)).toBeUndefined();
    expect(managerProfileTeam("coder", undefined, notFound, teams)).toBeUndefined();
    expect(managerProfileTeam("frontend-manager", undefined, notFound, undefined)).toBeUndefined(); // divisions not loaded yet
  });
});

describe("privacy mode", () => {
  test("a hidden folder never shows as the project, in the line, the peek or a Home card", () => {
    expect(projectOf(MASKED)).toBeNull();
    expect(projectOf("~/code/shop")).toBe("shop");
    expect(managerFace("frontend-manager", MASKED, [team("frontend")]).line).toBe("Frontend manager");
    const [row] = unifiedRows({ managers: [rec("m", { cwd: MASKED, agent: "frontend-manager", division: "Frontend" })], others: [], now: Date.now(), home: null }).running;
    const peek = renderToStaticMarkup(<ManagerPeek row={row!} teams={[team("frontend")]} onClose={noop} />);
    expect(peek).toContain("Hidden in privacy mode");
    expect(peek).not.toContain("[path");
    const home = renderToStaticMarkup(<HomeView {...{
      live: { data: { managers: [rec("m", { cwd: MASKED })], others: [], max: 3 }, error: undefined, loading: false, connected: true, activity: {}, health: {}, reload: noop },
      detail: {}, approvals: [], requests: [], inboxKnown: true, deviceNames: {}, firstRun: false, canWrite: true, hostBusy: false, startError: null,
      feed: { data: { items: [] }, error: undefined }, usage: undefined, onStartHost: noop, onAnswered: noop,
    } as HomeProps} />);
    expect(home).toContain('aria-label="Open Max"');
    expect(home).not.toContain("[path");
  });
});
