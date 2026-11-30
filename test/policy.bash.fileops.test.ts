import { beforeEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { effectivePolicy, extraPathsSnapshot } from "../src/policy/policy.effective.ts";
import { bashCaps } from "../src/policy/policy.bash.ts";
import type { PolicySnapshot } from "../src/policy/policy.types.ts";
import { baseConfig, policyConfig, snapshotFor, useProject } from "./policy.eval.fixture.ts";

// A backup `cp` and a `diff` read as edit/read when every path is in the row's scope; anything else stays shell.
const { ctx, write, bash } = useProject();
beforeEach(() => write(join(ctx.home, ".claude", "agents", "steward.md")));
const snap = (): PolicySnapshot => {
  const s = snapshotFor("balanced", {}, { workersAskManager: true });
  return { ...s, projectDir: ctx.project, extraPaths: extraPathsSnapshot(effectivePolicy({ ...baseConfig(), policy: { ...policyConfig("balanced"), extraPaths: { steward: ["~/.claude/CLAUDE.md"] } } })) };
};

describe("steward backups without shell", () => {
  test("cp of an allowed file to its dated backup, and a diff of the two: allow", () => {
    write(join(ctx.home, ".claude", "CLAUDE.md"));
    expect(bash(snap(), "steward", "cp ~/.claude/CLAUDE.md ~/.claude/CLAUDE.md.bak-2026-11-30")).toMatchObject({ decision: "allow", cap: "edit" });
    expect(bash(snap(), "steward", `cp -p ${ctx.home}/.claude/CLAUDE.md ${ctx.home}/.claude/CLAUDE.md.bak-2026-11-30-2`).decision).toBe("allow");
    expect(bash(snap(), "steward", "diff -u ~/.claude/CLAUDE.md.bak-2026-11-30 ~/.claude/CLAUDE.md")).toMatchObject({ decision: "allow", cap: "read" });
    expect(bash(snap(), "steward", "cp ~/.claude/CLAUDE.md ~/.claude/CLAUDE.md.bak-2026-11-30 && diff -u ~/.claude/CLAUDE.md.bak-2026-11-30 ~/.claude/CLAUDE.md").decision).toBe("allow");
  });

  test("settings, other names, flags, redirects or a cd: not read/edit", () => {
    const s = snap();
    expect(bash(s, "steward", "cp ~/.claude/settings.json x").decision).toBe("deny");
    expect(bash(s, "steward", "cp ~/.claude/settings.json ~/.claude/settings.json.bak-2026-11-30").decision).toBe("deny");
    for (const cmd of [
      "cp ~/.claude/CLAUDE.md /tmp/x", "cp -r ~/.claude/CLAUDE.md ~/.claude/CLAUDE.md.bak-2026-11-30", "diff -r ~/.claude ~/x",
      "diff -u ~/.claude/CLAUDE.md ~/.bashrc", "diff -u ~/.claude/CLAUDE.md ~/.claude/CLAUDE.md > r.diff",
      "cd ~/.claude && cp CLAUDE.md CLAUDE.md.bak-2026-11-30", "cp '~/.claude/CLAUDE.md' '~/.claude/CLAUDE.md.bak-2026-11-30'",
    ]) expect([cmd, bash(s, "steward", cmd)]).toEqual([cmd, expect.objectContaining({ decision: "deny", cap: "shell" })]);
  });

  test("coder: a backup cp in the project is edit, outside it is not allowed", () => {
    write(join(ctx.project, "a.md"));
    expect(bash(snap(), "coder", "cp a.md a.md.bak-2026-11-30")).toMatchObject({ decision: "allow", cap: "edit" });
    write(join(ctx.outside, "b.md"));
    const out = bash(snap(), "coder", `cp ${ctx.outside}/b.md ${ctx.outside}/b.md.bak-2026-11-30`);
    expect(out.decision).not.toBe("allow");
  });

  test("bashCaps marks only the two shapes", () => {
    expect(bashCaps("cp a a.bak-2026-11-30", [])).toEqual(["edit"]);
    expect(bashCaps("diff a b", [])).toEqual(["read"]);
    expect(bashCaps("cp a b", [])).toEqual(["shell"]);
    expect(bashCaps("cp a a.bak-2026-11-30x", [])).toEqual(["shell"]);
  });
});
