import { expect, test } from "bun:test";
import { parseConfig } from "../src/config/config.store.ts";
import { renderStatusLine, type Facts } from "../src/statusline/statusline.render.ts";
import { isManagerAgent, teamOf } from "../src/statusline/statusline.team.ts";

// test-only fixtures
const input = (agent: string) => ({ agent: { name: agent }, model: { display_name: "Opus 5.5" }, workspace: { project_dir: "/w/claude-smart-model" }, context_window: { used_percentage: 56 } });
const ROSTER = ["architect", "coder", "tester", "reviewer", "writer", "Explore"];
const team = (agents = ROSTER): Facts => ({ team: { division: "Frontend", agents } });
const line = (agent: string, facts: Facts, style: "standard" | "minimal" = "standard", columns = 84) => renderStatusLine(input(agent), facts, { style, columns });

test("division manager: name, division, count, then the Team line", () => {
  const out = line("frontend-manager", { ...team(), brainSaved: true });
  expect(out[0]).toBe("frontend-manager · Frontend (6 agents) · Opus 5.5 · claude-smart-model");
  expect(out[1]).toBe("Team: architect, coder, tester, reviewer, writer, Explore");
  expect(out[2]).toBe("Context 56% ██████░░░░ · Notes saved");
});

test("the Team line is cut to the width with +N; one agent is singular", () => {
  const names = Array.from({ length: 12 }, (_, i) => `specialist-${i}`);
  const out = line("frontend-manager", team(names), "standard", 84);
  expect(out[1]).toMatch(/^Team: specialist-0, .* \+\d+$/);
  expect(Bun.stringWidth(out[1]!)).toBeLessThanOrEqual(80);
  const shown = out[1]!.replace(/ \+\d+$/, "").split(", ").length;
  expect(out[1]).toEndWith(`+${12 - shown}`);
  expect(line("frontend-manager", team(["coder"]))[0]).toContain("Frontend (1 agent)");
});

test("minimal: agent, division and count, no Team line", () => {
  expect(line("frontend-manager", team(), "minimal")).toEqual(["frontend-manager · Frontend (6) · Opus 5.5 · Context 56%"]);
});

test("without team facts the line is what it was", () => {
  expect(line("reviewer", {})).toEqual(["reviewer · Opus 5.5 · claude-smart-model", "Context 56% ██████░░░░"]);
  expect(line("manager", {}, "minimal")).toEqual(["Opus 5.5 · Context 56%"]);
});

const config = (extra: object = {}) => parseConfig(JSON.stringify({ disabledRoles: ["writer"], ...extra }), "test-only");

test("teamOf: manager is Default with every enabled pool agent, not itself", () => {
  const t = teamOf("manager", config())!;
  expect(t.division).toBe("Default");
  expect(t.agents).toContain("coder");
  expect(t.agents).not.toContain("manager");
  expect(t.agents).not.toContain("writer");
});

test("teamOf: a division manager lists its roster in order, minus disabled and unknown names", () => {
  const divisions = { list: [{ id: "frontend", name: "Frontend", purpose: "", manager: "manager", roster: ["tester", "coder", "writer", "ghost", "Explore"] }] };
  expect(teamOf("frontend-manager", config({ divisions }))).toEqual({ division: "Frontend", agents: ["tester", "coder", "Explore"] });
  expect(teamOf("other-manager", config({ divisions }))).toBeUndefined();
});

test("isManagerAgent matches only manager names", () => {
  expect([isManagerAgent("manager"), isManagerAgent("x-manager"), isManagerAgent("coder"), isManagerAgent(undefined)]).toEqual([true, true, false, false]);
});
