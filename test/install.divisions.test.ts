import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Config, loadConfig } from "../src/config/config.store.ts";
import { addDivision, removeDivision, updateDivision } from "../src/divisions/divisions.service.ts";
import { install } from "../src/install/install.service.ts";
import { resolveTarget } from "../src/install/install.target.ts";
import { sha256 } from "../src/storage/json.file.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
const agentsDir = () => join(ctx.claude, "agents");
const agentFile = (name: string) => join(agentsDir(), `${name}.md`);
const read = (name: string) => readFileSync(agentFile(name), "utf8");
const run = async (config: Config) => install(resolveTarget("user"), config);
/** Names listed under `## Team`, in order. */
const team = (body: string) => [...body.slice(body.indexOf("## Team")).split("\n\n")[0]!.matchAll(/^- \*\*([^*]+)\*\*/gm)].map((m) => m[1]);

/** sha256 of today's manager.md with default config (update only when the manager prompt itself changes on purpose). */
const MANAGER_MD_SHA = "6528f8fa3afabdb347cbaab2596991edb1248641b26fdb94faf8936947f3d42f"; // re-pinned: a note per request (T-2764), short notes and named steps (6c2c2d91b),critic lessons (065c41b9), option pictures, picture titles (T-1863), briefs that fit the model (T-1901), discussing a matter again (T-1932), thinking again instead of patching (de3ae330b, 517fb0afb), agents ask less (T-2578), light requests first (T-2711)

describe("install with divisions", () => {
  test("no divisions key: manager.md is byte-identical to the snapshot and no extra files appear", async () => {
    await run(await loadConfig());
    expect(sha256(read("manager"))).toBe(MANAGER_MD_SHA);
    expect(team(read("manager"))).not.toContain("central");
    expect(readdirSync(agentsDir())).toHaveLength(14);
  });

  test("manager.md routes the owner's catat to Notes, ingatkan to a reminder, brain to the brain", async () => {
    await run(await loadConfig());
    const body = read("manager");
    expect(body).toContain("save it to your brain (`claude-manager brain add");
    expect(body).toContain("a copy in his Notes so he can review it");
    expect(body).toContain("go to his Notes (`claude-manager app change notes.create");
    expect(body).toContain("to a reminder (`claude-manager remind add");
    expect(body).toContain("open_link page notes");
  });

  test("manager.md tells the manager to re-check live state before asking the owner", async () => {
    await run(await loadConfig());
    const body = read("manager");
    expect(body).toContain("Before you ask the owner or list items for him");
    expect(body).toContain("re-check each one's live state");
    expect(body).toContain("facts as of when written, not orders: re-check, then act");
  });

  test("manager.md asks for time estimates from measured run times", async () => {
    await run(await loadConfig());
    const body = read("manager");
    expect(body).toContain("workers stats");
    expect(body).toContain("a measured range (`claude-manager workers stats`; no data: say so)");
  });

  test("explicit divisions leave manager.md untouched", async () => {
    const { config } = addDivision(await loadConfig(), { id: "frontend", template: "frontend" });
    await run(config);
    expect(sha256(read("manager"))).toBe(MANAGER_MD_SHA);
  });

  test("Frontend renders Agent(<roster>) and a Team section with exactly those names", async () => {
    const { config } = addDivision(await loadConfig(), { id: "frontend", template: "frontend" });
    await run(config);
    const body = read("frontend-manager");
    expect(body).toContain("name: frontend-manager\n");
    expect(body).toMatch(/^tools: Agent\(architect, coder, tester, reviewer, writer, Explore\), Read, Grep, Glob, Bash, Write, Edit,/m);
    expect(team(body)).toEqual(["architect", "coder", "tester", "reviewer", "writer", "Explore"]);
    expect(body).toContain("## Team (6 workers)");
    expect(body).toContain("## Division: Frontend");
    expect(body).not.toContain("**releaser**");
  });

  test("a disabled role is absent from every rendered roster but keeps its membership", async () => {
    const base = await loadConfig();
    const { config } = addDivision({ ...base, disabledRoles: ["tester"] }, { id: "frontend", template: "frontend" });
    expect(config.divisions!.list[0]!.roster).toContain("tester"); // membership kept
    await run(config);
    const body = read("frontend-manager");
    expect(body).toContain("Agent(architect, coder, reviewer, writer, Explore)");
    expect(team(body)).not.toContain("tester");
    expect(team(read("manager"))).not.toContain("tester");
  });

  test("an empty roster drops the Agent tool instead of rendering Agent()", async () => {
    await run(addDivision(await loadConfig(), { id: "empty" }).config);
    expect(read("empty-manager").match(/^tools: .*$/m)![0]).not.toContain("Agent");
  });

  test("security division: no scope means no red work; a scope is quoted for red agents", async () => {
    const base = await loadConfig();
    const custom: Config = { ...base, customRoles: { pentester: { tier: "work", description: "Red team", tools: ["Read"] } } };
    const sec = addDivision(custom, { id: "sec", template: "security" }).config;
    expect(sec.divisions!.list[0]!.roster).toEqual(["reviewer"]); // pentester is a slot: not assigned automatically
    const withRed = { ...sec, divisions: { list: [{ ...sec.divisions!.list[0]!, roster: ["reviewer", "pentester"] }] } };
    await run(withRed);
    expect(read("sec-manager")).toContain("No owner-approved written scope is set for this division. Give red agents no work");
    await run(updateDivision(withRed, "sec", { scope: "Only staging.example.test until 2026-12-31" }));
    const body = read("sec-manager");
    expect(body).toContain("Only staging.example.test until 2026-12-31");
    expect(body).toContain("Quote this scope verbatim");
    expect(body).not.toContain("Give red agents no work");
  });

  test("a division whose manager lost the Agent tool fails the install with the division named", async () => {
    const { config } = addDivision(await loadConfig(), { id: "x" });
    const broken = { ...config, disabledRoles: ["manager"] };
    await expect(run(broken)).rejects.toThrow('division "x": manager "manager"');
  });

  test("removing a division deletes its unedited manager file", async () => {
    const { config } = addDivision(await loadConfig(), { id: "docs", template: "docs" });
    await run(config);
    expect(existsSync(agentFile("docs-manager"))).toBe(true);
    const ops = await run(removeDivision(config, "docs"));
    expect(existsSync(agentFile("docs-manager"))).toBe(false);
    expect(ops).toContainEqual({ path: agentFile("docs-manager"), op: "remove" });
  });

  test("removing a division keeps an edited manager file and reports it", async () => {
    const { config } = addDivision(await loadConfig(), { id: "docs", template: "docs" });
    await run(config);
    writeFileSync(agentFile("docs-manager"), `${read("docs-manager")}\nmy own note\n`);
    const ops = await run(removeDivision(config, "docs"));
    expect(read("docs-manager")).toContain("my own note");
    expect(ops).toContainEqual({ path: agentFile("docs-manager"), op: "keep-modified" });
  });

  test("an owner file with the division manager's name is a conflict, not overwritten", async () => {
    const { config } = addDivision(await loadConfig(), { id: "docs", template: "docs" });
    mkdirSync(agentsDir(), { recursive: true });
    writeFileSync(agentFile("docs-manager"), "---\nname: docs-manager\n---\nmine\n");
    await expect(run(config)).rejects.toThrow("not managed by claude-manager");
    expect(read("docs-manager")).toContain("mine");
  });
});
