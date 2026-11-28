import { describe, expect, test } from "bun:test";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { DEFAULT_DELEGATE_CAPS } from "../src/policy/policy.delegation.ts";
import { decide, nodePolicyFs } from "../src/policy/policy.eval.ts";
import type { Capability, HookInput, PolicySnapshot } from "../src/policy/policy.types.ts";
import { snapshotFor, useProject } from "./policy.eval.fixture.ts";
import { useTempHome } from "./test.home.ts";

// Security M1: the app-dir edit floor, and bypass never letting outside-project edits fall to `default`.
const { ctx, call } = useProject();
const home = useTempHome();
const MGR = "mgr-1"; // test-only manager session id
const ALL: Capability[] = ["read", "edit", "test", "shell", "web", "agents", "git", "push", "mcp"];
const BYPASS = { permission_mode: "bypassPermissions" };
const loose = (extra: Partial<PolicySnapshot> = {}) =>
  snapshotFor("autonomous", { coder: { edit: "allow" }, main: { edit: "allow" } }, { delegate: { enabled: true, caps: [...DEFAULT_DELEGATE_CAPS] }, ...extra });
const main = (s: PolicySnapshot, tool_name: string, tool_input: unknown, more: HookInput = {}) =>
  decide({ tool_name, tool_input, cwd: ctx.project, session_id: MGR, ...more }, s, nodePolicyFs, { HOME: ctx.home });
const grantAll = () => {
  const dir = join(home.app, "host", "grants");
  mkdirSync(dir, { recursive: true });
  const g = { id: "g1", agentType: "coder", caps: ALL, until: new Date(Date.now() + 3_600_000).toISOString(), reason: "r", by: MGR, at: new Date().toISOString() };
  writeFileSync(join(dir, `${MGR}.json`), JSON.stringify({ version: 1, grants: [g] }));
};
const EDITS = ["Edit", "Write", "MultiEdit", "NotebookEdit"];

describe("app-dir edit floor", () => {
  test("worker Edit of config.json is denied even with an edit grant, in every mode", () => {
    grantAll();
    for (const more of [{}, BYPASS]) {
      for (const t of EDITS) {
        const r = call(loose(), "coder", t, { file_path: join(home.app, "config.json"), notebook_path: join(home.app, "config.json") }, { session_id: MGR, ...more });
        expect([t, r.decision, r.rule]).toEqual([t, "deny", "app-dir"]);
      }
    }
    for (const p of ["policy.compiled.json", "host/grants/mgr-1.json", "host/mod/x.js", "policy-audit.jsonl", "new/file.txt"]) {
      expect([p, call(loose(), "general-purpose", "Write", { file_path: join(home.app, p) }).rule]).toEqual([p, "app-dir"]);
    }
  });
  test("a relative path, a `..` path or a symlink into the app dir is caught too", () => {
    mkdirSync(home.app, { recursive: true });
    symlinkSync(home.app, join(ctx.project, "lnk"));
    expect(call(loose(), "coder", "Write", { file_path: "lnk/config.json" }).rule).toBe("app-dir");
    expect(call(loose(), "coder", "Write", { file_path: join(ctx.project, "lnk", "config.json") }).rule).toBe("app-dir");
    expect(call(loose(), "coder", "Write", { file_path: `${ctx.project}/../${relative(ctx.root, home.app)}/config.json` }).rule).toBe("app-dir");
    expect(call(loose(), "coder", "Write", { file_path: join(home.app, "host", "..", "config.json") }).rule).toBe("app-dir");
  });
  test("main asks, in bypass too (never default)", () => {
    for (const more of [{}, BYPASS]) {
      expect(main(loose(), "Edit", { file_path: join(home.app, "config.json") }, more)).toMatchObject({ decision: "ask", rule: "app-dir" });
    }
  });
  test("main reading the app dir and editing elsewhere are not this floor", () => {
    expect(main(loose(), "Read", { file_path: join(home.app, "config.json") }).rule).not.toBe("app-dir");
    expect(main(loose(), "Read", { file_path: join(home.app, "config.json") }, BYPASS).rule).not.toBe("app-dir");
    expect(call(loose(), "coder", "Edit", { file_path: join(ctx.project, "a.ts") })).toMatchObject({ decision: "allow", rule: "role:coder.edit" });
  });
});

describe("app-dir read floor (workers)", () => {
  const reads = () => snapshotFor("autonomous", { coder: { read: "allow" } }, { delegate: { enabled: true, caps: [...DEFAULT_DELEGATE_CAPS] } });
  test("worker Read of the vault and Grep/Glob with a path under the app dir are denied, grants and bypass included", () => {
    grantAll();
    for (const more of [{}, BYPASS]) {
      const opts = { session_id: MGR, ...more };
      expect(call(reads(), "coder", "Read", { file_path: join(home.app, "host", "vault", "x") }, opts)).toMatchObject({ decision: "deny", cap: "read", rule: "app-dir" });
      expect(call(reads(), "coder", "Grep", { pattern: "k", path: join(home.app, "host") }, opts)).toMatchObject({ decision: "deny", rule: "app-dir" });
      expect(call(reads(), "general-purpose", "Glob", { pattern: "*", path: home.app }, opts)).toMatchObject({ decision: "deny", rule: "app-dir" });
    }
  });
  test("Grep without a path searches the project: no floor", () => {
    expect(call(reads(), "coder", "Grep", { pattern: "k" }).rule).not.toBe("app-dir");
  });
});

describe("bypass: outside-project and protected names never fall to default", () => {
  const OUT = () => [join(ctx.outside, "a.ts"), join(ctx.home, ".zshrc"), join(ctx.project, ".git", "hooks", "pre-commit"),
    join(ctx.project, ".claude", "settings.json"), join(ctx.project, ".claude", "settings.local.json"), `${ctx.project}/src/../a.ts`];
  test("main: an allow or default edit cell asks", () => {
    for (const s of [loose(), snapshotFor("balanced")]) {
      for (const p of OUT()) {
        const r = main(s, "Edit", { file_path: p }, BYPASS);
        expect([p, r.decision, r.rule]).toEqual([p, "ask", "bypass:outside-project"]);
      }
    }
    expect(main(loose(), "Edit", { file_path: join(ctx.outside, "a.ts") }).rule).toBe("outside-project"); // not bypass: unchanged
  });
  test("workers: escalated to deny regardless of snapshot.escalate, even with a grant", () => {
    grantAll();
    for (const escalate of [false, true]) {
      for (const p of OUT()) {
        const r = call(loose({ escalate }), "coder", "Edit", { file_path: p }, { session_id: MGR, ...BYPASS });
        expect([p, r.decision, r.rule]).toEqual([p, "deny", "escalated:bypass:outside-project"]);
        expect(r.reason.toLowerCase()).not.toContain("owner");
      }
    }
  });
  test("no outside-project outcome is default in bypass; a deny cell stays deny; in-project stays allowed", () => {
    for (const p of OUT()) {
      for (const role of ["coder", "reviewer", "general-purpose"]) expect(call(loose(), role, "Edit", { file_path: p }, BYPASS).decision).not.toBe("default");
    }
    // Reads keep the non-bypass outcome: an allow cell outside the project drops to default (Claude Code's own flow),
    // never ask, so a worker's bypass read of /tmp/x is not escalated to deny.
    const reads = snapshotFor("autonomous", { main: { read: "allow" }, coder: { read: "allow" } });
    expect(main(reads, "Read", { file_path: join(ctx.outside, "a.ts") }, BYPASS)).toMatchObject({ decision: "default", rule: "outside-project" });
    expect(call(reads, "coder", "Read", { file_path: "/tmp/x" }, BYPASS).decision).not.toBe("deny");
    expect(main(snapshotFor("balanced", { main: { edit: "deny" } }), "Edit", { file_path: join(ctx.outside, "a.ts") }, BYPASS).decision).toBe("deny");
    expect(main(loose(), "Edit", { file_path: join(ctx.project, "a.ts") }, BYPASS)).toMatchObject({ decision: "allow" });
  });
});
