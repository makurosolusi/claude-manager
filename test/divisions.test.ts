import { describe, expect, test } from "bun:test";
import { CliError } from "../src/cli.error.ts";
import { parseDivision, pickDivisions, ROSTER_MAX, ROSTER_WARN } from "../src/config/config.divisions.ts";
import { loadConfig, parseConfig, saveConfig, type Config } from "../src/config/config.store.ts";
import {
  addDivision, assignAgents, clearProjectDefault, divisionForStart, dropFromRosters, removeDivision, setProjectDefault, unassignAgents, updateDivision,
} from "../src/divisions/divisions.service.ts";
import { DIVISION_TEMPLATES, RED_SCOPE_GUARD } from "../src/divisions/divisions.templates.ts";
import { resolveStartAgent } from "../src/host/manager.spawn.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();

const err = (fn: () => unknown): CliError => {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(CliError);
    return e as CliError;
  }
  throw new Error("expected a CliError");
};
/** A config with `n` custom pool agents named a1..an (names only matter for the roster). */
const withAgents = (config: Config, n: number): Config => ({
  ...config,
  customRoles: { ...config.customRoles, ...Object.fromEntries(Array.from({ length: n }, (_, i) => [`a${i + 1}`, { tier: "work" as const, description: "x", tools: ["Read"] }])) },
});
const names = (n: number) => Array.from({ length: n }, (_, i) => `a${i + 1}`);

describe("config shape", () => {
  test("absent key stays absent; a valid one round-trips through save and load", async () => {
    expect((await loadConfig()).divisions).toBeUndefined();
    const { config } = addDivision(await loadConfig(), { id: "frontend", template: "frontend" });
    await saveConfig(config);
    expect((await loadConfig()).divisions).toEqual(config.divisions);
  });

  test("ids: reserved, malformed and too long are rejected; duplicates too", () => {
    expect(err(() => parseDivision({ id: "default", name: "x" })).message).toContain("reserved");
    expect(err(() => parseDivision({ id: "Bad_ID", name: "x" })).message).toContain("invalid division id");
    expect(err(() => parseDivision({ id: "a".repeat(32), name: "x" })).message).toContain("invalid division id");
    expect(err(() => pickDivisions({ list: [{ id: "a", name: "A" }, { id: "a", name: "B" }] })).message).toContain('duplicate division id "a"');
  });

  test("a hand-broken divisions key is the server's problem (500) and names the field", () => {
    const e = err(() => parseConfig(JSON.stringify({ divisions: { list: [{ id: "x", name: "X", roster: "coder" }] } }), "/c.json"));
    expect(e.reason).toBe("server");
    expect(e.message).toContain("roster must be an array");
  });

  test("project defaults must name a known division (or default)", () => {
    expect(err(() => pickDivisions({ list: [], projectDefaults: { "/p": "ghost" } })).message).toContain('unknown division "ghost"');
    expect(pickDivisions({ list: [], projectDefaults: { "/p": "default" } })?.projectDefaults).toEqual({ "/p": "default" });
  });
});

describe("roster limits", () => {
  test(`${ROSTER_MAX + 1} agents is a CliError, ${ROSTER_MAX} is allowed`, async () => {
    const config = withAgents(await loadConfig(), ROSTER_MAX + 1);
    expect(err(() => addDivision(config, { id: "big", roster: names(ROSTER_MAX + 1) })).message).toContain(`the limit is ${ROSTER_MAX}`);
    expect(addDivision(config, { id: "big", roster: names(ROSTER_MAX) }).config.divisions!.list[0]!.roster).toHaveLength(ROSTER_MAX);
    const { config: next } = addDivision(config, { id: "big", roster: names(ROSTER_MAX) });
    expect(err(() => assignAgents(next, "big", ["a31"])).message).toContain(`the limit is ${ROSTER_MAX}`);
  });

  test(`${ROSTER_WARN + 1} agents warns, ${ROSTER_WARN} does not`, async () => {
    const config = withAgents(await loadConfig(), ROSTER_WARN + 1);
    expect(addDivision(config, { id: "ok", roster: names(ROSTER_WARN) }).warning).toBeUndefined();
    expect(addDivision(config, { id: "warn", roster: names(ROSTER_WARN + 1) }).warning).toContain(`${ROSTER_WARN + 1} agents`);
    const { config: next } = addDivision(config, { id: "ok", roster: names(ROSTER_WARN) });
    expect(assignAgents(next, "ok", ["a16"]).warning).toContain("over 15");
  });
});

describe("service", () => {
  test("templates: presets seed the roster, missing slots come back as 'hire to fill', nothing is created", async () => {
    const base = await loadConfig();
    const fe = addDivision(base, { id: "frontend", template: "frontend" });
    expect(fe.config.divisions!.list[0]!.roster).toEqual(["architect", "coder", "tester", "reviewer", "writer", "Explore"]);
    expect(fe.missing).toEqual([]);
    const sec = addDivision(base, { id: "sec", template: "security" });
    expect(sec.config.divisions!.list[0]!.roster).toEqual(["reviewer"]);
    expect(sec.missing).toEqual(["pentester", "detection-engineer", "incident-responder", "purple-coordinator", "compliance-auditor"]);
    expect(sec.config.customRoles).toEqual(base.customRoles);
    expect(DIVISION_TEMPLATES.map((t) => t.id)).toContain("rnd");
  });

  test("security template: red work needs a written scope, yellow/green/orange are not stable teams", () => {
    const sec = DIVISION_TEMPLATES.find((t) => t.id === "security")!;
    expect(sec.rules).toContain("owner-approved written scope");
    expect(Object.values(sec.labels!).sort()).toEqual(["blue", "blue", "purple", "red", "white", "white"]);
    expect(sec.rules).toContain("Yellow, green and orange are optional labels");
    expect(RED_SCOPE_GUARD).toContain("Refuse every task whose brief does not quote an owner-approved written scope");
  });

  test("unknown agents, the manager on its own roster, clashes and bad managers are refused", async () => {
    const base = await loadConfig();
    expect(err(() => addDivision(base, { id: "x", roster: ["ghost"] })).reason).toBe("not_found");
    expect(err(() => addDivision(base, { id: "x", roster: ["manager"] })).message).toContain("cannot be on its own");
    expect(err(() => addDivision(base, { id: "x", manager: "coder" })).message).toContain("no Agent tool");
    expect(err(() => addDivision(base, { id: "x", template: "nope" })).reason).toBe("not_found");
    const custom = { ...base, customRoles: { "x-manager": { tier: "work" as const, description: "d" } } };
    expect(err(() => addDivision(custom, { id: "x" })).reason).toBe("conflict");
    const once = addDivision(base, { id: "x" }).config;
    expect(err(() => addDivision(once, { id: "x" })).reason).toBe("conflict");
  });

  test("assign / unassign / edit / remove; removing also drops its project defaults", async () => {
    let c = addDivision(await loadConfig(), { id: "docs", template: "docs" }).config;
    c = assignAgents(c, "docs", ["coder", "Explore"]).config;
    expect(c.divisions!.list[0]!.roster).toEqual(["writer", "researcher", "reviewer", "coder", "Explore"]);
    c = unassignAgents(c, "docs", ["coder"]);
    expect(err(() => unassignAgents(c, "docs", ["tester"])).reason).toBe("not_found");
    c = updateDivision(c, "docs", { purpose: "Guides", rules: "Be brief", scope: "" });
    expect(c.divisions!.list[0]).toMatchObject({ purpose: "Guides", rules: "Be brief" });
    expect(c.divisions!.list[0]!.scope).toBeUndefined();
    c = setProjectDefault(c, "docs", "/work/app/");
    expect(c.divisions!.projectDefaults).toEqual({ "/work/app": "docs" });
    expect(err(() => removeDivision(c, "default")).reason).toBe("conflict");
    expect(err(() => removeDivision(c, "ghost")).message).toContain("Divisions: default, docs");
    expect(removeDivision(c, "docs").divisions).toBeUndefined();
  });

  test("a given roster replaces the template's, and icon and colour are saved", async () => {
    const d = addDivision(await loadConfig(), { id: "frontend", template: "frontend", roster: ["coder", "tester"], icon: "palette", color: "blue" }).config.divisions!.list[0]!;
    expect(d.roster).toEqual(["coder", "tester"]);
    expect(d).toMatchObject({ icon: "palette", color: "blue", template: "frontend" });
  });

  test("clearProjectDefault removes only that division's default for the folder", async () => {
    let c = addDivision(await loadConfig(), { id: "docs", template: "docs" }).config;
    c = setProjectDefault(setProjectDefault(c, "docs", "/work/a"), "docs", "/work/b");
    expect(clearProjectDefault(c, "docs", "/work/a/").divisions!.projectDefaults).toEqual({ "/work/b": "docs" });
    expect(clearProjectDefault(clearProjectDefault(c, "docs", "/work/a"), "docs", "/work/b").divisions!.projectDefaults).toBeUndefined();
    expect(err(() => clearProjectDefault(c, "docs", "/elsewhere")).reason).toBe("not_found");
  });

  test("dropFromRosters removes a fired agent everywhere", async () => {
    const c = addDivision(await loadConfig(), { id: "docs", template: "docs" }).config;
    expect(dropFromRosters(c, "writer").divisions!.list[0]!.roster).toEqual(["researcher", "reviewer"]);
    expect(dropFromRosters(c, "nobody")).toBe(c);
  });
});

describe("start resolution", () => {
  const setup = async () => {
    let c = addDivision(await loadConfig(), { id: "frontend", template: "frontend" }).config;
    c = setProjectDefault(c, "frontend", "/work/app");
    return c;
  };

  test("--division x resolves to x-manager; unknown id lists the ids", async () => {
    const c = await setup();
    expect(resolveStartAgent(c, { division: "frontend", cwd: "/elsewhere" })).toBe("frontend-manager");
    expect(resolveStartAgent(c, { division: "default", cwd: "/work/app" })).toBeUndefined();
    expect(err(() => resolveStartAgent(c, { division: "ghost", cwd: "/x" })).message).toBe('unknown division "ghost". Divisions: default, frontend');
  });

  test("the project default applies in the project and below it, not elsewhere, and an explicit agent wins", async () => {
    const c = await setup();
    expect(resolveStartAgent(c, { cwd: "/work/app" })).toBe("frontend-manager");
    expect(resolveStartAgent(c, { cwd: "/work/app/packages/ui" })).toBe("frontend-manager");
    expect(resolveStartAgent(c, { cwd: "/work/application" })).toBeUndefined();
    expect(resolveStartAgent(c, { cwd: "/work/app", agent: "reviewer" })).toBe("reviewer");
    expect(divisionForStart(await loadConfig(), { cwd: "/work/app" })).toBeUndefined();
    expect(err(() => resolveStartAgent(c, { cwd: "/work/app", agent: "a", division: "frontend" })).message).toContain("cannot be combined");
  });
});
