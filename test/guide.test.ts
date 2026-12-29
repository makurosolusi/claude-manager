import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { run } from "../src/cli.ts";
import { commands } from "../src/commands/commands.registry.ts";
import { loadConfig } from "../src/config/config.store.ts";
import { pageOf, renderOverview, renderPage } from "../src/guide/guide.render.ts";
import { renderSkill, SKILL_DESCRIPTION, SKILL_DESCRIPTION_MAX } from "../src/guide/guide.skill.ts";
import { guideState } from "../src/guide/guide.state.ts";
import { TOPICS, topicOf } from "../src/guide/guide.topics.ts";
import { examples } from "../src/guide/guide.usage.ts";
import { install } from "../src/install/install.service.ts";
import { resolveTarget } from "../src/install/install.target.ts";
import { uninstall } from "../src/install/uninstall.service.ts";
import { guideTool } from "../src/mcp/mcp.guide.ts";
import { STATE } from "./guide.fixture.ts";
import questions from "./fixtures/manager.questions.json" with { type: "json" };
import { useTempHome } from "./test.home.ts";
import { bestOfRounds, speedLimit, timed } from "./perf.limit.ts";

const ctx = useTempHome();
const SID = "11111111-2222-4333-8444-555555555555"; // test-only
let log: ReturnType<typeof spyOn>;
beforeEach(() => void (log = spyOn(console, "log").mockImplementation(() => {})));
afterEach(() => void log.mockRestore());
const printed = () => String(log.mock.calls.at(-1)?.[0]);
const tree = (dir: string): string[] => (existsSync(dir) ? (readdirSync(dir, { recursive: true }) as string[]).sort() : []);

describe("guide", () => {
  test("works with nothing installed, writes nothing, and is fast", async () => {
    await guideState({ env: {}, cwd: ctx.home }); // warm the imports; the process start is the CLI's own cost
    const before = tree(ctx.home);
    const limit = speedLimit(200);
    const best = await bestOfRounds(limit, () => timed(async () => expect(await run(["guide"])).toBe(0)));
    expect(best).toBeLessThanOrEqual(limit);
    expect(tree(ctx.home)).toEqual(before);
    expect(printed()).toContain("Protection: off");
    expect(printed()).toContain("claude-manager blocks nothing for them");
    expect(printed().length).toBeLessThan(8000);
  });

  test("who: owner terminal, interactive manager, host manager; a forged id is not shown", async () => {
    const at = (env: Record<string, string>) => guideState({ env, cwd: ctx.home });
    expect((await at({})).who.role).toBe("owner");
    expect((await at({ CLAUDE_CODE_SESSION_ID: SID })).who).toMatchObject({ role: "manager", session: SID });
    expect((await at({ CLAUDE_MANAGER_HOST_SESSION: SID })).who).toMatchObject({ role: "host-manager", agent: "manager" });
    expect((await at({ CLAUDE_CODE_SESSION_ID: "x; rm -rf /" })).who.role).toBe("owner");
  });

  test("workers come from this session's heartbeats, grants from this session and the owner only", async () => {
    mkdirSync(join(ctx.app, "heartbeat", SID), { recursive: true });
    writeFileSync(join(ctx.app, "heartbeat", SID, "w1.json"), JSON.stringify({ v: 1, ts: Date.now() - 60_000, ev: "tool", type: "coder", tool: "Read" }));
    mkdirSync(join(ctx.app, "host"), { recursive: true });
    const o = (id: string, by: string) => ({ id, row: "coder", cap: "git", until: new Date(Date.now() + 60_000).toISOString(), by, reason: "TOP-SECRET" });
    writeFileSync(join(ctx.app, "host", "overlays.json"), JSON.stringify({ version: 1, overlays: [o("a", `manager:${SID}`), o("b", "owner"), o("c", "manager:other")] }));
    const s = await guideState({ env: { CLAUDE_CODE_SESSION_ID: SID }, cwd: ctx.home });
    expect(s.workers).toEqual([{ id: "w1", type: "coder", state: "working", idleMin: 1 }]);
    expect(s.grants.map((g) => g.id)).toEqual(["a", "b"]);
    expect(JSON.stringify(s)).not.toContain("TOP-SECRET");
  });

  test("a broken config is a problem line, not a failure", async () => {
    mkdirSync(ctx.app, { recursive: true });
    writeFileSync(join(ctx.app, "config.json"), "{ not json");
    const s = await guideState({ env: {}, cwd: ctx.home });
    expect(s.problems.join()).toContain("config.json could not be read");
    expect(renderOverview(s, commands)).toContain("Protection could not be read");
  });

  test("what you can do follows the state: asked, delegated, blocked, ordered", () => {
    const text = renderOverview(STATE, commands);
    expect(text).toContain("In your own calls the owner is asked for: push, delete.");
    const ordered = renderOverview({ ...STATE, protection: { ...STATE.protection, order: ["push"] } }, commands);
    expect(ordered).toContain("the owner is asked for: delete.");
    const direct = renderOverview({ ...STATE, protection: { ...STATE.protection, goesTo: "owner" } }, commands);
    expect(direct).toContain("coder: needs the owner: git, push;");
  });

  test("the overview and the skill show a working example of every way to reach the app", () => {
    const ex = examples(commands);
    for (const text of [renderOverview(STATE, commands), renderSkill(commands, "/opt/cm")]) {
      for (const key of ["protect", "config list", "usage", "open", "agents list", "managers list", "app list"]) expect(text).toContain(`claude-manager ${ex.get(key)}\n`);
    }
  });

  test("topics and commands have a page; --json; an unknown one is refused with the way back", async () => {
    for (const w of [...Object.keys(TOPICS), ...commands.map((c) => c.name)]) expect(renderPage(pageOf([w], "claude-manager", commands))).toContain("  claude-manager ");
    for (const [name, t] of Object.entries(TOPICS)) for (const a of t.aliases) expect(Object.keys(TOPICS)).toContain(topicOf(a) ?? `${name}:${a}`);
    await run(["guide", "grant", "--json"]);
    expect(JSON.parse(printed())).toMatchObject({ name: "grant" });
    await run(["guide", "--json"]);
    expect(JSON.parse(printed())).toMatchObject({ protection: { mode: "off" }, topics: expect.any(Array) });
    await expect(run(["guide", "nonsense"])).rejects.toThrow(/no guide for "nonsense"[^]*Try: /);
  });

  test("no guide text shows an unfilled ${...} placeholder", () => {
    const pages = [...Object.keys(TOPICS), ...commands.map((c) => c.name)].map((w) => [w, renderPage(pageOf([w], "claude-manager", commands))] as const);
    for (const [name, text] of [["overview", renderOverview(STATE, commands)], ["skill", renderSkill(commands, "/opt/cm")], ...pages] as const) {
      expect([name, text.includes("${")]).toEqual([name, false]);
    }
  });

  test("wrong usage prints the correct line", async () => {
    await expect(run(["grant", "unknown", "git"])).rejects.toThrow(/Try: .*grant unknown git --reason "[^"]{10,}" --risk low --reversible yes/);
    await expect(run(["grants"])).rejects.toThrow(/unknown command "grants"[^]*Try: .*grant coder git --reason/);
    await expect(run(["sleep", "nap"])).rejects.toThrow(/unknown sleep subcommand "nap"[^]*Try: .*sleep on --yes/);
    await expect(run(["stats", "--nope"])).rejects.toThrow(/Try: .*stats$/);
    await expect(run(["policy", "set"])).rejects.toThrow(/Try: .*policy set coder shell allow/);
  });

  test("the MCP tool gives the same text, and an unknown topic is a tool error", async () => {
    const tool = guideTool({ managerId: SID, project: ctx.home });
    const text = async (args: Record<string, unknown>) => JSON.stringify(await tool.handler(args));
    expect(await text({})).toContain("claude-manager host");
    expect(await text({ topic: "workers status" })).toContain("workers status");
    expect(await text({ topic: "zzz" })).toContain('"isError":true');
  });
});

describe("skill", () => {
  const path = () => join(ctx.claude, "skills", "claude-manager", "SKILL.md");
  const doInstall = async (o = {}) => install(resolveTarget("user"), await loadConfig(), o);

  test("short, valid frontmatter, every command listed, no shell injection, the absolute path named", () => {
    const text = renderSkill(commands, "/opt/cm/bin/claude-manager");
    const lines = text.split("\n");
    expect(lines.length).toBeLessThan(178); // +2: the rethink command's and guide topic's lines, +1: the speak command's line, +2: the drive command's line and its intent, +1: the tools command's line, +2: the desktop command's and guide topic's lines
    expect(lines[0]).toBe("---");
    expect(Bun.YAML.parse(lines.slice(1, lines.indexOf("---", 1)).join("\n"))).toEqual({ name: "claude-manager", description: SKILL_DESCRIPTION });
    expect(SKILL_DESCRIPTION.length).toBeLessThan(SKILL_DESCRIPTION_MAX);
    expect(SKILL_DESCRIPTION).not.toMatch(/[<>]/);
    for (const c of commands) expect(text).toContain(`- ${c.name}: ${c.summary}`);
    expect(text).not.toMatch(/(?:^|\s)!`|```!/m);
    expect(text).toContain("/opt/cm/bin/claude-manager");
    for (const word of ["claude-manager", "worker", "blocked", "sleep", "grants", "budget", "agents", "dashboard"]) expect(SKILL_DESCRIPTION).toContain(word);
  });

  test("install writes it, again is unchanged, uninstall removes it and the folders it made", async () => {
    expect((await doInstall()).find((o) => o.path === path())?.op).toBe("create");
    expect(readFileSync(path(), "utf8")).toContain("# You are the manager");
    expect((await doInstall()).find((o) => o.path === path())?.op).toBe("unchanged");
    await uninstall(resolveTarget("user"));
    expect(existsSync(join(ctx.claude, "skills"))).toBe(false);
  });

  test("an older one it wrote is regenerated", async () => {
    await doInstall();
    const m = JSON.parse(readFileSync(join(ctx.app, "manifest.json"), "utf8"));
    const rec = Object.values(m.installs as Record<string, { skill: { sha256: string } }>)[0]!;
    writeFileSync(path(), "old index");
    rec.skill.sha256 = new Bun.CryptoHasher("sha256").update("old index").digest("hex");
    writeFileSync(join(ctx.app, "manifest.json"), JSON.stringify(m));
    expect((await doInstall()).find((o) => o.path === path())?.op).toBe("update");
    expect(readFileSync(path(), "utf8")).toContain("# Commands");
  });

  test("a user's own skill of that name is never touched: not by install, --force or uninstall", async () => {
    mkdirSync(join(ctx.claude, "skills", "claude-manager"), { recursive: true });
    writeFileSync(path(), "mine");
    for (const o of [{}, { force: true }]) expect((await doInstall(o)).find((x) => x.path === path())?.op).toBe("keep-modified");
    await uninstall(resolveTarget("user"));
    expect(readFileSync(path(), "utf8")).toBe("mine");
  });

  test("one the user edited is kept by install and uninstall", async () => {
    await doInstall();
    writeFileSync(path(), "edited");
    await doInstall({ force: true });
    const ops = await uninstall(resolveTarget("user"));
    expect(ops.find((o) => o.path === path())?.op).toBe("keep-modified");
    expect(readFileSync(path(), "utf8")).toBe("edited");
  });

  test("dry run and project scope write none", async () => {
    await doInstall({ dryRun: true });
    expect(existsSync(path())).toBe(false);
    mkdirSync(join(ctx.home, "p"));
    await install(resolveTarget("project", join(ctx.home, "p")), await loadConfig());
    expect(tree(join(ctx.home, "p", ".claude")).filter((f) => f.includes("skills"))).toEqual([]);
  });
});

describe("manager question set", () => {
  const ex = examples(commands);
  test("35 questions, English and Indonesian, unique ids", () => {
    expect(new Set(questions.questions.map((q) => q.id)).size).toBe(35);
    expect(questions.questions.filter((q) => q.lang === "id").length).toBeGreaterThanOrEqual(10);
  });
  for (const q of questions.questions as { id: number; q: string; page: string; facts: string[]; commands: string[]; ifPresent?: string[]; orElse?: string[] }[]) {
    test(`${q.id}. ${q.q}`, () => {
      const text = q.page ? renderPage(pageOf(q.page.split(" "), "claude-manager", commands)) : renderOverview(STATE, commands);
      for (const fact of q.facts) expect(text).toContain(fact);
      const optional = q.ifPresent?.every((k) => ex.has(k)) ? q.ifPresent : (q.orElse ?? []);
      for (const key of [...q.commands, ...optional]) {
        expect(ex.has(key)).toBe(true);
        expect(text).toContain(`claude-manager ${ex.get(key)}`);
      }
    });
  }
});
