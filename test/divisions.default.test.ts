import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { run } from "../src/cli.ts";
import { CliError } from "../src/cli.error.ts";
import { applyConfig } from "../src/config/config.apply.ts";
import { pickDivisions } from "../src/config/config.divisions.ts";
import { type Config, loadConfig, saveConfig } from "../src/config/config.store.ts";
import {
  assignAgents, assignToDivisions, defaultRoster, dropFromRosters, removeDivision, unassignAgents, withDefaultSnapshot,
} from "../src/divisions/divisions.service.ts";
import { switchTarget } from "../src/host/manager.switch.ts";
import { PRESET_ROLES } from "../src/roles/roles.presets.ts";
import { allRoles } from "../src/roles/roles.registry.ts";
import { addRole } from "../src/roles/roles.service.ts";
import { teamOf } from "../src/statusline/statusline.team.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
const read = (name: string) => readFileSync(join(ctx.claude, "agents", `${name}.md`), "utf8");
/** Names listed under `## Team`, in order. */
const team = (body: string) => [...body.slice(body.indexOf("## Team")).split("\n\n")[0]!.matchAll(/^- \*\*([^*]+)\*\*/gm)].map((m) => m[1]);
const quiet = async (argv: string[]) => {
  const log = console.log;
  console.log = () => {};
  try {
    return await run(argv);
  } finally {
    console.log = log;
  }
};
const custom = (name: string) => ({ name, description: `${name} agent`, model: { tier: "work" as const }, tools: ["Read"] });
const errOf = (fn: () => unknown): CliError => {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(CliError);
    return e as CliError;
  }
  throw new Error("expected a CliError");
};

describe("Default snapshot", () => {
  test("takes every pool role but manager and central, disabled ones included; idempotent; [] stays []", async () => {
    const base: Config = { ...addRole(await loadConfig(), custom("ux")), disabledRoles: ["tester"] };
    const snap = withDefaultSnapshot(base);
    const roster = snap.divisions!.defaultRoster!;
    expect(roster).toEqual(allRoles(base).map((r) => r.name).filter((n) => n !== "manager" && n !== "central"));
    expect(roster).not.toContain("central");
    expect(roster).toContain("tester");
    expect(roster).toContain("ux");
    expect(roster).not.toContain("manager");
    expect(withDefaultSnapshot(snap)).toBe(snap);
    const emptied = unassignAgents(snap, "default", roster);
    expect(emptied.divisions!.defaultRoster).toEqual([]);
    expect(withDefaultSnapshot(emptied).divisions!.defaultRoster).toEqual([]);
    expect(pickDivisions(JSON.parse(JSON.stringify(emptied.divisions)))!.defaultRoster).toEqual([]);
  });

  test("the first save snapshots before the change, so a new agent joins no team", async () => {
    await applyConfig((c) => addRole(c, custom("ux")));
    const config = await loadConfig();
    expect(config.divisions!.defaultRoster).not.toContain("ux");
    expect(config.divisions!.defaultRoster).toContain("coder");
    // A later agent (a new preset or another create) does not join either: the stored roster never grows by itself.
    await applyConfig((c) => addRole(c, custom("ui")));
    expect((await loadConfig()).divisions!.defaultRoster).toEqual(config.divisions!.defaultRoster!);
  });

  test("migration leaves manager.md byte-identical, then a new agent stays off its team", async () => {
    await saveConfig({ ...addRole(await loadConfig(), custom("ux")), disabledRoles: ["tester"] });
    await quiet(["install"]);
    const before = read("manager");
    expect(team(before)).toContain("ux");
    await applyConfig((c) => c);
    expect((await loadConfig()).divisions!.defaultRoster).toContain("ux");
    expect(read("manager")).toBe(before);
    await applyConfig((c) => addRole(c, custom("ui")));
    expect(team(read("manager"))).not.toContain("ui");
    expect(read("ui")).toContain("name: ui");
  });

  test("assign and unassign work on default; built-ins render, the manager cannot join", async () => {
    await quiet(["install"]);
    await applyConfig((c) => assignAgents(unassignAgents(addRole(c, custom("ux")), "default", ["coder"]), "default", ["ux", "Explore"]).config);
    expect(team(read("manager"))).toEqual(expect.arrayContaining(["ux", "Explore"]));
    expect(team(read("manager"))).not.toContain("coder");
    const snap = withDefaultSnapshot(await loadConfig());
    expect(errOf(() => assignAgents(snap, "default", ["manager"])).message).toContain("cannot be on its own");
  });

  test("removeDivision(default) is a conflict; unknown ids in assignToDivisions are 404", async () => {
    const config = await loadConfig();
    expect(errOf(() => removeDivision(config, "default")).reason).toBe("conflict");
    expect(errOf(() => assignToDivisions(addRole(config, custom("ux")), "ux", ["nope"])).reason).toBe("not_found");
    expect(errOf(() => assignToDivisions(config, "ux", "default")).reason).toBe("invalid");
  });

  test("dropFromRosters clears defaultRoster; removeDivision keeps it", async () => {
    const snap = withDefaultSnapshot(addRole(await loadConfig(), custom("ux")));
    const on = assignAgents(snap, "default", ["ux"]).config;
    expect(dropFromRosters(on, "ux").divisions!.defaultRoster).not.toContain("ux");
    const withDiv = { ...on, divisions: { ...on.divisions!, list: [{ id: "web", name: "Web", purpose: "", manager: "manager", roster: [] }] } };
    expect(removeDivision(withDiv, "web").divisions!.defaultRoster).toEqual(on.divisions!.defaultRoster!);
  });
});

describe("install stores the snapshot", () => {
  test("a legacy config plus install writes defaultRoster; a preset added later is not on Default", async () => {
    expect((await loadConfig()).divisions).toBeUndefined();
    await quiet(["install"]);
    const stored = (await loadConfig()).divisions!.defaultRoster!;
    expect(stored).toContain("coder");
    expect(stored).not.toContain("manager");
    // test-only: a preset that a later release ships
    PRESET_ROLES.push({ ...PRESET_ROLES.find((r) => r.name === "coder")!, name: "newbie", description: "A preset from a later release" });
    try {
      await quiet(["install"]);
      expect((await loadConfig()).divisions!.defaultRoster).toEqual(stored);
      expect(read("newbie")).toContain("name: newbie");
      expect(team(read("manager"))).not.toContain("newbie");
      expect(teamOf("manager", await loadConfig())!.agents).not.toContain("newbie");
    } finally {
      PRESET_ROLES.pop();
    }
  });
});

describe("readers follow the roster", () => {
  test("statusline, switch and divisions list show the stored Default team without disabled roles", async () => {
    const config: Config = { ...(await loadConfig()), disabledRoles: ["tester"], divisions: { list: [], defaultRoster: ["coder", "tester", "Explore"] } };
    expect(teamOf("manager", config)).toEqual({ division: "Default", agents: ["coder", "Explore"] });
    expect(switchTarget(config, "default").roster).toEqual(["coder", "Explore"]);
    expect(defaultRoster(config)).toEqual(["coder", "tester", "Explore"]);
    await saveConfig(config);
    const lines: string[] = [];
    const log = console.log;
    console.log = (l: string) => void lines.push(l);
    try {
      await run(["divisions"]);
    } finally {
      console.log = log;
    }
    expect(lines.join("\n")).toContain("default  Default  3 agents  agent: manager\n  roster: coder, tester, Explore");
  });
});
