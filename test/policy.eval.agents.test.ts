import { beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { decide, nodePolicyFs } from "../src/policy/policy.eval.ts";
import { effectivePolicy, extraPathsSnapshot } from "../src/policy/policy.effective.ts";
import type { HookInput, PolicyEnv, PolicyFs } from "../src/policy/policy.types.ts";
import { baseConfig, policyConfig, snapshotFor, useProject } from "./policy.eval.fixture.ts";

// Any entry in a project or managed agents dir could define the row's agent, whatever it says: nothing is parsed.
const { ctx, write } = useProject();
const snap = () => ({ ...snapshotFor("balanced", {}, { workersAskManager: true }), extraPaths: extraPathsSnapshot(effectivePolicy({ ...baseConfig(), policy: { ...policyConfig("balanced"), extraPaths: { steward: ["~/.claude/CLAUDE.md"] } } })) });
const agents = (root: string, file = "") => join(root, ".claude", "agents", file);
function rows(more: HookInput = {}, env: PolicyEnv = {}, fs: PolicyFs = nodePolicyFs) {
  const input: HookInput = { agent_id: "a", agent_type: "steward", session_id: "s", cwd: ctx.project, permission_mode: "default", tool_name: "Write", tool_input: { file_path: join(ctx.home, ".claude", "CLAUDE.md"), content: "x" }, ...more };
  const e = { HOME: ctx.home, CLAUDE_PROJECT_DIR: ctx.project, ...env };
  const r = decide(input, snap(), fs, e);
  return [r.row, r.decision];
}
const ON = ["steward", "allow"];
const OFF = ["unknown", "deny"];

beforeEach(() => {
  write(agents(ctx.home, "steward.md"));
  write(join(ctx.home, ".claude", "CLAUDE.md"));
});

describe("extraPaths are off beside any agent but the user's own", () => {
  test("no .claude, no agents dir, an empty one: on; other user agents don't matter", () => {
    expect(rows()).toEqual(ON);
    mkdirSync(join(ctx.project, ".claude"));
    expect(rows()).toEqual(ON);
    mkdirSync(agents(ctx.project));
    expect(rows()).toEqual(ON);
    write(agents(ctx.home, "sub/other.md"));
    expect(rows()).toEqual(ON);
  });

  test.each(["steward.md", "helper.md", "README", ".DS_Store", "sub/deep/x.md"])("one entry, %s: off", (file) => {
    write(agents(ctx.project, file));
    expect(rows()).toEqual(OFF);
  });

  test.each([
    " \"name\": steward", " ? name\n : steward", " !!str name: steward", "name: other\n---foo\nname: steward", "\"na\\x6de\": steward", "name: helper",
  ])("the content is never read: %p", (head) => {
    write(agents(ctx.project, "x.md"), `---\n${head}\n---\n`);
    const read: string[] = [];
    expect(rows({}, {}, { ...nodePolicyFs, readText: (p) => (read.push(p), nodePolicyFs.readText(p)) })).toEqual(OFF);
    expect(read.filter((p) => p.includes("/.claude/agents/"))).toEqual([]);
  });

  test("an empty subfolder, a dangling link, a pipe and an unlistable dir: off", () => {
    mkdirSync(agents(ctx.project, "empty"), { recursive: true });
    expect(rows()).toEqual(OFF);
    rmSync(agents(ctx.project), { recursive: true });
    mkdirSync(agents(ctx.project));
    symlinkSync(join(ctx.root, "gone"), agents(ctx.project, "x.md"));
    expect(rows()).toEqual(OFF);
    rmSync(agents(ctx.project), { recursive: true });
    mkdirSync(agents(ctx.project));
    Bun.spawnSync(["mkfifo", agents(ctx.project, "p.md")]);
    expect(rows()).toEqual(OFF);
    rmSync(agents(ctx.project), { recursive: true });
    mkdirSync(agents(ctx.project));
    chmodSync(agents(ctx.project), 0);
    const r = rows();
    chmodSync(agents(ctx.project), 0o700);
    expect(r).toEqual(OFF);
  });

  test("a symlink or a file where .claude or agents should be: off, also when it leads to the user's own", () => {
    const at = join(ctx.project, ".claude");
    for (const target of [ctx.outside, join(ctx.root, "gone"), join(ctx.home, ".claude")]) {
      symlinkSync(target, at);
      expect([target, ...rows()]).toEqual([target, ...OFF]);
      rmSync(at);
    }
    write(at);
    expect(rows()).toEqual(OFF);
    rmSync(at);
    mkdirSync(at);
    symlinkSync(join(ctx.home, ".claude", "agents"), join(at, "agents"));
    expect(rows()).toEqual(OFF);
  });

  test("the cwd, its ancestors and the project when the cwd moved", () => {
    const sub = join(ctx.project, "pkg", "deep");
    mkdirSync(sub, { recursive: true });
    write(agents(join(ctx.project, "pkg"), "x.md"));
    expect(rows({ cwd: sub })).toEqual(OFF);
    expect(rows()).toEqual(ON);
    write(agents(ctx.outside, "x.md"));
    expect(rows({ cwd: ctx.outside })).toEqual(OFF);
    expect(rows({}, { CLAUDE_PROJECT_DIR: ctx.outside })).toEqual(OFF);
    expect(rows({ cwd: join(ctx.root, "gone") })).toEqual(OFF);
    write(agents(ctx.root, "x.md"));
    expect(rows()).toEqual(OFF);
  });

  test("under HOME: its own .claude is the user's, a project's between is not; with CLAUDE_CONFIG_DIR elsewhere HOME's counts", () => {
    const inside = join(ctx.home, "code", "app");
    mkdirSync(inside, { recursive: true });
    const env = { CLAUDE_PROJECT_DIR: inside };
    expect(rows({ cwd: inside }, env)).toEqual(ON);
    expect(rows({ cwd: ctx.home }, { CLAUDE_PROJECT_DIR: ctx.home })[0]).toBe("steward");
    const cfg = join(ctx.root, "cfg");
    write(join(cfg, "agents", "steward.md"));
    expect(rows({ cwd: inside }, { ...env, CLAUDE_CONFIG_DIR: cfg })).toEqual(OFF);
    write(agents(join(ctx.home, "code"), "x.md"));
    expect(rows({ cwd: inside }, env)).toEqual(OFF);
  });

  test("a dotfiles ~/.claude symlink still works", () => {
    const real = join(ctx.root, "dotfiles", "claude");
    write(join(real, "agents", "steward.md"));
    rmSync(join(ctx.home, ".claude"), { recursive: true });
    symlinkSync(real, join(ctx.home, ".claude"));
    const inside = join(ctx.home, "app");
    mkdirSync(inside);
    expect(rows({ cwd: inside }, { CLAUDE_PROJECT_DIR: inside })[0]).toBe("steward");
  });

  /** Makes ctx.project a worktree of ctx.outside, with git's own files; `over` replaces one of them. */
  function worktree(over: { git?: string; commondir?: string; gitdir?: string } = {}) {
    const dir = join(ctx.outside, ".git", "worktrees", "w");
    write(join(dir, "commondir"), over.commondir ?? "../..\n");
    write(join(dir, "gitdir"), over.gitdir ?? `${join(ctx.project, ".git")}\n`);
    write(join(ctx.project, ".git"), over.git ?? `gitdir: ${dir}\n`);
    return dir;
  }

  test("a real worktree: on, and the main checkout counts", () => {
    worktree();
    expect(rows()).toEqual(ON);
    write(agents(ctx.outside, "x.md"));
    expect(rows()).toEqual(OFF);
  });

  test("a worktree made by git itself is recognised", () => {
    const git = (...args: string[]) => Bun.spawnSync(["git", "-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], { cwd: ctx.outside }).exitCode; // test-only identity
    expect([git("init", "-q"), git("commit", "-q", "--allow-empty", "-m", "x"), git("worktree", "add", "-q", join(ctx.root, "wt"))]).toEqual([0, 0, 0]);
    const at = [{ cwd: join(ctx.root, "wt") }, { CLAUDE_PROJECT_DIR: join(ctx.root, "wt") }] as const;
    expect(rows(...at)).toEqual(ON);
    write(agents(ctx.outside, "x.md"));
    expect(rows(...at)).toEqual(OFF);
  });

  test("any .git file that isn't a proven worktree: off", () => {
    worktree();
    expect(rows()).toEqual(ON);
    const dir = join(ctx.outside, ".git", "worktrees", "w");
    symlinkSync(ctx.outside, join(ctx.root, "link"));
    for (const git of [
      "what", "", "gitdir: ../.git/modules/m\n", "gitdir: ../outside/.git/worktrees/w\n", "gitdir: /x/bare.git/worktrees/w\n", `gitdir: ${dir}/\n`,
      `gitdir: ${dir}/../w\n`, `gitdir: ${ctx.root}/link/.git/worktrees/w\n`, `gitdir: ${dir}\ngitdir: ${dir}\n`, `x\ngitdir: ${dir}\n`, `gitdir: ${dir}\n${"#".repeat(9000)}`,
    ]) {
      worktree({ git });
      expect([git.slice(0, 60), ...rows()]).toEqual([git.slice(0, 60), ...OFF]);
    }
    for (const over of [{ commondir: "/tmp/foreign/.git\n" }, { commondir: "../../../x/.git\n" }, { gitdir: "/elsewhere/.git\n" }, { gitdir: "" }]) {
      worktree(over);
      expect([over, ...rows()]).toEqual([over, ...OFF]);
    }
    worktree();
    rmSync(join(dir, "commondir"));
    expect(rows()).toEqual(OFF);
    worktree();
    rmSync(join(ctx.project, ".git"));
    symlinkSync(join(ctx.outside, ".git"), join(ctx.project, ".git"));
    expect(rows()).toEqual(OFF);
  });

  test("extraPaths never apply to the main session, whatever agent it was started as", () => {
    const main = { HOME: ctx.home, CLAUDE_PROJECT_DIR: ctx.project };
    for (const extra of [{}, { mainUsesAgentRow: false }]) {
      const r = decide({ agent_type: "steward", session_id: "s", cwd: ctx.project, tool_name: "Write", tool_input: { file_path: join(ctx.home, ".claude", "CLAUDE.md") } }, { ...snap(), ...extra }, nodePolicyFs, main);
      expect(r.decision).toBe("default");
    }
  });

  test("a config dir the install never recorded: off", () => {
    expect(rows({}, { CLAUDE_MANAGER_CONFIG_UNTRUSTED: "1" })).toEqual(OFF);
  });

  test("a managed agents dir", () => {
    const managed = process.platform === "darwin" ? "/Library/Application Support/ClaudeCode" : "/etc/claude-code";
    const under = (p: string) => p.startsWith(managed);
    const fs = (entries: string[]): PolicyFs => ({
      ...nodePolicyFs, info: (p) => (under(p) ? { kind: "dir", size: 0 } : nodePolicyFs.info(p)), listDir: (p) => (under(p) ? entries : nodePolicyFs.listDir(p)),
    });
    expect(rows({}, {}, fs([]))).toEqual(ON);
    expect(rows({}, {}, fs(["x.md"]))).toEqual(OFF);
    expect(rows({}, {}, { ...nodePolicyFs, info: (p) => (under(p) ? { kind: "link", size: 0 } : nodePolicyFs.info(p)) })).toEqual(OFF);
  });

  test("no known project dir, and a user agent that is missing or not a regular file: off", () => {
    expect(rows({}, { CLAUDE_PROJECT_DIR: undefined })).toEqual(OFF);
    const own = agents(ctx.home, "steward.md");
    rmSync(own);
    expect(rows()).toEqual(OFF);
    write(join(ctx.outside, "s.md"));
    symlinkSync(join(ctx.outside, "s.md"), own);
    expect(rows()).toEqual(OFF);
    rmSync(own);
    mkdirSync(own);
    expect(rows()).toEqual(OFF);
  });

  test("a row without extraPaths never looks at agent dirs", () => {
    const fs = { ...nodePolicyFs, info: () => { throw new Error("read"); }, listDir: () => { throw new Error("read"); } };
    write(agents(ctx.project, "coder.md"));
    const r = decide({ agent_id: "a", agent_type: "coder", cwd: ctx.project, tool_name: "Read", tool_input: { file_path: join(ctx.project, "a.ts") } }, snap(), fs, { HOME: ctx.home, CLAUDE_PROJECT_DIR: ctx.project });
    expect(r.row).toBe("coder");
  });
});
