import { describe, expect, test } from "bun:test";
import { mkdirSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { effectivePolicy, extraPathsSnapshot } from "../src/policy/policy.effective.ts";
import { parseSnapshot } from "../src/policy/policy.eval.ts";
import { assertExtraPaths, globToRe } from "../src/policy/policy.extrapaths.ts";
import { workerIdentity } from "../src/policy/policy.identity.ts";
import type { PolicyConfig, PolicySnapshot } from "../src/policy/policy.types.ts";
import { baseConfig, policyConfig, snapshotFor, useProject } from "./policy.eval.fixture.ts";

const { ctx, write, call } = useProject();

/** Balanced snapshot with the compiled extraPaths, as compileSnapshot builds it. */
function stewardSnap(extraPaths?: PolicyConfig["extraPaths"]): PolicySnapshot {
  const policy = { ...policyConfig("balanced"), ...(extraPaths ? { extraPaths } : {}) };
  const snap = snapshotFor("balanced", {}, { workersAskManager: true });
  return { ...snap, extraPaths: extraPathsSnapshot(effectivePolicy({ ...baseConfig(), policy })) };
}
const edit = (snap: PolicySnapshot, role: string, path: string) => call(snap, role, "Edit", { file_path: path });
const claudeMd = () => join(ctx.home, ".claude", "CLAUDE.md");

describe("steward row and extraPaths", () => {
  test("steward edits and reads ~/.claude/CLAUDE.md, memory, agents and a dated backup: allow", () => {
    const snap = stewardSnap();
    write(claudeMd());
    expect(edit(snap, "steward", claudeMd())).toMatchObject({ decision: "allow", rule: "role:steward.edit" });
    expect(call(snap, "steward", "Read", { file_path: claudeMd() }).decision).toBe("allow");
    expect(edit(snap, "steward", `${claudeMd()}.bak-2026-11-30`).decision).toBe("allow");
    expect(edit(snap, "steward", `${claudeMd()}.bak-2026-11-30-2`).decision).toBe("allow");
    expect(edit(snap, "steward", join(ctx.home, ".claude/projects/-p/memory/MEMORY.md")).decision).toBe("allow");
    expect(edit(snap, "steward", join(ctx.home, ".claude/agents/x.md")).decision).toBe("allow");
    expect(edit(snap, "steward", join(ctx.outside, "repo", "CLAUDE.local.md")).decision).toBe("allow");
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
    expect(parseSnapshot(JSON.stringify(snap)).extraPaths?.steward?.[0]).toEqual({ glob: "~/.claude/CLAUDE.md", re: "^~/\\.claude/CLAUDE\\.md$" });
    expect(() => parseSnapshot(JSON.stringify({ ...snap, extraPaths: { steward: [{ glob: "x", re: "(" }] } }))).toThrow(/extraPaths|Invalid/);
  });

  test("the steward's identity lists its extra paths", () => {
    const text = workerIdentity(stewardSnap(), { agent_type: "steward", cwd: ctx.project }, {});
    expect(text).toContain("Also allowed outside the project (read/edit): ~/.claude/CLAUDE.md");
  });
});
