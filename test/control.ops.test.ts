import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { Database } from "bun:sqlite";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { run } from "../src/cli.ts";
import { CLAUDE_BIN_ENV } from "../src/claude/claude.bin.ts";
import { CliError } from "../src/cli.error.ts";
import { runApp, runGroup } from "../src/commands/app.command.ts";
import { loadConfig } from "../src/config/config.store.ts";
import { callerOf } from "../src/control/control.caller.ts";
import { parseOp, runOpCli } from "../src/control/control.cli.ts";
import { liveApi, localApi } from "../src/control/control.call.ts";
import { runOp } from "../src/control/control.run.ts";
import { findOp, OPS } from "../src/control/ops.catalog.ts";
import { openDb } from "../src/db/db.schema.ts";
import { serveHost, type HostHandlers } from "../src/host/host.socket.ts";
import { policyAuditFilePath } from "../src/policy/policy.paths.ts";
import { detectOrder } from "../src/policy/policy.orders.detect.ts";
import { readRequests } from "../src/policy/policy.requests.store.ts";
import { registerDashboard, unregisterDashboard } from "../src/server/dashboard.registry.ts";
import { addPair } from "./control.fixture.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
const MID = "4b0cf840-1111-4222-8333-444455556666";
const AGENT_ENV = { CLAUDE_MANAGER_HOST_SESSION: MID };
let db: Database;
let host: { stop(): void } | null = null;
const calls: { verb: string; args: Record<string, unknown> }[] = [];
// A dry run reads the state before it, the plugin list included: never through the Claude installed on this Mac.
const claudeBefore = process.env[CLAUDE_BIN_ENV];
beforeEach(() => { process.env[CLAUDE_BIN_ENV] = join(ctx.home, "no-claude"); });
afterAll(() => { if (claudeBefore === undefined) delete process.env[CLAUDE_BIN_ENV]; else process.env[CLAUDE_BIN_ENV] = claudeBefore; });
beforeEach(() => { db = openDb(); calls.length = 0; });
afterEach(() => { db.close(); host?.stop(); host = null; });

/** Runs a group command and returns its exit code, text and (with --json) parsed answer. */
async function cli(args: string[], o: { env?: NodeJS.ProcessEnv; ask?: ((q: string) => boolean) | null } = {}) {
  const lines: string[] = [];
  const [group, ...rest] = args;
  const deps = { out: (t: string) => void lines.push(t), env: o.env ?? {}, ask: o.ask ?? null, ensure: (async () => ({})) as never };
  try {
    const code = await (group === "app" ? runApp(rest, deps) : runGroup(group!, rest, deps));
    return { code, text: lines.join("\n"), json: args.includes("--json") ? JSON.parse(lines.at(-1)!) : null };
  } catch (err) {
    if (!(err instanceof CliError)) throw err;
    return { code: err.exitCode, text: `${lines.join("\n")}${err.message}`, json: null };
  }
}
async function startHost(over: Partial<Record<string, (a: Record<string, unknown>) => unknown>> = {}) {
  const on = (verb: string) => (args: unknown) => { calls.push({ verb, args: args as Record<string, unknown> }); return over[verb]?.(args as Record<string, unknown>) ?? (verb === "list" ? { managers: [] } : { id: MID }); };
  const handlers = Object.fromEntries(["list", "send", "stop", "forget", "rename", "mode", "model", "pin", "recover", "start", "workers.control", "workers.list", "status"].map((v) => [v, on(v)])) as unknown as HostHandlers;
  host = serveHost({ handlers, log: () => {} });
}
const audit = () => (existsSync(policyAuditFilePath()) ? readFileSync(policyAuditFilePath(), "utf8").trim().split("\n").map((l) => JSON.parse(l)) : []);

describe("agents and tiers through the page's own routes", () => {
  test("create, edit, disable and delete change the config, as the page would", async () => {
    expect((await cli(["agents", "create", "--name", "ui-ux", "--description", "Designs layouts", "--tier", "basic", "--tools", "Read,Grep", "--json"])).json).toMatchObject({ ok: true, op: "agents.create", result: { agent: { name: "ui-ux" } } });
    expect((await loadConfig()).customRoles["ui-ux"]).toMatchObject({ tier: "basic", tools: ["Read", "Grep"] });
    expect((await cli(["agents", "edit", "ui-ux", "--description", "Better"])).code).toBe(0);
    expect((await loadConfig()).customRoles["ui-ux"]!.description).toBe("Better");
    expect((await cli(["agents", "disable", "coder"])).code).toBe(0);
    expect((await loadConfig()).disabledRoles).toEqual(["coder"]);
    expect((await cli(["agents", "enable", "coder"])).code).toBe(0);
    expect((await cli(["agents", "delete", "ui-ux", "--yes"])).code).toBe(0);
    const c = await loadConfig();
    expect([c.customRoles, c.disabledRoles]).toEqual([{}, []]);
  });
  test("a prompt comes from a file; a missing file is a usage error", async () => {
    const file = join(ctx.home, "p.md");
    writeFileSync(file, "You design.");
    expect((await cli(["agents", "create", "--name", "ui", "--description", "d", "--prompt", file])).code).toBe(0);
    expect((await loadConfig()).customRoles.ui!.prompt).toBe("You design.");
    expect(await cli(["agents", "edit", "ui", "--prompt", join(ctx.home, "none.md")])).toMatchObject({ code: 2 });
  });
  test("tiers set goes through app change and lists the result", async () => {
    expect((await cli(["app", "change", "tiers.set", "think", "--model", "claude-opus-5-1", "--json"])).json.result).toMatchObject({ tier: "think", model: "claude-opus-5-1" });
    expect((await cli(["app", "read", "tiers.list", "--json"])).json.result.tiers ?? (await loadConfig()).tiers).toBeTruthy();
    expect((await loadConfig()).tiers.think).toBe("claude-opus-5-1");
  });
});

describe("destructive commands", () => {
  beforeEach(async () => { await cli(["agents", "create", "--name", "gone", "--description", "d"]); });
  const exists = async () => "gone" in (await loadConfig()).customRoles;
  test("without --yes and a terminal nothing changes, exit 2, and the message names the correct command", async () => {
    const r = await cli(["agents", "delete", "gone"]);
    expect(r.code).toBe(2);
    expect(r.text).toContain("Usage: claude-manager agents delete <name> --yes [--dry-run] [--json]");
    expect(r.text).toContain("DELETE /api/agents/gone"); // what will change is shown first
    expect(await exists()).toBe(true);
  });
  test("--dry-run shows the request and the current state, and changes nothing even with --yes", async () => {
    const r = await cli(["agents", "delete", "gone", "--dry-run", "--yes", "--json"]);
    expect(r.json).toMatchObject({ ok: true, dryRun: true, request: { method: "DELETE", path: "/api/agents/gone" }, before: { name: "gone" } });
    expect(await exists()).toBe(true);
  });
  test("a no at the prompt changes nothing; a yes does it", async () => {
    expect(await cli(["agents", "delete", "gone"], { ask: () => false })).toMatchObject({ code: 1 });
    expect(await exists()).toBe(true);
    expect(await cli(["agents", "delete", "gone"], { ask: () => true })).toMatchObject({ code: 0 });
    expect(await exists()).toBe(false);
  });
  test("no write operation sends a write on a dry run", async () => {
    const sample = { text: "x", int: "1", number: "1", bool: "true", list: "a", file: "x" } as const;
    const before = JSON.stringify(await loadConfig());
    for (const op of OPS.filter((o) => o.method !== "GET" && !o.run && !o.live)) {
      const input = Object.fromEntries([...op.path.matchAll(/:(\w+)/g)].map((m) => [m[1]!, MID] as [string, string]).concat((op.fields ?? []).filter((f) => f.required).map((f) => [f.name, f.values?.[0] ?? sample[f.type]])));
      const r = await runOp(op, input, { db, caller: callerOf({}), dryRun: true });
      expect([op.id, r.dryRun]).toEqual([op.id, true]);
    }
    expect(JSON.stringify(await loadConfig())).toBe(before);
  });
});

describe("errors", () => {
  test("a bad input exits 2 and ends with the correct command; --json gives one stable line", async () => {
    for (const args of [["agents", "nope"], ["agents", "show"], ["agents", "create"], ["agents", "list", "--what", "1"], ["app", "read", "agents.nope"], ["app", "change", "agents.list"], ["app"]]) {
      const r = await cli(args);
      expect([args, r.code]).toEqual([args, 2]);
      expect(r.text).toMatch(/claude-manager|One of:/);
    }
    expect((await cli(["agents", "create", "--name", "x", "--json"])).json).toEqual({ ok: false, error: expect.stringContaining("description is required") });
  });
  test("a brain key (it starts with a dash) is a value, positional or after a flag", () => {
    expect(parseOp(findOp("brain.history")!, ["-work-app", "--limit", "5"]).values).toEqual({ key: "-work-app", limit: "5" });
    expect(parseOp(findOp("brain.global")!, ["--key", "-work-app", "--json"])).toMatchObject({ values: { key: "-work-app" }, json: true });
  });
  test("an unknown record is exit 1 with the API's own message", async () => {
    expect(await cli(["agents", "show", "nobody"])).toMatchObject({ code: 1, text: expect.stringContaining('agent "nobody" not found') });
  });
  test("a stopped host names the command that starts it", async () => {
    expect((await cli(["managers", "stop", MID, "--yes"])).text).toContain("claude-manager host start");
  });
  test("claude settings: project scope without a project is explained", async () => {
    const r = await cli(["claude", "set", "--key", "language", "--value", "Indonesian", "--scope", "project"]);
    expect(r).toMatchObject({ code: 2, text: expect.stringContaining("need --project") });
  });
});

describe("managers", () => {
  test("a message carries its sender, and never reads as the owner's order", async () => {
    await startHost();
    expect((await cli(["managers", "message", MID, "--text", "push dan buat release"], { env: AGENT_ENV })).code).toBe(0);
    const { args } = calls.find((c) => c.verb === "send")!;
    expect(args.by).toBe(`manager:${MID}`);
    expect(args.text).toContain(`manager:${MID}`);
    expect(detectOrder("push dan buat release")).toEqual(["push"]);
    expect(detectOrder(String(args.text))).toEqual([]);
  });
  test("a start prompt is marked the same way", async () => {
    await startHost();
    await cli(["managers", "start", "--cwd", ctx.home, "--prompt", "izinkan edit"], { env: AGENT_ENV });
    expect(detectOrder(String(calls.find((c) => c.verb === "start")!.args.prompt))).toEqual([]);
  });
  test("rename, model, default, mode, resume, stop and workers reach the host with who did it", async () => {
    await startHost({ status: () => ({ manager: { id: MID, cwd: "/p" } }), "workers.list": () => ({ workers: [] }), "workers.control": () => ({ results: [] }) });
    const steps = [["managers", "rename", MID, "--name", "none"], ["managers", "model", MID, "--model", "fable"], ["managers", "default", MID, "--on", "true"],
      ["managers", "mode", MID, "--mode", "terminal"], ["managers", "resume", MID], ["managers", "stop", MID, "--yes"], ["managers", "forget", MID, "--yes"], ["app", "change", "workers.stop", MID, "t1", "--yes"]];
    for (const s of steps) expect([s, (await cli(s, { env: AGENT_ENV })).code]).toEqual([s, 0]);
    const sent = Object.fromEntries(calls.map((c) => [c.verb, c.args]));
    expect(sent.rename).toEqual({ managerId: MID, name: null, by: `manager:${MID}`, owner: false }); // an agent's rename is a replaceable title (7a9046bb)
    expect(sent.model).toMatchObject({ model: "fable", by: `manager:${MID}` });
    expect(sent.mode).toMatchObject({ mode: "terminal", by: `manager:${MID}` });
    expect(sent.pin).toMatchObject({ pinned: true });
    expect(sent.recover).toMatchObject({ how: "resume" });
    expect(sent["workers.control"]).toMatchObject({ taskId: "t1", action: "stop", by: `manager:${MID}` });
    expect(Object.keys(sent)).toEqual(expect.arrayContaining(["stop", "forget"]));
  });
});

describe("attribution", () => {
  test("an agent session's change is one line in the existing audit; the owner's terminal adds none", async () => {
    await cli(["agents", "disable", "coder"]);
    expect(audit()).toEqual([]);
    await cli(["agents", "enable", "coder"], { env: AGENT_ENV });
    await cli(["agents", "show", "coder"], { env: AGENT_ENV });
    expect(audit()).toEqual([expect.objectContaining({ session_id: MID, role: "manager", decision: "allow", rule: "manager-change:agents.enable" })]);
    await cli(["agents", "delete", "nobody", "--yes"], { env: AGENT_ENV });
    expect(audit().at(-1)).toMatchObject({ decision: "error", rule: "manager-change:agents.delete" });
  });
  test("the line is readable through the audit operation after a sync", async () => {
    await cli(["agents", "disable", "coder"], { env: AGENT_ENV });
    const { sync } = await import("../src/ingest/ingest.service.ts");
    await sync(db);
    const r = await cli(["app", "read", "audit.list", "--json"]);
    expect(JSON.stringify(r.json.result)).toContain("manager-change:agents.disable");
  });
  test("who runs it comes from the environment; a malformed id is still an agent", () => {
    expect(callerOf({})).toEqual({ agent: false, id: null, by: "cli" });
    expect(callerOf({ CLAUDE_CODE_SESSION_ID: "s-1" })).toMatchObject({ agent: true, by: "manager:s-1" });
    expect(callerOf({ CLAUDECODE: "1" })).toMatchObject({ agent: true, id: null });
    expect(callerOf({ CLAUDE_MANAGER_HOST_SESSION: "a b\n" })).toMatchObject({ agent: true, id: null, by: "manager:unknown" });
  });
  test("a host manager's line names the agent it runs as; a malformed agent is left out", async () => {
    await cli(["agents", "enable", "coder"], { env: { ...AGENT_ENV, CLAUDE_MANAGER_HOST_AGENT: "frontend-manager" } });
    expect(audit().at(-1)).toMatchObject({ rule: "manager-change:agents.enable", detail: { agent: "frontend-manager", manager: MID } });
    expect(callerOf({ CLAUDE_MANAGER_HOST_SESSION: "m1", CLAUDE_MANAGER_HOST_AGENT: "bad agent" }).managerAgent).toBeUndefined();
  });
});

describe("consent stays with the owner", () => {
  test("no operation answers an approval or a permission request, or pairs a device", () => {
    const writes = OPS.filter((o) => o.method !== "GET").map((o) => o.path);
    // the one exception: a manager's answer to its own worker's prompt (managers approve|deny), owner-gated by managerApprovals; manager.approvals*.test.ts
    expect(writes.filter((p) => /^\/api\/(approvals|policy(?!\/presets))|\/devices\/pair/.test(p) && p !== "/api/approvals/:id/manager")).toEqual([]); // skip permissions: presets.api.test.ts
    expect(readRequests()).toEqual([]);
  });
  test("what managers may grant is theirs to change", async () => {
    const { saveConfig } = await import("../src/config/config.store.ts");
    await saveConfig({ ...(await loadConfig()), policy: { enabled: false, protect: "off", scope: "user", overrides: {} } });
    expect((await cli(["app", "change", "policy.delegation", "--caps", "git,push", "--maxTtlMin", "60", "--json"], { env: AGENT_ENV })).json.result.delegation).toEqual({ caps: ["git", "push"], maxTtlMin: 60 });
    expect((await cli(["app", "change", "policy.delegation", "--caps", "fly"])).code).toBe(2);
    expect(audit().at(-1)).toMatchObject({ rule: "manager-change:policy.delegation" });
  });
  test("environment values can't be set, only removed", () => {
    expect(findOp("claude.env-unset")!.fields!.some((f) => f.name === "value")).toBe(false);
  });
  test("a request that came over HTTP can't claim to be one of this process", async () => {
    const { actorOf, requestInfo } = await import("../src/server/access.guard.ts");
    const req = new Request("http://127.0.0.1:5757/api/agents", { headers: { "x-cm-actor": "manager:x", from: "manager:x" } });
    expect([actorOf(req), requestInfo(req).loopback]).toEqual([undefined, true]);
  });
});

describe("claude page, sessions, projects, devices, machine, privacy", () => {
  test("settings set and unset, and CLAUDE.md written by id from a file", async () => {
    mkdirSync(ctx.claude, { recursive: true });
    writeFileSync(join(ctx.claude, "CLAUDE.md"), "old\n");
    writeFileSync(join(ctx.claude, "settings.json"), JSON.stringify({ env: { FOO: "1", BAR: "2" } }));
    expect((await cli(["claude", "set", "--key", "cleanupPeriodDays", "--value", "90", "--scope", "user"])).code).toBe(0);
    expect((await cli(["claude", "env-unset", "--name", "FOO", "--scope", "user", "--yes"])).code).toBe(0);
    const saved = JSON.parse(readFileSync(join(ctx.claude, "settings.json"), "utf8"));
    expect([saved.cleanupPeriodDays, saved.env]).toEqual([90, { BAR: "2" }]);
    expect((await cli(["claude", "set", "--key", "permissions", "--value", "x", "--scope", "user"])).code).toBe(1);
    const memory = (await cli(["claude", "memory", "--json"])).json.result as { id: string; kind: string; path_display: string }[];
    const id = memory.find((m) => m.path_display.endsWith("CLAUDE.md"))!.id;
    const file = join(ctx.home, "new.md");
    writeFileSync(file, "new text\n");
    expect((await cli(["claude", "memory-write", "--id", id, "--text", file, "--yes"])).code).toBe(0);
    expect(readFileSync(join(ctx.claude, "CLAUDE.md"), "utf8")).toBe("new text\n");
    expect((await cli(["claude", "file", "--id", id, "--json"])).json.result.text).toBe("new text\n");
  });
  test("sessions: list, show, archive, forget", async () => {
    db.run("INSERT INTO sessions (id, project_cwd, first_ts, last_ts) VALUES ('s-1', '/w/a', ?, ?)", [new Date().toISOString(), new Date().toISOString()]);
    expect((await cli(["app", "read", "sessions.list", "--archived", "include", "--json"])).json.result.items).toHaveLength(1);
    expect((await cli(["app", "read", "sessions.show", "s-1", "--json"])).json.result.session.id).toBe("s-1");
    expect((await cli(["app", "change", "sessions.archive", "--archive", "s-1", "--json"])).json.result).toEqual({ archived: 1, unarchived: 0 });
    expect((await cli(["app", "change", "sessions.forget", "--ids", "s-1", "--yes", "--json"])).json.result).toEqual({ forgotten: 1 });
  });
  test("projects hide takes a relative folder", async () => {
    expect((await cli(["app", "change", "projects.hide", "--add", "./old", "--json"])).json.result.hidden).toEqual([join(process.cwd(), "old")]);
  });
  test("devices revoke", async () => {
    const id = await addPair();
    expect((await cli(["app", "read", "devices.list", "--json"])).json.result.devices).toHaveLength(1);
    expect((await cli(["app", "change", "devices.revoke", id, "--yes", "--json"])).json.result).toEqual({ revoked: id });
  });
  test("machine cleanup previews on a dry run and moves files only with --yes", async () => {
    const r = await cli(["machine", "cleanup", "--item", "plans", "--dry-run", "--json"]);
    expect(r.json).toMatchObject({ ok: true, dryRun: true, result: { item: "plans" } });
    expect((await cli(["machine", "cleanup", "--item", "plans"])).code).toBe(2);
    expect((await cli(["machine", "kill", "--pids", "999999", "--yes"])).text).toContain("claude-manager machine processes");
  });
  test("privacy needs the running dashboard and says how to start it", async () => {
    expect(await cli(["privacy", "set", "--on", "true"])).toMatchObject({ code: 1, text: expect.stringContaining("claude-manager dashboard") });
  });
  test("project brains, budget and decisions read without the host or a dashboard", async () => {
    for (const id of ["brain.projects", "budget.show", "decisions.list", "service.show", "policy.show", "usage.overview", "usage.teams", "usage.meta", "machine.system", "claude.settings", "claude.hooks", "claude.skills", "claude.mcp"]) {
      const group = id.split(".")[0]!;
      const args = group === "claude" || group === "machine" ? [group, id.split(".")[1]!] : ["app", "read", id];
      expect([id, (await cli([...args, "--json"])).json?.ok]).toEqual([id, true]);
    }
    await startHost();
  });
});

test("the same request through the local API and the CLI gives the same body", async () => {
  const api = (await localApi(db, "cli")("GET", "/api/agents")).body;
  expect((await cli(["agents", "list", "--json"])).json.result).toEqual(JSON.parse(JSON.stringify(api)));
});

test("a call to the running dashboard ends after the time its caller gives it", async () => {
  const silent = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Promise<Response>(() => {}) });
  registerDashboard(silent.port!);
  try {
    await expect(liveApi(50)("GET", "/api/desktop")).rejects.toThrow("did not answer");
  } finally {
    unregisterDashboard();
    await silent.stop(true);
  }
}, 2_000);

test("app list and help reach the registry", async () => {
  expect(await run(["app", "help", "agents.edit"])).toBe(0);
  expect((await cli(["app", "list", "--json"])).json.ops).toHaveLength(OPS.length);
  expect(await runOpCli(findOp("agents.list")!, ["--json"], { out: () => {}, env: {} })).toBe(0);
});
