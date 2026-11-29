import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { BlockCount } from "../src/db/policy.repository.ts";
import { nodePolicyFs } from "../src/policy/policy.eval.ts";
import { effectivePolicy } from "../src/policy/policy.effective.ts";
import { CAPABILITIES } from "../src/policy/policy.presets.ts";
import { PUSH_REQUEST_ERROR, validateRequest } from "../src/policy/policy.request.ts";
import { applyPreset, setCell } from "../src/policy/policy.service.ts";
import { suggest } from "../src/policy/policy.suggest.ts";
import { eligible } from "../src/policy/policy.triage.ts";
import type { Capability, Decision } from "../src/policy/policy.types.ts";
import type { PolicyResponse, PolicyRow } from "../src/server/policy.types.ts";
import { PolicyMatrix } from "../src/web/components/policy.matrix.tsx";
import { pushAllowText } from "../src/web/lib/policy.matrix.ts";
import { baseConfig, snapshotFor, useProject } from "./policy.eval.fixture.ts";

const { ctx, call, bash } = useProject();
const allowed = (row = "coder") => snapshotFor("balanced", { [row]: { push: "allow" } });
const main = (snap: ReturnType<typeof allowed>, command: string) => call(snap, undefined, "Bash", { command }, { agent_id: undefined });

describe("decide: owner push allow", () => {
  test("a simple push, publish, deploy or release is allowed with owner-only:allowed", () => {
    for (const cmd of ["git push", "git push origin main", "npm publish", "fly deploy", "gh release create v1", "gh pr merge 3", "npm pub"]) {
      expect(bash(allowed(), "coder", cmd)).toMatchObject({ decision: "allow", cap: "push", rule: "owner-only:allowed" });
    }
    expect(bash(allowed(), "coder", "git push origin main").reason).toContain("the owner set coder's push to allow");
  });

  test("recursive rm is never lifted by push allow", () => {
    for (const cmd of ["rm -rf x", "rm -r x", "rm -R x", "rm --recursive x"]) {
      expect([cmd, main(allowed("main"), cmd)]).toMatchObject([cmd, { decision: "ask", rule: "owner-only:push" }]);
      expect([cmd, bash(allowed(), "coder", cmd)]).toMatchObject([cmd, { decision: "ask", rule: "owner-only:push" }]);
    }
    const denied = snapshotFor("balanced", { main: { push: "deny" } });
    expect(main(denied, "rm -rf x").decision).toBe("deny");
  });

  test("uncertain or compound text still asks", () => {
    for (const cmd of ["git push origin main && echo ok", "git push origin `x`", "git push origin $BRANCH"]) {
      expect(bash(allowed(), "coder", cmd)).toMatchObject({ decision: "ask", rule: "owner-check-uncertain" });
    }
    // Hidden push words never read as a push, so they fall to the shell cell (ask), never to the push allow.
    for (const cmd of ["git pu$(echo sh)", "git pus? origin"]) expect(bash(allowed(), "coder", cmd).decision).toBe("ask");
  });

  test("host control is never lifted", () => {
    for (const cmd of ["claude-manager policy set coder edit allow", "claude-manager sleep off"]) {
      const r = bash(allowed(), "coder", cmd);
      expect(r.decision).toBe("deny"); // a worker's host control always escalates
      expect(r.rule).toBe("escalated:owner-only:push");
    }
    expect(main(allowed("main"), "claude-manager policy disable").decision).toBe("ask");
  });

  test("the secrets floor stays", () => {
    expect(bash(allowed(), "coder", "git push origin main .env")).toMatchObject({ decision: "deny", rule: "secret" });
  });

  test("push ask and deny are unchanged", () => {
    expect(bash(snapshotFor("balanced"), "coder", "git push origin main")).toMatchObject({ decision: "ask", rule: "owner-only:push" });
    const denied = snapshotFor("balanced", { coder: { push: "deny" } });
    expect(bash(denied, "coder", "git push origin main")).toMatchObject({ decision: "deny", rule: "owner-only:push" });
  });

  test("the escalation step leaves an allow alone", () => {
    const snap = { ...allowed(), escalate: true };
    expect(bash(snap, "coder", "git push origin main").decision).toBe("allow");
    expect(bash({ ...snapshotFor("balanced"), escalate: true }, "coder", "git push").rule).toBe("escalated:owner-only:push");
  });

  test("main row with push allow", () => {
    expect(main(allowed("main"), "git push origin main")).toMatchObject({ decision: "allow", row: "main", rule: "owner-only:allowed" });
    expect(main(snapshotFor("balanced"), "git push origin main").decision).toBe("ask");
  });

  test("effective honours an owner push allow", () => {
    const config = setCell(applyPreset(baseConfig(), "balanced", "user"), "coder", "push", "allow");
    expect(effectivePolicy(config).find((r) => r.row === "coder")!.cells.push).toEqual({ decision: "allow", source: "override" });
  });
});

describe("agents, triage and suggestions never reach push allow", () => {
  const config = applyPreset(baseConfig(), "balanced", "user");

  test("request_policy_change with push allow is refused", () => {
    expect(validateRequest(config, [{ row: "coder", capability: "push", decision: "allow" }])).toEqual({ ok: false, toolError: PUSH_REQUEST_ERROR });
    // Even when the owner already set it, an agent can't "request" it back in.
    const set = setCell(config, "coder", "push", "allow");
    expect(validateRequest(set, [{ row: "coder", capability: "push", decision: "allow" }])).toEqual({ ok: false, toolError: PUSH_REQUEST_ERROR });
  });

  test("triage is never eligible for a push, allowed or not", () => {
    const env = { cwd: ctx.project, fs: nodePolicyFs, policyEnv: { HOME: ctx.home } };
    for (const snap of [snapshotFor("balanced"), allowed("main")]) {
      const r = eligible({ kind: "tool", tool: "Bash", input: { command: "git push origin main" } }, snap, env);
      expect(r.ok).toBe(false);
    }
  });

  test("suggest never proposes push allow", () => {
    const counts: BlockCount[] = [{ role: "coder", cap: "push", denied: 9, escalated: 9, asked: 9, recent: 9, lastAt: new Date().toISOString() }];
    expect(suggest(counts, config, [], new Date())).toEqual([]);
  });
});

describe("matrix UI", () => {
  const row = (name: string, kind: PolicyRow["kind"]): PolicyRow => ({
    row: name, kind,
    cells: Object.fromEntries(CAPABILITIES.map((c: Capability) => [c, { decision: (c === "push" ? "ask" : "default") as Decision, source: "preset" }])) as PolicyRow["cells"],
  });
  const policy = { status: "enforced", reasons: [], config: null, rows: [row("coder", "preset")], settings_path: null, hook_command: null, hook_source: "binary",
    can_apply: true, installed_scopes: [], warnings: [], audit_summary: [], sleep: null, etag: "e1" } as unknown as PolicyResponse;
  const html = (editable: boolean) => renderToStaticMarkup(createElement(PolicyMatrix, { policy, editable, onSaved: () => {}, onFailure: () => {} }));

  test("the push select offers Allow; the old 'never Allow' line is gone", () => {
    const out = html(true);
    const select = out.slice(out.indexOf('aria-label="coder push"'));
    expect(select.slice(0, select.indexOf("</select>"))).toContain('<option value="allow">Allow</option>');
    expect(out).toContain("Push Allow lets that agent push, publish, deploy and release on its own.");
    expect(out).not.toContain("never Allow");
  });

  test("read-only mode shows a label, no select", () => {
    expect(html(false)).not.toContain('aria-label="coder push"');
  });

  test("confirm text names the row and what stays protected", () => {
    expect(pushAllowText("coder")).toBe("Let coder push, publish, deploy and release without asking you? Simple, readable commands only; anything unclear still asks you. Deleting folders (rm -r), secrets and claude-manager's own controls stay protected.");
  });
});
