import { beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { effectivePolicy, extraPathsSnapshot } from "../src/policy/policy.effective.ts";
import { parseSnapshot } from "../src/policy/policy.eval.ts";
import { assertExtraPaths, globToRe, migrateExtraPaths } from "../src/policy/policy.extrapaths.ts";
import { migratePolicy, setExtraPaths } from "../src/policy/policy.service.ts";
import { decide } from "../src/policy/policy.eval.ts";
import { nodePolicyFs } from "../src/policy/policy.eval.paths.ts";
import { DEMOTED_NOTE, workerIdentity } from "../src/policy/policy.identity.ts";
import type { PolicyConfig, PolicySnapshot } from "../src/policy/policy.types.ts";
import { baseConfig, policyConfig, snapshotFor, useProject } from "./policy.eval.fixture.ts";

const { ctx, write, call } = useProject();
/** The user-scope agent file `claude-manager install` writes; extraPaths apply only with it. */
const stewardAgent = () => join(ctx.home, ".claude", "agents", "steward.md");
beforeEach(() => write(stewardAgent()));

/** Balanced snapshot with the compiled extraPaths, as compileSnapshot builds it. */
const SET = ["~/.claude/projects/*/memory/**", "**/CLAUDE.local.md", "**/CLAUDE.md", "~/.claude/CLAUDE.md"]; // the owner turned it on
const OLD = [...SET].reverse(); // the earlier default, as stored
function stewardSnap(extraPaths: PolicyConfig["extraPaths"] = { steward: SET }): PolicySnapshot {
  const policy = { ...policyConfig("balanced"), extraPaths };
  const snap = snapshotFor("balanced", {}, { workersAskManager: true });
  return { ...snap, extraPaths: extraPathsSnapshot(effectivePolicy({ ...baseConfig(), policy })) };
}
const edit = (snap: PolicySnapshot, role: string, path: string) => call(snap, role, "Edit", { file_path: path });
const claudeMd = () => join(ctx.home, ".claude", "CLAUDE.md");

describe("steward row and extraPaths", () => {
  test("by default the steward has no path outside the project", () => {
    expect(extraPathsSnapshot(effectivePolicy({ ...baseConfig(), policy: policyConfig("balanced") }))).toBeUndefined();
    const snap = stewardSnap({});
    write(claudeMd());
    for (const p of [claudeMd(), join(ctx.home, ".claude/projects/-p/memory/MEMORY.md"), join(ctx.outside, "repo", "CLAUDE.md")]) {
      expect([p, edit(snap, "steward", p).rule]).toEqual([p, "to-manager:outside-project"]);
      expect([p, call(snap, "steward", "Read", { file_path: p }).decision]).toEqual([p, "deny"]);
    }
    expect(edit(snap, "steward", join(ctx.project, "CLAUDE.md")).decision).toBe("allow");
    expect(workerIdentity(snap, { agent_type: "steward", cwd: ctx.project }, { HOME: ctx.home, CLAUDE_PROJECT_DIR: ctx.project })).not.toContain("Also allowed outside the project");
  });

  test("turned on, the steward edits and reads ~/.claude/CLAUDE.md, memory and a dated backup: allow", () => {
    const snap = stewardSnap();
    write(claudeMd());
    expect(edit(snap, "steward", claudeMd())).toMatchObject({ decision: "allow", rule: "role:steward.edit" });
    expect(call(snap, "steward", "Read", { file_path: claudeMd() }).decision).toBe("allow");
    expect(edit(snap, "steward", `${claudeMd()}.bak-2026-11-30`).decision).toBe("allow");
    expect(edit(snap, "steward", `${claudeMd()}.bak-2026-11-30-2`).decision).toBe("allow");
    expect(edit(snap, "steward", join(ctx.home, ".claude/projects/-p/memory/MEMORY.md")).decision).toBe("allow");
    expect(edit(snap, "steward", join(ctx.outside, "repo", "CLAUDE.local.md")).decision).toBe("allow");
    expect(edit(snap, "steward", join(ctx.outside, "repo", ".claude", "CLAUDE.md")).decision).toBe("allow");
  });

  test("that set leaves out agents, commands and skills (they run code)", () => {
    const snap = stewardSnap();
    for (const p of [".claude/agents/x.md", ".claude/commands/x.md", ".claude/skills/s/SKILL.md"]) {
      expect([p, edit(snap, "steward", join(ctx.home, p)).decision]).toEqual([p, "deny"]);
    }
  });

  test("a project-scope .claude/agents/steward.md overrides ours: the call runs as unknown, not steward", () => {
    const snap = stewardSnap();
    write(claudeMd());
    expect(edit(snap, "steward", claudeMd()).decision).toBe("allow");
    write(join(ctx.project, ".claude", "agents", "steward.md"));
    expect(edit(snap, "steward", claudeMd())).toMatchObject({ decision: "deny", row: "unknown" });
    // Above the project dir too (Claude Code walks up), and as the main session started with --agent steward.
    rmSync(join(ctx.project, ".claude"), { recursive: true });
    write(join(ctx.root, ".claude", "agents", "steward.md"));
    expect(edit(snap, "steward", claudeMd()).row).toBe("unknown");
  });

  test("no user-scope ~/.claude/agents/steward.md: unknown row", () => {
    rmSync(stewardAgent());
    write(claudeMd());
    expect(edit(stewardSnap(), "steward", claudeMd())).toMatchObject({ decision: "deny", row: "unknown" });
  });

  test("exclusion bypasses: repeated backups, state-file backups, .git/hooks, credential files, installed agents: deny", () => {
    const snap = stewardSnap({ steward: ["~/*", "~/.claude/**", "/**"] }); // broad on purpose (decide doesn't validate)
    const paths = [
      ".claude/.credentials.json.bak-2026-11-30.bak-2026-12-01", ".claude.json.backup.1", ".claude/backups/x.json",
      "repo/.git/hooks/pre-commit", ".npmrc", "repo/.npmrc", ".netrc", ".pypirc", ".config/gh/hosts.yml", ".kube/config",
      ".docker/config.json", ".aws/credentials", ".ssh/config", ".gnupg/pubring.kbx", ".claude/agents/steward.md",
      ".claude/agents/coder.md", "repo/.claude/agents/x.md", "repo/.claude/settings.json",
    ];
    for (const p of paths) expect([p, edit(snap, "steward", join(ctx.home, p)).decision]).toEqual([p, "deny"]);
    expect(edit(snap, "steward", join(ctx.home, ".claude/agents/mine.md")).decision).toBe("allow"); // the owner's own agent
  });

  const OLDER = [...OLD, "~/.claude/agents/**", "~/.claude/commands/**", "~/.claude/skills/**"];
  test.each([["the last default", OLD], ["the one before", OLDER]])("migration: a stored copy of %s is emptied", (_name, old) => {
    const migrated = migratePolicy({ ...baseConfig(), policy: { ...policyConfig("balanced"), extraPaths: { steward: old, coder: ["~/x"] } } }, new Date());
    expect(migrated.config.policy!.extraPaths).toEqual({ steward: [], coder: ["~/x"] });
    expect(stewardSnap({ steward: old }).extraPaths).toBeUndefined(); // compile follows it before any migration
    expect(migrateExtraPaths({ coder: old })).toEqual({ coder: old }); // only the steward had a default
  });

  test("migration keeps a custom list, an explicit none and no list", () => {
    const maps: PolicyConfig["extraPaths"][] = [{ steward: [...OLDER, "~/notes/**"] }, { steward: OLD.slice(1) }, { steward: [] }, {}, undefined];
    for (const map of maps) expect(migrateExtraPaths(map)).toEqual(map);
  });

  test("the old default typed by the owner now is a choice: stored so that migration keeps it", () => {
    for (const list of [OLD, OLDER]) {
      const chosen = setExtraPaths({ ...baseConfig(), policy: policyConfig("balanced") }, "steward", list);
      const kept = migratePolicy(chosen, new Date()).config.policy!.extraPaths!.steward!;
      expect([...kept].sort()).toEqual([...list].sort());
      expect(setExtraPaths(chosen, "steward", null).policy!.extraPaths).toBeUndefined();
    }
  });

  test("assertExtraPaths refuses catch-all globs", () => {
    for (const g of ["**", "/**", "~/**", "~", "/", "~/**/x", "/**/CLAUDE.md", "**/**"]) expect(() => assertExtraPaths([g])).toThrow(/reaches everything|must start/);
    expect(() => assertExtraPaths(["**/CLAUDE.md", "~/.claude/agents/**"])).not.toThrow();
  });

  test("coder editing the same path is still sent to its manager", () => {
    const r = edit(stewardSnap(), "coder", claudeMd());
    expect(r).toMatchObject({ decision: "deny", rule: "to-manager:outside-project" });
  });

  test("steward on settings, credentials, ~/.claude.json, ~/.claude-manager or a secret: deny", () => {
    const snap = stewardSnap({ steward: ["~/**"] }); // even a glob that reaches everything under HOME
    for (const p of [".claude/settings.json", ".claude/settings.local.json", ".claude/.credentials.json", ".claude.json", ".claude-manager/x", ".env", ".ssh/id_rsa"]) {
      const r = edit(snap, "steward", join(ctx.home, p));
      expect([p, r.decision]).toEqual([p, "deny"]);
    }
    expect(edit(snap, "steward", join(ctx.home, "notes.md")).decision).toBe("allow"); // the glob itself works
  });

  test("the .. and symlink escapes: deny", () => {
    const snap = stewardSnap();
    write(claudeMd());
    write(join(ctx.home, ".claude", "settings.json"), "{}");
    expect(edit(snap, "steward", `${claudeMd()}/../settings.json`).decision).toBe("deny");
    // A link at an allowed name aimed at settings, a secret or a plain outside file.
    const agents = join(ctx.home, ".claude", "agents");
    mkdirSync(agents, { recursive: true });
    write(join(ctx.outside, "plain.txt"));
    symlinkSync(join(ctx.home, ".claude", "settings.json"), join(agents, "a.md"));
    symlinkSync(join(ctx.outside, "plain.txt"), join(agents, "b.md"));
    symlinkSync(ctx.outside, join(agents, "dir"));
    expect(edit(snap, "steward", join(agents, "a.md")).decision).toBe("deny");
    expect(edit(snap, "steward", join(agents, "b.md")).decision).toBe("deny");
    expect(edit(snap, "steward", join(agents, "dir", "plain.txt")).decision).toBe("deny");
    expect(edit(snap, "steward", join(agents, "dir", "..", "..", "settings.json")).decision).toBe("deny");
  });

  test("steward shell asks its manager; secrets and control are deny cells", () => {
    const snap = stewardSnap();
    expect(snap.matrix.steward).toMatchObject({ read: "allow", edit: "allow", shell: "ask", secrets: "deny", control: "deny", delete: "ask", push: "ask" });
    expect(call(snap, "steward", "Bash", { command: "ls -la" })).toMatchObject({ decision: "deny", rule: "to-manager:role:steward.shell" });
  });

  test("an owner override replaces the default; [] means none", () => {
    expect(edit(stewardSnap({ steward: [] }), "steward", claudeMd()).decision).toBe("deny");
    write(join(ctx.home, ".claude", "agents", "coder.md")); // any row with extraPaths needs its user-scope agent
    const coder = stewardSnap({ coder: ["~/.claude/CLAUDE.md"] });
    expect(edit(coder, "coder", claudeMd()).decision).toBe("allow");
  });

  test("globs compile to anchored regexes; bad globs are refused; the snapshot round-trips", () => {
    expect(new RegExp(globToRe("**/CLAUDE.md")).test("/a/b/CLAUDE.md")).toBe(true);
    expect(new RegExp(globToRe("**/CLAUDE.md")).test("/a/b/CLAUDE.md.x")).toBe(false);
    expect(new RegExp(globToRe("~/.claude/projects/*/memory/**")).test("~/.claude/projects/p/memory/a/b.md")).toBe(true);
    expect(new RegExp(globToRe("~/.claude/projects/*/memory/**")).test("~/.claude/projects/p/q/memory/a")).toBe(false);
    for (const bad of ["relative/x", "~/../x", "/a/{b,c}", "/a/[x]", ""]) expect(() => assertExtraPaths([bad])).toThrow();
    const snap = stewardSnap();
    expect(parseSnapshot(JSON.stringify(snap)).extraPaths?.steward?.at(-1)).toEqual({ glob: "~/.claude/CLAUDE.md", re: "^~/\\.claude/CLAUDE\\.md$" });
    expect(() => parseSnapshot(JSON.stringify({ ...snap, extraPaths: { steward: [{ glob: "x", re: "(" }] } }))).toThrow(/extraPaths|Invalid/);
  });

  test("the steward's identity lists its extra paths", () => {
    const text = workerIdentity(stewardSnap(), { agent_type: "steward", cwd: ctx.project }, { HOME: ctx.home, CLAUDE_PROJECT_DIR: ctx.project });
    expect(text).toContain(`Also allowed outside the project (read/edit): ${SET.join(", ")}`);
    expect(text).not.toContain(DEMOTED_NOTE);
  });

  test("demoted steward: identity shows the unknown row, the note, and no extra paths", () => {
    for (const setup of [() => rmSync(stewardAgent()), () => write(join(ctx.project, ".claude", "agents", "steward.md"))]) {
      setup();
      const text = workerIdentity(stewardSnap(), { agent_type: "steward", cwd: ctx.project }, { HOME: ctx.home, CLAUDE_PROJECT_DIR: ctx.project });
      expect(text).toContain("(policy row: unknown)");
      expect(text).toContain(DEMOTED_NOTE);
      expect(text).not.toContain("Also allowed outside the project");
      write(stewardAgent());
      rmSync(join(ctx.project, ".claude"), { recursive: true, force: true });
    }
  });

  test("CLAUDE_CONFIG_DIR: agent installed there allows the steward; none there runs as unknown", () => {
    const cfg = join(ctx.outside, "cfg");
    const env = { HOME: ctx.home, CLAUDE_CONFIG_DIR: cfg, CLAUDE_PROJECT_DIR: ctx.project };
    const run = (path: string) => decide({ agent_id: "a1", agent_type: "steward", tool_name: "Edit", tool_input: { file_path: path }, cwd: ctx.project }, stewardSnap(), nodePolicyFs, env);
    write(join(cfg, "CLAUDE.md"));
    write(join(cfg, "projects/-p/memory/MEMORY.md"));
    write(join(cfg, "agents", "steward.md"));
    expect(run(join(cfg, "CLAUDE.md"))).toMatchObject({ decision: "allow", row: "steward" });
    expect(run(join(cfg, "projects/-p/memory/MEMORY.md")).decision).toBe("allow");
    // Hard exclusions follow the config dir: installed agent files and settings stay out.
    expect(run(join(cfg, "agents", "steward.md")).decision).toBe("deny");
    expect(run(join(cfg, "settings.json")).decision).toBe("deny");
    expect(workerIdentity(stewardSnap(), { agent_type: "steward", cwd: ctx.project }, env)).not.toContain(DEMOTED_NOTE);
    // The agent only under $HOME/.claude (not the configured dir): unknown.
    rmSync(join(cfg, "agents", "steward.md"));
    expect(run(join(cfg, "CLAUDE.md"))).toMatchObject({ decision: "deny", row: "unknown" });
  });
});
