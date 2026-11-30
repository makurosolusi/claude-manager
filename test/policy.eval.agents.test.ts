import { beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { mayDefine } from "../src/policy/policy.eval.agents.ts";
import { decide, nodePolicyFs, promptRule } from "../src/policy/policy.eval.ts";
import { effectivePolicy, extraPathsSnapshot } from "../src/policy/policy.effective.ts";
import type { HookInput, PolicyEnv } from "../src/policy/policy.types.ts";
import { baseConfig, policyConfig, snapshotFor, useProject } from "./policy.eval.fixture.ts";

// r160: a project agent declares any `name:` in any file, so extraPaths need every agent file ruled out.
const { ctx, write } = useProject();
const STEWARD = "---\nname: steward\ndescription: x\n---\nhi";
const snap = () => ({ ...snapshotFor("balanced", {}, { workersAskManager: true }), extraPaths: extraPathsSnapshot(effectivePolicy({ ...baseConfig(), policy: policyConfig("balanced") })) });
const agents = (root: string, file: string) => join(root, ".claude", "agents", file);
function rows(more: HookInput = {}, env: PolicyEnv = {}) {
  const input: HookInput = { agent_id: "a", agent_type: "steward", session_id: "s", cwd: ctx.project, permission_mode: "default", tool_name: "Write", tool_input: { file_path: join(ctx.home, ".claude", "CLAUDE.md"), content: "x" }, ...more };
  const e = { HOME: ctx.home, CLAUDE_PROJECT_DIR: ctx.project, ...env };
  return [decide(input, snap(), nodePolicyFs, e).row, promptRule(input, snap(), nodePolicyFs, e)];
}
const OURS = ["steward", "role:steward.edit"];
const THEIRS = ["unknown", null];

beforeEach(() => {
  write(agents(ctx.home, "steward.md"), STEWARD);
  write(join(ctx.home, ".claude", "CLAUDE.md"));
});

describe("extraPaths need the user's own agent", () => {
  test("baseline, and unrelated project agents and docs, keep the row", () => {
    write(agents(ctx.project, "helper.md"), "---\nname: helper\ndescription: \"the steward's helper\"\ntools:\n  - Read\n---\nname: steward");
    write(agents(ctx.project, "notes/README.md"), "# name: steward\n");
    write(agents(ctx.project, "data.json"), '{"name":"steward"}');
    expect(rows()).toEqual(OURS);
  });

  test.each([
    ["frontmatter name in another file", "helper.md", STEWARD], ["in a subfolder", "a/b/c/x.md", STEWARD], ["the filename, at any depth", "sub/steward.md", "x"], ["another case", "x.md", "---\nname: Steward\n---"],
    ["quoted", "x.md", "---\nname: 'steward' # x\n---"], ["escaped key", "x.md", '---\n"na\\x6de": steward\n---'], ["escaped value", "x.md", '---\nname: "\\x73teward"\n---'], ["block value", "x.md", "---\nname: >-\n  steward\n---"],
    ["flow map", "x.md", "---\n{name: steward}\n---"], ["tag", "x.md", "---\nname: !!str steward\n---"], ["CRLF and BOM", "x.md", "\uFEFF---\r\nname: steward\r\n---\r\n"], ["no closing line", "x.md", "---\nname: steward\n"],
    ["two names", "x.md", "---\nname: other\nname: steward\n---"], ["oversized", "x.md", `---\nname: other\n---\n${"x".repeat(300_000)}`],
  ])("%s: refused", (_what, file, text) => {
    write(agents(ctx.project, file), text);
    expect(rows()).toEqual(THEIRS);
  });

  test("the cwd, its ancestors, the project when the cwd moved, and the user's own duplicate", () => {
    const sub = join(ctx.project, "pkg", "deep");
    mkdirSync(sub, { recursive: true });
    write(agents(join(ctx.project, "pkg"), "x.md"), STEWARD);
    expect(rows({ cwd: sub })).toEqual(THEIRS);
    expect(rows()).toEqual(OURS);
    write(agents(ctx.outside, "x.md"), STEWARD);
    expect(rows({ cwd: ctx.outside })).toEqual(THEIRS);
    expect(rows({ cwd: ctx.project }, { CLAUDE_PROJECT_DIR: ctx.outside })).toEqual(THEIRS);
    write(agents(ctx.home, "dup/mine.md"), STEWARD);
    expect(rows()).toEqual(THEIRS);
  });

  test("a linked worktree: the main checkout's agents count; a submodule's .git file doesn't matter; an unreadable one is refused", () => {
    write(join(ctx.project, ".git"), `gitdir: ${ctx.outside}/.git/worktrees/w\n`);
    expect(rows()).toEqual(OURS);
    write(agents(ctx.outside, "x.md"), STEWARD);
    expect(rows()).toEqual(THEIRS);
    write(join(ctx.project, ".git"), "gitdir: ../.git/modules/m\n");
    expect(rows()).toEqual(OURS);
    write(join(ctx.project, ".git"), "what");
    expect(rows()).toEqual(THEIRS);
  });

  test("no known project dir, too many files, symlinked dirs and unreadable files are refused", () => {
    expect(rows({}, { CLAUDE_PROJECT_DIR: undefined })).toEqual(THEIRS);
    expect(rows({ cwd: undefined }, { CLAUDE_PROJECT_DIR: undefined })).toEqual(THEIRS);
    const at = (n: string) => ({ CLAUDE_PROJECT_DIR: join(ctx.root, n) });
    const fresh = (n: string) => write(agents(join(ctx.root, n), "ok.md"), "---\nname: ok\n---");
    for (const n of ["many", "link", "filelink", "unreadable", "pipe", "deep"]) fresh(n);
    expect(rows({ cwd: undefined }, at("many"))).toEqual(OURS);
    for (let i = 0; i < 501; i++) write(agents(join(ctx.root, "many"), `f${i}.txt`));
    symlinkSync(ctx.outside, agents(join(ctx.root, "link"), "l"));
    write(join(ctx.outside, "o.md"), "---\nname: other\n---");
    symlinkSync(join(ctx.outside, "o.md"), agents(join(ctx.root, "filelink"), "o.md"));
    chmodSync(agents(join(ctx.root, "unreadable"), "ok.md"), 0);
    Bun.spawnSync(["mkfifo", agents(join(ctx.root, "pipe"), "p.md")]);
    write(agents(join(ctx.root, "deep"), `${"d/".repeat(12)}x.md`), "x");
    for (const n of ["many", "link", "filelink", "unreadable", "pipe", "deep"]) expect([n, ...rows({ cwd: undefined }, at(n))]).toEqual([n, ...THEIRS]);
    mkdirSync(join(ctx.root, "linked", ".claude"), { recursive: true });
    symlinkSync(join(ctx.outside), join(ctx.root, "linked", ".claude", "agents"));
    expect(rows({ cwd: undefined }, at("linked"))).toEqual(THEIRS);
  });

  test("a row without extraPaths never reads agent files", () => {
    const fs = { ...nodePolicyFs, info: () => { throw new Error("read"); }, listDir: () => { throw new Error("read"); } };
    write(agents(ctx.project, "coder.md"), "---\nname: coder\n---");
    const r = decide({ agent_id: "a", agent_type: "coder", cwd: ctx.project, tool_name: "Read", tool_input: { file_path: join(ctx.project, "a.ts") } }, snap(), fs, { HOME: ctx.home, CLAUDE_PROJECT_DIR: ctx.project });
    expect(r.row).toBe("coder");
  });

  test("mayDefine: a plainly different name is ruled out", () => {
    expect(mayDefine("---\nname: Code Reviewer\ncolor: red\n---\n", "steward")).toBe(false);
    expect(mayDefine("", "steward")).toBe(false);
  });
});
