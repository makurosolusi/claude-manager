import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { loadConfig } from "../src/config/config.store.ts";
import { install } from "../src/install/install.service.ts";
import { resolveTarget } from "../src/install/install.target.ts";
import { applyPolicy } from "../src/policy/policy.apply.ts";
import { decide, nodePolicyFs, parseSnapshot } from "../src/policy/policy.eval.ts";
import { policySnapshotPath } from "../src/policy/policy.paths.ts";
import { applyPreset, setMainUsesAgentRow } from "../src/policy/policy.service.ts";
import type { PolicyResponse } from "../src/server/policy.types.ts";
import { MAIN_AGENT_NOTE, PolicyMatrix } from "../src/web/components/policy.matrix.tsx";
import { snapshotFor } from "./policy.eval.fixture.ts";
import { useTempHome } from "./test.home.ts";

// Task: a main session started with `claude --agent manager` reads the manager row (`mainUsesAgentRow`, default on).

const SID = "sess-main-1"; // test-only
const snap = snapshotFor("balanced");
const shell = (input: Record<string, unknown>, s = snap) => decide({ tool_name: "Bash", tool_input: { command: "ls" }, cwd: "/tmp", ...input }, s, nodePolicyFs, {});

describe("main session row", () => {
  test("main with the manager agent → the manager row (shell allow)", () => {
    expect(shell({ agent_type: "manager" })).toMatchObject({ row: "manager", decision: "allow", rule: "role:manager.shell" });
  });
  test("main with no agent → the main row", () => {
    expect(shell({})).toMatchObject({ row: "main", decision: "default" });
    expect(shell({ agent_type: "unknown" }).row).toBe("main"); // reserved names never pick a row
  });
  test("flag off → the main row, even started as the manager", () => {
    expect(shell({ agent_type: "manager" }, { ...snap, mainUsesAgentRow: false })).toMatchObject({ row: "main", decision: "default" });
  });
  test("a subagent is unaffected: its own row, unknown when the matrix has none", () => {
    expect(shell({ agent_id: "a1", agent_type: "manager" }, { ...snap, mainUsesAgentRow: false }).row).toBe("manager");
    expect(shell({ agent_id: "a1", agent_type: "ghost" }).row).toBe("unknown");
  });
  test("the host manager keeps its own cm tools on the manager row (no control cap)", () => {
    const r = decide({ tool_name: "mcp__cm__grant_worker", tool_input: {}, session_id: SID, agent_type: "manager" }, snap, nodePolicyFs, { CLAUDE_MANAGER_HOST_SESSION: SID });
    expect(r).toMatchObject({ row: "manager", cap: "mcp", decision: "allow", rule: "main:cm-tools" });
  });
  test("a bad snapshot flag is refused (the hook fails open)", () => {
    expect(() => parseSnapshot(JSON.stringify({ ...snap, mainUsesAgentRow: "yes" }))).toThrow("bad mainUsesAgentRow");
  });
});

describe("mainUsesAgentRow config", () => {
  useTempHome();
  test("compiled into the snapshot (default true), survives a preset change, and can be turned off", async () => {
    await install(resolveTarget("user"), await loadConfig());
    await applyPolicy((c) => applyPreset(c, "balanced", "user"));
    const compiled = () => JSON.parse(readFileSync(policySnapshotPath(), "utf8")).mainUsesAgentRow;
    expect(compiled()).toBe(true);
    await applyPolicy((c) => setMainUsesAgentRow(c, false));
    await applyPolicy((c) => applyPreset(c, "strict", "user"));
    expect(compiled()).toBe(false);
    expect((await loadConfig()).policy!.mainUsesAgentRow).toBe(false);
  });
});

describe("matrix note", () => {
  const policy = (mainUsesAgentRow?: boolean) => ({
    status: "enforced", reasons: [], rows: snapshotRows(), settings_path: null, hook_command: null, hook_source: "binary", can_apply: true,
    installed_scopes: [], warnings: [], audit_summary: [], sleep: null, etag: "e",
    config: { enabled: true, preset: "balanced", scope: "user", overrides: {}, ...(mainUsesAgentRow === undefined ? {} : { mainUsesAgentRow }) },
  }) as unknown as PolicyResponse; // test-only: the fields the matrix reads
  const html = (p: PolicyResponse) => renderToStaticMarkup(createElement(PolicyMatrix, { policy: p, editable: false, onChanged: () => {}, onFailure: () => {} }));

  test("the main row says it uses the manager row when started as the manager; flag off says your own session", () => {
    expect(html(policy())).toContain(MAIN_AGENT_NOTE);
    expect(html(policy(false))).not.toContain(MAIN_AGENT_NOTE);
    expect(html(policy(false))).toContain("your own session");
  });
});

function snapshotRows() {
  return Object.entries(snap.matrix).map(([row, cells]) => ({
    row, kind: row === "main" ? "main" : row === "unknown" ? "unknown" : "preset",
    cells: Object.fromEntries(Object.entries(cells).map(([c, d]) => [c, { decision: d, source: "preset" }])),
  }));
}
