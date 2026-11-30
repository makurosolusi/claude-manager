import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { loadConfig, configPath } from "../src/config/config.store.ts";
import { OPS } from "../src/control/ops.catalog.ts";
import { openDb } from "../src/db/db.schema.ts";
import { appTools } from "../src/mcp/mcp.app.ts";
import { decide, nodePolicyFs } from "../src/policy/policy.eval.ts";
import { policyAuditFilePath } from "../src/policy/policy.paths.ts";
import { seedUsage } from "./control.fixture.ts";
import { snapshotFor } from "./policy.eval.fixture.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const MID = "4b0cf840-1111-4222-8333-444455556666";
const tools = appTools({ managerId: MID, project: "/w/app" });
async function call(name: string, args: Record<string, unknown>) {
  const r = await tools.find((t) => t.name === name)!.handler(args);
  const text = r.content[0]!.text;
  return { error: r.isError === true, text, json: r.isError ? null : JSON.parse(text) };
}
const audit = () => (existsSync(policyAuditFilePath()) ? readFileSync(policyAuditFilePath(), "utf8").trim().split("\n").map((l) => JSON.parse(l)) : []);

test("four generic tools, not one per route", () => {
  expect(tools.map((t) => t.name)).toEqual(["app_read", "app_change", "usage", "open_link"]);
});

describe("app_read and app_change", () => {
  test("list gives every operation of that kind with its inputs", async () => {
    const [reads, writes] = [(await call("app_read", { op: "list" })).json, (await call("app_change", { op: "list" })).json];
    expect(reads.length + writes.length).toBe(OPS.length);
    expect(writes.find((w: { op: string }) => w.op === "agents.delete")).toMatchObject({ destructive: true, inputs: "agents delete <name>" });
  });
  test("a change runs the page's route and is recorded as this manager's", async () => {
    expect((await call("app_change", { op: "agents.disable", input: { name: "coder" } })).json).toMatchObject({ ok: true, op: "agents.disable" });
    expect((await loadConfig()).disabledRoles).toEqual(["coder"]);
    expect(audit()).toEqual([expect.objectContaining({ session_id: MID, rule: "manager-change:agents.disable" })]);
  });
  test("a destructive one shows first and needs confirm: true", async () => {
    await call("app_change", { op: "agents.create", input: { name: "gone", description: "d", tools: ["Read"] } });
    expect((await call("app_change", { op: "agents.delete", input: { name: "gone" } })).json).toMatchObject({ dryRun: true, before: { name: "gone" }, note: expect.stringContaining("confirm: true") });
    expect((await loadConfig()).customRoles.gone).toBeDefined();
    expect((await call("app_change", { op: "agents.delete", input: { name: "gone" }, confirm: true })).json).toMatchObject({ result: { removed: "gone" } });
  });
  test("dryRun changes nothing, also with confirm", async () => {
    await call("app_change", { op: "agents.disable", input: { name: "coder" }, dryRun: true, confirm: true });
    expect((await loadConfig()).disabledRoles).toEqual([]);
  });
  test("a write through app_read, an unknown operation and a bad input are tool errors that say what to do", async () => {
    expect(await call("app_read", { op: "agents.disable", input: { name: "coder" } })).toMatchObject({ error: true, text: expect.stringContaining("app_change") });
    expect(await call("app_change", { op: "nope" })).toMatchObject({ error: true, text: expect.stringContaining('op "list"') });
    expect(await call("app_change", { op: "agents.create", input: { name: "x", color: 1 } })).toMatchObject({ error: true });
    expect((await loadConfig()).disabledRoles).toEqual([]);
  });
  test("config.set validates, and refuses what is the owner's", async () => {
    expect((await call("app_change", { op: "config.set", input: { key: "hostMaxManagers", value: 7 } })).json).toMatchObject({ from: 4, to: 7 });
    expect((await call("app_change", { op: "config.reset", input: { key: "hostMaxManagers" } })).json).toMatchObject({ to: 4 });
    expect(await call("app_change", { op: "config.set", input: { key: "notifyCommand", value: ["sh"] } })).toMatchObject({ error: true, text: expect.stringContaining("Ask the owner") });
    expect(JSON.parse(readFileSync(configPath(), "utf8"))).not.toHaveProperty("notifyCommand");
  });
});

test("usage defaults to the manager's project and equals the command's numbers", async () => {
  const db = openDb();
  seedUsage(db, [{ session: "s1", cwd: "/w/app", cost: 4 }, { session: "s2", cwd: "/w/other", cost: 9 }]);
  db.close();
  expect((await call("usage", {})).json).toMatchObject({ scope: { project: "/w/app" }, total: { requests: 1, input: 10 }, estimate: expect.stringContaining("Estimate") });
  expect((await call("usage", { allProjects: true, by: "project" })).json).toMatchObject({ total: { requests: 2 }, by: "project" });
  expect(await call("usage", { since: "soon" })).toMatchObject({ error: true });
});

test("open_link gives the address or the map, and opens nothing", async () => {
  expect((await call("open_link", { page: "claude", tab: "memory" })).json).toEqual({ url: "http://127.0.0.1:5757/#/claude?tab=memory", running: false, start: "claude-manager dashboard" });
  expect((await call("open_link", {})).json.length).toBeGreaterThan(10);
  expect(await call("open_link", { page: "nope" })).toMatchObject({ error: true });
});

test("the hook never allows a worker these tools; the manager's own session has them", async () => {
  const snap = snapshotFor("balanced");
  const env = { CLAUDE_MANAGER_HOST_SESSION: MID };
  for (const t of tools) {
    const input = { tool_name: `mcp__cm__${t.name}`, tool_input: {}, session_id: MID, cwd: "/w/app" };
    for (const worker of ["coder", "reviewer", "unheard-of"]) expect(["ask", "deny"]).toContain(decide({ ...input, agent_id: "w1", agent_type: worker }, snap, nodePolicyFs, env).decision);
    expect([t.name, decide(input, snap, nodePolicyFs, env).decision]).toEqual([t.name, "allow"]);
  }
});
