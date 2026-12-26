import { expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { chartSummary, CostLegend, limitFits } from "../src/web/components/cost.chart.tsx";
import { leftoverLine } from "../src/web/components/overview.processes.tsx";
import { presenceSummary } from "../src/web/components/presence.pill.tsx";
import { teamFills, teamHref, TeamSpendPanel } from "../src/web/components/team.spend.tsx";
import { NotFoundPage } from "../src/web/pages/not-found.page.tsx";
import { managerPersona } from "../src/web/lib/bot.persona.ts";
import type { TeamSpendResponse } from "../src/server/team.spend.api.ts";

// test-only fixtures
const NOW = Date.parse("2026-12-05T12:00:00Z");
const team = (id: string | null, cost: number, o: Partial<TeamSpendResponse["items"][number]> = {}) => ({
  id, name: id ?? "Outside teams", manager: id ? "manager" : null, color: null, icon: null, cost_usd: cost, requests: 1, unpriced: 0, agents: [], more: 0, ...o,
});

test("spend by team: each team gets its own fill, outside teams stays neutral", () => {
  const fills = teamFills([team("default", 1), team("frontend", 1, { color: "blue" }), team(null, 1), team("docs", 1)]);
  expect(fills[1]).toBe("bg-blue-500");
  expect(fills[2]).toBe("bg-foreground/30");
  expect(new Set([fills[0], fills[1], fills[3]]).size).toBe(3);
  expect(teamHref({ id: "frontend" })).toBe("#/divisions/frontend");
  expect(teamHref({ id: null }, "7d")).toBe("#/sessions?range=7d");
});

test("spend by team renders faces, nicknames, cost and share, and links agents to their usage tab", () => {
  const data: TeamSpendResponse = {
    items: [team("frontend", 30, { name: "Frontend", agents: [{ name: "coder", cost_usd: 20, requests: 2 }, { name: "manager", cost_usd: 10, requests: 1, manager: true }], more: 2 }), team(null, 10)],
    total_cost: 40, truncated: false,
  };
  const html = renderToStaticMarkup(createElement(TeamSpendPanel, { data, loading: false }));
  expect(html).toContain("Spend by team");
  expect(html).toContain(`Led by ${managerPersona("frontend").nickname}`);
  expect(html).toContain(`data-bot="${managerPersona("frontend").icon!.split(":")[1]}"`);
  expect(html).toContain(">Cody<");
  expect(html).toContain('href="#/agents/coder?tab=usage"');
  expect(html).toContain('href="#/divisions/frontend"'); // the manager chip and the team name lead to the division
  expect(html).toContain("75.0%");
  expect(html).toContain("+2 more");
  expect(html).toContain('role="img"');
  const empty = renderToStaticMarkup(createElement(TeamSpendPanel, { data: { items: [], total_cost: 0, truncated: false }, loading: false }));
  expect(empty).toContain("No team spend yet");
});

test("the Usage banner speaks only about leftovers, and never in privacy mode or on Windows", () => {
  const base = { supported: true, totals: { orphans: 2, orphanRssMb: 300, claudeRssMb: 0, managerRssMb: 0, leftoverRssMb: 0 } };
  const o = (status: string) => ({ status }) as never;
  expect(leftoverLine({ ...base, orphans: [o("leftover"), o("leftover"), o("running")] })).toBe("2 leftover processes still running, using 300 MB.");
  expect(leftoverLine({ ...base, orphans: [o("running")] })).toBeNull();
  expect(leftoverLine({ ...base, supported: false, orphans: [o("leftover")] })).toBeNull();
  expect(leftoverLine({ ...base, privacy: true, orphans: [o("leftover")] })).toBeNull();
});

test("the cost chart names its total and busiest day for screen readers", () => {
  const series = [{ key: "opus", color: "x" }, { key: "sonnet", color: "y" }] as never;
  expect(chartSummary(series, [{ day: "2026-12-01", opus: 1, sonnet: 2 }, { day: "2026-12-02", opus: 5, sonnet: 0 }])).toBe("Cost per day: $8.00 over 2 days, highest on Dec 2 at $5.00.");
  expect(chartSummary(series, [{ day: "2026-12-01", opus: 0, sonnet: 0 }])).toBe("Cost per day: $0.00 over 1 day.");
});

test("the legend names a limit line only when it is drawn, else says it is above the chart", () => {
  const series = [{ key: "opus" as const, label: "Opus", color: "red" }];
  const points = [{ day: "2026-12-01", opus: 4 }, { day: "2026-12-02", opus: 10 }];
  expect(limitFits(series, points, 20)).toBe(true);
  expect(limitFits(series, points, 20.01)).toBe(false);
  const above = renderToStaticMarkup(createElement(CostLegend, { series, limitUsd: 50, limitAbove: true }));
  expect(above).toContain("Daily limit $50.00 (above the chart)");
  expect(above).not.toContain("border-dashed");
  expect(renderToStaticMarkup(createElement(CostLegend, { series, limitUsd: 15, limitAbove: false }))).toContain("border-dashed");
});

test("presence pill: managers that are on, working first, with a sentence", () => {
  const m = (status: string, workers = 0) => ({ status, workers, exit: null, lastEventAt: null, createdAt: "2026-12-05T11:00:00Z" }) as never;
  const s = presenceSummary([m("waiting"), m("working", 2), m("exited")], NOW);
  expect(s.bots.map((b) => b.presence)).toEqual(["working", "idle"]);
  expect(s.text).toBe("1 working · 2 helpers");
  expect(s.live).toBe(true);
  expect(presenceSummary([m("waiting")], NOW)).toMatchObject({ text: "1 manager idle", live: false });
  expect(presenceSummary([m("needs_you")], NOW).text).toBe("Needs you");
  expect(presenceSummary([m("exited")], NOW).bots).toEqual([]);
  // None on: said plainly; one stopped by an error asks for him.
  expect(presenceSummary([], NOW).text).toBe("No managers running");
  expect(presenceSummary([m("exited")], NOW).text).toBe("No managers running");
  const crashed = { status: "exited", workers: 0, exit: { code: 1, signal: null, at: "2026-12-05T11:00:00Z", reason: "crash" }, lastEventAt: null, createdAt: "2026-12-05T11:00:00Z" } as never;
  expect(presenceSummary([crashed], NOW).text).toBe("Needs you");
});

test("presence pill: each division manager keeps its own face; phones get one link with a spoken summary", () => {
  const m = (agent: string, status: string) => ({ agent, status, workers: 0, exit: null, lastEventAt: null, createdAt: "2026-12-05T11:00:00Z" }) as never;
  const s = presenceSummary([m("manager", "working"), m("frontend-manager", "waiting")], NOW);
  expect(s.bots.map((b) => b.name)).toEqual(["manager", "frontend-manager"]);
  expect(managerPersona("frontend-manager").nickname).not.toBe("Max");
});

test("not found uses the shared empty state with a bot face and the way home", () => {
  const html = renderToStaticMarkup(createElement(NotFoundPage, { path: "/nope" }));
  expect(html).toContain("<h1");
  expect(html).toContain("Rita looked everywhere");
  expect(html).toContain('href="#/workspace"');
});
