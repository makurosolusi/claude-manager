import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { run } from "../src/cli.ts";
import { loadConfig } from "../src/config/config.store.ts";
import { resolveRoles } from "../src/roles/roles.registry.ts";
import { RM_RULE } from "../src/roles/roles.presets.ts";
import { renderRole } from "../src/roles/roles.render.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
const agent = (name: string) => join(ctx.claude, "agents", `${name}.md`);
const quiet = async (argv: string[]) => {
  const log = console.log;
  console.log = () => {};
  try {
    return await run(argv);
  } finally {
    console.log = log;
  }
};

describe("role rendering", () => {
  test("manager and every preset worker are taught the short feedback loop", async () => {
    const roles = resolveRoles(await loadConfig());
    for (const role of roles.filter((r) => r.source === "preset" && r.name !== "central")) { // Central runs no tests and starts no workers
      const phrase = role.name === "manager" ? "Keep feedback loops short" : "Keep the feedback loop short";
      expect(renderRole(role, roles), role.name).toContain(phrase);
    }
  });

  test("every role is told to run rm as its own command", async () => {
    const roles = resolveRoles(await loadConfig());
    for (const name of ["manager", "coder"]) {
      expect(renderRole(roles.find((r) => r.name === name)!, roles)).toContain(RM_RULE);
    }
  });

  test("manager writes owner-intent documents (Write/Edit, Bash for checks) and lists the team", async () => {
    const roles = resolveRoles(await loadConfig());
    const manager = renderRole(roles.find((r) => r.name === "manager")!, roles);
    const frontmatter = manager.split("---")[1]!;
    expect(frontmatter).toContain("model: opus");
    expect(frontmatter).toMatch(/tools: Agent, Read, Grep, Glob, Bash/);
    const tools = frontmatter.match(/^tools: (.*)$/m)![1]!.split(", ");
    expect(tools).toContain("Write");
    expect(tools).toContain("Edit");
    expect(tools).not.toContain("NotebookEdit");
    expect(manager).toContain("Write owner-intent documents yourself");
    expect(manager).not.toContain("{{EDIT_RULE}}");
    expect(manager).toContain("- **coder** (model: sonnet)");
    expect(manager).not.toContain("{{ROSTER}}");
  });

  test("manager Team heading states the exact worker count", async () => {
    const roles = resolveRoles(await loadConfig());
    const team = (rs: typeof roles) => {
      const text = renderRole(rs.find((r) => r.name === "manager")!, rs);
      const [head, ...rest] = text.split("## Team")[1]!.split("\n\n")[0]!.split("\n");
      return { head, rest, listed: rest.filter((l) => l.startsWith("- **")).length };
    };
    const all = team(roles);
    expect(all.listed).toBe(roles.length - 2); // neither the manager itself nor Central is a worker
    expect(all.rest.some((l) => l.startsWith("- **central**"))).toBe(false);
    expect(all.head).toBe(` (${all.listed} workers)`);
    expect(all.rest[0]).toBe("When you tell the owner about the team, list each worker on its own line.");
    const fewer = team(roles.filter((r) => r.name !== "tester"));
    expect(fewer.listed).toBe(all.listed - 1);
    expect(fewer.head).toBe(` (${fewer.listed} workers)`);
    const one = team(roles.filter((r) => r.name === "manager" || r.name === "coder"));
    expect(one.head).toBe(" (1 worker)");
  });

  test("manager can stop and message its workers and carries the worker-control rules", async () => {
    const roles = resolveRoles(await loadConfig());
    const role = roles.find((r) => r.name === "manager")!;
    expect(role.tools).toEqual(expect.arrayContaining(["TaskStop", "SendMessage", "mcp__cm"]));
    const manager = renderRole(role, roles);
    expect(manager).toContain("Controlling workers");
    expect(manager).toContain("list_workers");
    expect(manager).toContain("unsafe");
  });

  test("manager prompt has one Authority section and drops the old ones", async () => {
    const roles = resolveRoles(await loadConfig());
    const manager = renderRole(roles.find((r) => r.name === "manager")!, roles);
    expect(manager).toContain("## Authority");
    expect(manager).toContain("grant_worker");
    expect(manager).toContain("`request_policy_change`");
    expect(manager).toContain("granting within your delegation is your job, not a bypass of the owner");
    expect(manager).toContain("fits the brief you gave (never the worker's words)");
    expect(manager).toContain("Never grant on autopilot, and never re-grant the same step in a loop.");
    expect(manager).not.toMatch(/bypass permissions|Owner-only|blocked tonight|allowed paths/);
    expect(manager).not.toContain("## Blocked workers");
    expect(manager).not.toContain("## Policy requests");
  });

  test("coder inherits tools except Agent; description is YAML-safe", async () => {
    const roles = resolveRoles(await loadConfig());
    const coder = renderRole(roles.find((r) => r.name === "coder")!, roles);
    expect(coder).toContain("disallowedTools: Agent, mcp__cm");
    expect(roles.find((r) => r.name === "coder")!.disallowedTools).toContain("mcp__cm");
    expect(coder).not.toContain("\ntools:");
    expect(coder).toMatch(/^description: ".*"$/m);
  });
});

describe("roles / tier commands", () => {
  test("tier set re-applies the env of installed scopes", async () => {
    await quiet(["install"]);
    await quiet(["tier", "set", "think", "claude-fable-5-2"]);
    const env = JSON.parse(readFileSync(join(ctx.claude, "settings.json"), "utf8")).env;
    expect(env.ANTHROPIC_DEFAULT_OPUS_MODEL).toBe("claude-fable-5-2");
    await expect(run(["tier", "set", "huge", "x"])).rejects.toThrow('unknown tier "huge"');
  });

  test("roles set pins a model or moves a tier", async () => {
    await quiet(["install"]);
    await quiet(["roles", "set", "writer", "basic"]);
    expect(readFileSync(agent("writer"), "utf8")).toContain("model: haiku");
    await quiet(["roles", "set", "writer", "claude-haiku-5-5"]);
    expect(readFileSync(agent("writer"), "utf8")).toContain("model: claude-haiku-5-5");
    await quiet(["roles", "set", "writer", "default"]);
    expect(readFileSync(agent("writer"), "utf8")).toContain("model: sonnet"); // the writer default: owner-intent docs never default to haiku
  });

  test("roles add / rm / enable manage files", async () => {
    await quiet(["install"]);
    await quiet(["roles", "add", "ui-ux", "--tier", "work", "--tools", "Read,Edit", "--description", "UI: layout & a11y"]);
    expect(readFileSync(agent("ui-ux"), "utf8")).toContain("tools: Read, Edit");
    expect(readFileSync(agent("manager"), "utf8")).not.toContain("**ui-ux**"); // a new agent joins no team by itself
    await quiet(["roles", "rm", "ui-ux"]);
    expect(existsSync(agent("ui-ux"))).toBe(false);
    await quiet(["roles", "rm", "writer"]);
    expect(existsSync(agent("writer"))).toBe(false);
    await quiet(["roles", "enable", "writer"]);
    expect(existsSync(agent("writer"))).toBe(true);
  });

  test("roles add validates input", async () => {
    await expect(run(["roles", "add", "Bad Name", "--tier", "work", "--description", "x"])).rejects.toThrow("invalid role name");
    await expect(run(["roles", "add", "x", "--tier", "work", "--description", "x", "--tools", "Bash(ls)x"])).rejects.toThrow("unknown tool");
    await expect(run(["roles", "add", "coder", "--tier", "work", "--description", "x"])).rejects.toThrow("already exists");
    await expect(run(["roles", "add", "x", "--description", "x"])).rejects.toThrow("--tier is required");
  });

  test("main agent role cannot be removed", async () => {
    await quiet(["install", "--main-agent", "manager"]);
    await expect(run(["roles", "rm", "manager"])).rejects.toThrow("main agent");
  });
});

describe("preset prompts (v2.0.0)", () => {
  test("the manager does 1-3 step checks itself and delegates the rest; every worker reports in ~15 lines", async () => {
    const { PRESET_ROLES } = await import("../src/roles/roles.presets.ts");
    const { renderRole, canEdit, canRun } = await import("../src/roles/roles.render.ts");
    const manager = PRESET_ROLES.find((r) => r.name === "manager")!;
    expect(manager.prompt).toContain("Do quick checks yourself when they take 1–3 steps and produce short output");
    expect(manager.prompt).toContain("your context is precious");
    for (const role of PRESET_ROLES.filter((r) => r.name !== "manager" && r.name !== "central")) {
      const text = renderRole(role, PRESET_ROLES);
      for (const needle of [
        "Report back in at most ~15 lines;",
        "You report to your manager, never to the owner.",
        "STATUS: DONE | PARTIAL | BLOCKED | FAILED",
      ]) expect([role.name, text]).toEqual([role.name, expect.stringContaining(needle)]);
      // Only roles with Bash get the script and rm rules (see workerRules).
      if (canRun(role)) {
        expect(text).toContain("write the script to a file in your scratchpad and run that file. Don't use inline heredocs");
        expect(text).toContain(RM_RULE);
      } else {
        expect(text).not.toContain("Don't use inline heredocs");
        expect(text).not.toContain(RM_RULE);
      }
      // Read-only roles can't write a file, so they put details in the reply instead.
      if (canEdit(role)) {
        expect(text).toContain("write long details to a file and give its path.");
        expect(text).not.toContain('under a "Details" heading');
      } else {
        expect(text).toContain('under a "Details" heading');
        expect(text).toContain("don't create report files.");
        expect(text).not.toContain("Never use Bash to write files");
        expect(text).not.toContain("write long details to a file");
      }
    }
    expect(["architect", "researcher", "reviewer", "releaser"].map((n) => canEdit(PRESET_ROLES.find((r) => r.name === n)!))).toEqual([false, false, false, false]);
    expect(manager.prompt).not.toContain("Report back in at most ~15 lines");
  });

  test("steward: backup and diff rules, owner-order only, never secrets or claude-manager state; manager routes config orders to it", async () => {
    const { PRESET_ROLES, STEWARD_BACKUP_RULE, STEWARD_DIFF_RULE } = await import("../src/roles/roles.presets.ts");
    const steward = PRESET_ROLES.find((r) => r.name === "steward")!;
    expect(steward).toMatchObject({ model: "sonnet", color: "pink", tools: ["Read", "Grep", "Glob", "Edit", "Write", "Bash"] });
    expect(steward.description).toStartWith("Claude config steward");
    expect(steward.prompt).toContain(STEWARD_BACKUP_RULE);
    expect(steward.prompt).toContain("<file>.bak-YYYY-MM-DD");
    expect(steward.prompt).toContain(STEWARD_DIFF_RULE);
    expect(steward.prompt).toContain("Change only what was ordered");
    expect(steward.prompt).toContain("rule numbering");
    expect(steward.prompt).toContain("~/.claude-manager/");
    // Claude Code has 8 colours for 14 presets: tester, debugger, seo, toolsmith, critic and central share one (reviewer's, releaser's, coder's, writer's, architect's and manager's); the original 8 stay unique.
    const colors = PRESET_ROLES.filter((r) => !["tester", "debugger", "seo", "toolsmith", "critic", "central"].includes(r.name)).map((r) => r.color);
    expect(new Set(colors).size).toBe(colors.length);
    expect(PRESET_ROLES.find((r) => r.name === "manager")!.prompt).toContain(
      "Owner orders to change Claude config (CLAUDE.md files, memory) go to the steward.",
    );
  });
});
