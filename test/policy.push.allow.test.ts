import { describe, expect, test } from "bun:test";
import type { BlockCount } from "../src/db/policy.repository.ts";
import { nodePolicyFs } from "../src/policy/policy.eval.ts";
import { effectivePolicy } from "../src/policy/policy.effective.ts";
import { CAPABILITIES } from "../src/policy/policy.presets.ts";
import { validateRequest } from "../src/policy/policy.request.ts";
import { applyPreset, setCell } from "../src/policy/policy.service.ts";
import { suggest } from "../src/policy/policy.suggest.ts";
import type { Capability, Decision } from "../src/policy/policy.types.ts";
import type { PolicyResponse, PolicyRow } from "../src/server/policy.types.ts";
import { baseConfig, snapshotFor, useProject } from "./policy.eval.fixture.ts";

const { ctx, call, bash } = useProject();
const allowed = (row = "coder") => snapshotFor("balanced", { [row]: { push: "allow" } });
const main = (snap: ReturnType<typeof allowed>, command: string) => call(snap, undefined, "Bash", { command }, { agent_id: undefined });

describe("decide: owner push allow", () => {
  test("a push, publish, deploy, release or PR merge is allowed by the push cell alone", () => {
    for (const cmd of ["git push", "git push origin main", "npm publish", "fly deploy", "gh release create v1", "gh pr merge 3", "git -C sub push"]) {
      expect([cmd, bash(allowed(), "coder", cmd)]).toMatchObject([cmd, { decision: "allow", cap: "push", rule: "role:coder.push" }]);
    }
    expect(bash(allowed(), "coder", "git push origin main").reason).toContain("coder may use push");
  });

  test("main: push allow is enough while the shell cell is default", () => {
    const snap = allowed("main");
    expect(snap.matrix.main!.shell).toBe("default");
    expect(main(snap, "git push origin main")).toMatchObject({ decision: "allow", row: "main", cap: "push", rule: "role:main.push" });
    expect(main(snapshotFor("balanced"), "git push origin main")).toMatchObject({ decision: "ask", cap: "push" });
  });

  test("classified segments use only their caps: push with git or test, no shell", () => {
    const snap = snapshotFor("balanced", { coder: { push: "allow", git: "allow" } });
    expect(bash(snap, "coder", "git add . && git commit -m 'x' && git push")).toMatchObject({ decision: "allow" });
    expect(bash(snap, "coder", "bun test && git push origin main")).toMatchObject({ decision: "allow" });
  });

  test("an unclassified segment adds shell: git push && rm x is push + shell", () => {
    expect(bash(allowed(), "coder", "git push && rm x")).toMatchObject({ decision: "ask", cap: "shell", rule: "role:coder.shell" });
    expect(main(allowed("main"), "git push && rm x")).toMatchObject({ decision: "default" });
    const shellToo = snapshotFor("balanced", { coder: { push: "allow", shell: "allow" } });
    expect(bash(shellToo, "coder", "git push && rm x").decision).toBe("allow");
  });

  test("uncertain text is shell, never the push allow alone", () => {
    for (const cmd of ["git push origin main && echo ok", "git push origin `x`", "git push origin $BRANCH", "git pu$(echo sh)", "git pus? origin"]) {
      expect([cmd, bash(allowed(), "coder", cmd)]).toMatchObject([cmd, { decision: "ask", cap: "shell" }]);
    }
    // A push wrapped in another program is that program's shell call, plus push.
    expect(bash(allowed(), "coder", "bash -c 'git push; rm -rf x'")).toMatchObject({ decision: "ask", cap: "shell" });
  });

  test("recursive rm is not a push: the push allow never runs it, the delete cell asks", () => {
    for (const cmd of ["rm -rf x", "rm -r x"]) {
      expect([cmd, main(allowed("main"), cmd)]).toMatchObject([cmd, { decision: "ask", cap: "delete" }]);
      expect([cmd, bash(allowed(), "coder", cmd)]).toMatchObject([cmd, { decision: "ask", cap: "delete" }]);
    }
  });

  test("host control and secrets keep their own cells", () => {
    expect(bash(allowed(), "coder", "claude-manager policy set coder edit allow")).toMatchObject({ decision: "ask" });
    expect(main(allowed("main"), "claude-manager policy disable")).toMatchObject({ decision: "ask", cap: "control" });
    expect(bash(allowed(), "coder", "git push origin main .env")).toMatchObject({ decision: "deny", cap: "secrets", rule: "role:coder.secrets" });
  });

  test("push ask and deny are unchanged", () => {
    expect(bash(snapshotFor("balanced"), "coder", "git push origin main")).toMatchObject({ decision: "ask", rule: "role:coder.push" });
    const denied = snapshotFor("balanced", { coder: { push: "deny" } });
    expect(bash(denied, "coder", "git push origin main")).toMatchObject({ decision: "deny", rule: "role:coder.push" });
  });

  test("effective honours an owner push allow", () => {
    const config = setCell(applyPreset(baseConfig(), "balanced", "user"), "coder", "push", "allow");
    expect(effectivePolicy(config).find((r) => r.row === "coder")!.cells.push).toEqual({ decision: "allow", source: "override" });
  });
});

describe("push allow can be requested and suggested; the owner decides", () => {
  const config = applyPreset(baseConfig(), "balanced", "user");

  test("request_policy_change with push allow is filed for the owner", () => {
    expect(validateRequest(config, [{ row: "coder", capability: "push", decision: "allow" }])).toMatchObject({ ok: true, changes: [{ row: "coder", capability: "push" }] });
    const set = setCell(config, "coder", "push", "allow");
    expect(validateRequest(set, [{ row: "coder", capability: "push", decision: "allow" }])).toMatchObject({ ok: true, alreadySet: true });
  });

  test("suggest may propose push allow", () => {
    const counts: BlockCount[] = [{ role: "coder", cap: "push", denied: 9, asked: 9, recent: 9, lastAt: new Date().toISOString() }];
    expect(suggest(counts, config, [], new Date())).toMatchObject([{ row: "coder", cap: "push", to: "allow", risk: "high" }]);
  });
});
