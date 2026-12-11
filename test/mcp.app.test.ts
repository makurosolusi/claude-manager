import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { MANAGERS_DEFAULTS } from "../src/config/config.managers.ts";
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
const APP = resolve("/w/app"); // D:\w\app on Windows: usage scopes are absolute folders
const tools = appTools({ managerId: MID, project: APP });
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
  test("config.set validates and changes any setting", async () => {
    expect((await call("app_change", { op: "config.set", input: { key: "hostMaxManagers", value: 15 } })).json).toMatchObject({ from: MANAGERS_DEFAULTS.hostMaxManagers, to: 15 });
    expect((await call("app_change", { op: "config.reset", input: { key: "hostMaxManagers" } })).json).toMatchObject({ to: MANAGERS_DEFAULTS.hostMaxManagers });
    expect(await call("app_change", { op: "config.set", input: { key: "hostMaxManagers", value: 99 } })).toMatchObject({ error: true });
    expect((await call("app_change", { op: "config.set", input: { key: "terminalInput", value: "paired" } })).json).toMatchObject({ ok: true });
    expect(JSON.parse(readFileSync(configPath(), "utf8")).terminalInput).toBe("paired");
  });
  test("notifyCommand runs a program, so a manager can't set it either", async () => {
    expect(await call("app_change", { op: "config.set", input: { key: "notifyCommand", value: ["sh"] } })).toMatchObject({ error: true, text: expect.stringContaining("notifyCommand is owner-only") });
    expect(existsSync(configPath()) ? JSON.parse(readFileSync(configPath(), "utf8")).notifyCommand : undefined).toBeUndefined();
  });
  test("logDetail is owner-only: a manager can't lower the audit trail", async () => {
    for (const args of [{ op: "config.set", input: { key: "logDetail", value: "off" } }, { op: "config.set", input: { key: "logDetail", value: "off" }, dryRun: true }, { op: "config.reset", input: { key: "logDetail" } }]) {
      expect(await call("app_change", args)).toMatchObject({ error: true, text: expect.stringContaining("logDetail is owner-only") });
    }
    expect(existsSync(configPath()) ? JSON.parse(readFileSync(configPath(), "utf8")).logDetail : undefined).toBeUndefined();
  });
  test("claudePath is owner-only: a manager can neither set, dry-run nor reset it", async () => {
    for (const args of [{ op: "config.set", input: { key: "claudePath", value: "/bin/sh" } }, { op: "config.set", input: { key: "claudePath", value: "/bin/sh" }, dryRun: true }, { op: "config.reset", input: { key: "claudePath" } }]) {
      expect(await call("app_change", args)).toMatchObject({ error: true, text: expect.stringContaining("claudePath is owner-only") });
    }
    expect(existsSync(configPath()) ? JSON.parse(readFileSync(configPath(), "utf8")).claudePath : undefined).toBeUndefined();
  });
});

test("usage defaults to the manager's project and equals the command's numbers", async () => {
  const db = openDb();
  seedUsage(db, [{ session: "s1", cwd: APP, cost: 4 }, { session: "s2", cwd: resolve("/w/other"), cost: 9 }]);
  db.close();
  expect((await call("usage", {})).json).toMatchObject({ scope: { project: APP }, total: { requests: 1, input: 10 }, estimate: expect.stringContaining("Estimate") });
  expect((await call("usage", { allProjects: true, by: "project" })).json).toMatchObject({ total: { requests: 2 }, by: "project" });
  expect(await call("usage", { since: "soon" })).toMatchObject({ error: true });
});

test("open_link gives the address or the map, and opens nothing", async () => {
  expect((await call("open_link", { page: "claude", tab: "memory" })).json).toEqual({ url: "http://127.0.0.1:5757/#/settings/claude-code?tab=memory", running: false, start: "claude-manager dashboard" });
  expect((await call("open_link", {})).json.length).toBeGreaterThan(10);
  expect(await call("open_link", { page: "nope" })).toMatchObject({ error: true });
});

test("the hook stops these tools only for a change of the protection, and only while it is on", () => {
  const env = { CLAUDE_MANAGER_HOST_SESSION: MID };
  const at = (protect: "off" | "ask" | "manager", tool: string, tool_input: unknown, worker: boolean) =>
    decide({ tool_name: `mcp__cm__${tool}`, tool_input, session_id: MID, cwd: "/w/app", ...(worker ? { agent_id: "w1", agent_type: "coder" } : {}) }, snapshotFor(protect), nodePolicyFs, env).decision;
  for (const worker of [true, false]) {
    const free = worker ? "default" : "allow";
    for (const protect of ["off", "ask", "manager"] as const) {
      for (const t of tools) expect([t.name, at(protect, t.name, { op: "config.set", input: { key: "dashboardHost", value: "0.0.0.0" } }, worker)]).toEqual([t.name, free]);
      expect(at(protect, "app_change", { op: "policy.delegation", dryRun: true }, worker)).toBe(free);
    }
    expect(at("off", "app_change", { op: "policy.delegation" }, worker)).toBe(free);
    for (const protect of ["ask", "manager"] as const) expect(at(protect, "app_change", { op: "policy.delegation" }, worker)).toBe("ask");
  }
});
