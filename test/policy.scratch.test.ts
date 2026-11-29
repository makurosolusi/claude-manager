import { describe, expect, test } from "bun:test";
import { mkdirSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { decide, nodePolicyFs } from "../src/policy/policy.eval.ts";
import { cwdKey, scratchRoot } from "../src/policy/policy.scratch.ts";
import type { HookInput, PolicySnapshot } from "../src/policy/policy.types.ts";
import { snapshotFor, useProject } from "./policy.eval.fixture.ts";

const { ctx } = useProject();
const UID = process.getuid!();
const SID = "11111111-2222-4333-8444-555555555555"; // test-only
const OTHER = "99999999-2222-4333-8444-555555555555"; // test-only

/** A scratchpad dir under ctx.root (standing in for CLAUDE_CODE_TMPDIR), created on disk. */
const scratch = (session = SID, user = UID) => {
  const dir = join(ctx.root, `claude-${user}`, cwdKey(ctx.project), session, "scratchpad");
  mkdirSync(dir, { recursive: true });
  return dir;
};
const env = () => ({ HOME: ctx.home, CLAUDE_CODE_TMPDIR: ctx.root });
const run = (snap: PolicySnapshot, tool_name: string, tool_input: unknown, more: HookInput = {}) =>
  decide({ agent_id: "a1", agent_type: "coder", session_id: SID, tool_name, tool_input, cwd: ctx.project, ...more }, snap, nodePolicyFs, env());
const strict = () => snapshotFor("strict"); // coder edit = ask
const balanced = () => snapshotFor("balanced"); // coder edit = allow
const IN_SCOPE = "role:coder.edit";

describe("session scratchpad", () => {
  test("derives exactly the documented path and realpaths it", () => {
    const dir = scratch();
    expect(scratchRoot({ session_id: SID, cwd: ctx.project }, env(), nodePolicyFs)).toBe(dir);
    expect(scratchRoot({ session_id: "not-a-uuid", cwd: ctx.project }, env(), nodePolicyFs)).toBeNull();
    expect(scratchRoot({ session_id: OTHER, cwd: ctx.project }, env(), nodePolicyFs)).toBeNull(); // not on disk
  });

  test.if(process.platform === "darwin")("without CLAUDE_CODE_TMPDIR, macOS uses /tmp (= /private/tmp)", () => {
    const sessionDir = join("/tmp", `claude-${UID}`, cwdKey(ctx.project));
    mkdirSync(join(sessionDir, SID, "scratchpad"), { recursive: true });
    try {
      expect(scratchRoot({ session_id: SID, cwd: ctx.project }, {}, nodePolicyFs)).toBe(join("/private", sessionDir, SID, "scratchpad"));
    } finally {
      rmSync(sessionDir, { recursive: true, force: true });
    }
  });

  test("read/edit in the session scratchpad is allowed, even on an ask cell; an owner Deny still holds", () => {
    const dir = scratch();
    for (const [tool, input] of [["Write", { file_path: join(dir, "new/x.ts") }], ["Edit", { file_path: join(dir, "a.md") }],
      ["Read", { file_path: join(dir, "a.md") }], ["Grep", { pattern: "x", path: dir }]] as const) {
      expect([tool, run(balanced(), tool, input).decision]).toEqual([tool, "allow"]);
    }
    expect(run(strict(), "Write", { file_path: join(dir, "x.ts") })).toMatchObject({ decision: "allow", rule: "scratchpad" });
    expect(run(strict(), "Write", { file_path: join(ctx.project, "x.ts") }).decision).toBe("ask");
    expect(run(snapshotFor("strict", { coder: { edit: "deny" } }), "Write", { file_path: join(dir, "x.ts") }).decision).toBe("deny");
  });

  test("a trusted scratchpad_dir field is used as given", () => {
    const dir = scratch();
    const r = decide({ agent_id: "a1", agent_type: "coder", session_id: SID, scratchpad_dir: dir, tool_name: "Write", tool_input: { file_path: join(dir, "x") }, cwd: "/" },
      balanced(), nodePolicyFs, { HOME: ctx.home });
    expect(r).toMatchObject({ decision: "allow", rule: IN_SCOPE });
  });

  test("an explicit deny cell stays deny", () => {
    const dir = scratch();
    expect(run(snapshotFor("balanced", { coder: { edit: "deny" } }), "Write", { file_path: join(dir, "x") }).decision).toBe("deny");
  });

  test("a symlink escaping the scratchpad is not allowed", () => {
    const dir = scratch();
    symlinkSync(ctx.outside, join(dir, "out"));
    const r = run(snapshotFor("balanced"), "Write", { file_path: join(dir, "out/x.ts") });
    expect(r).toMatchObject({ decision: "default", rule: "outside-project" });
    expect(run(snapshotFor("balanced"), "Write", { file_path: join(dir, "../../x") }).rule).toBe("outside-project");
  });

  test("a scratchpad that is itself a symlink is refused", () => {
    const dir = join(ctx.root, `claude-${UID}`, cwdKey(ctx.project), SID, "scratchpad");
    mkdirSync(join(dir, ".."), { recursive: true });
    symlinkSync(ctx.project, dir);
    expect(scratchRoot({ session_id: SID, cwd: ctx.project }, env(), nodePolicyFs)).toBeNull();
    expect(scratchRoot({ session_id: SID, scratchpad_dir: dir }, env(), nodePolicyFs)).toBeNull();
    expect(run(balanced(), "Write", { file_path: join(dir, "x.ts") }, { cwd: ctx.outside }).rule).toBe("outside-project");
  });

  test("another session's scratchpad is not allowed", () => {
    const other = scratch(OTHER);
    scratch();
    expect(run(snapshotFor("balanced"), "Write", { file_path: join(other, "x") })).toMatchObject({ decision: "default", rule: "outside-project" });
  });

  test("/tmp/x is unchanged", () => {
    scratch();
    const withSession = run(snapshotFor("balanced"), "Write", { file_path: "/tmp/x" });
    const without = run(snapshotFor("balanced"), "Write", { file_path: "/tmp/x" }, { session_id: undefined });
    expect(withSession).toEqual(without);
    expect(withSession).toMatchObject({ decision: "default", rule: "outside-project" });
  });

  test("a spoofed scratchpad_dir with the wrong uid or session is ignored", () => {
    // A relative dir would resolve inside the project, so only absolute spoofs are checked here.
    for (const dir of [scratch(SID, UID + 1), scratch(OTHER), join(scratch(), "..", "scratchpad-x")]) {
      const r = run(snapshotFor("balanced"), "Write", { file_path: join(dir, "x") }, { scratchpad_dir: dir });
      expect([dir, r.rule]).toEqual([dir, "outside-project"]);
    }
  });

  test("a .env file inside the scratchpad still touches secrets (deny)", () => {
    const dir = scratch();
    expect(run(balanced(), "Write", { file_path: join(dir, ".env") })).toMatchObject({ decision: "deny", cap: "secrets" });
  });

  test("Bash is unaffected", () => {
    const dir = scratch();
    expect(run(strict(), "Bash", { command: `touch ${join(dir, "x")}` })).toMatchObject({ decision: "ask", cap: "shell" });
  });
});
