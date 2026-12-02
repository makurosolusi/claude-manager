import type { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { run } from "../src/cli.ts";
import { CliError } from "../src/cli.error.ts";
import { applyOverride, nextOverrides, pickRoleOverrides } from "../src/config/config.roles.ts";
import { configPath, loadConfig, parseConfig } from "../src/config/config.store.ts";
import { openDb } from "../src/db/db.schema.ts";
import { install } from "../src/install/install.service.ts";
import { resolveTarget } from "../src/install/install.target.ts";
import { uninstall } from "../src/install/uninstall.service.ts";
import { PRESET_ROLES } from "../src/roles/roles.presets.ts";
import { allRoles, resolveRoles } from "../src/roles/roles.registry.ts";
import { canEdit, EDIT_RULE, NO_EDIT_RULE, renderRole } from "../src/roles/roles.render.ts";
import { addRole, updateRole } from "../src/roles/roles.service.ts";
import type { AgentWriteResult } from "../src/server/agents.types.ts";
import { handleRequest } from "../src/server/dashboard.api.ts";
import type { WriteSession } from "../src/server/write.guard.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
const PORT = 5757;
const BASE = `http://127.0.0.1:${PORT}`;
const TOKEN = "t".repeat(64); // test-only token
const RW: WriteSession = { readOnly: false, token: TOKEN };
const agentFile = (name: string) => join(ctx.claude, "agents", `${name}.md`);
const preset = (name: string) => PRESET_ROLES.find((r) => r.name === name)!;
const role = async (name: string) => allRoles(await loadConfig()).find((r) => r.name === name)!;
const out: string[] = [];
async function cli(...argv: string[]) {
  const log = console.log;
  console.log = (...a: unknown[]) => void out.push(a.join(" "));
  try {
    return await run(argv);
  } finally {
    console.log = log;
  }
}

describe("manager default", () => {
  test("has Bash, Write and Edit (not NotebookEdit), and the owner-intent document rule", () => {
    const m = preset("manager");
    expect(m.tools).toContain("Bash");
    for (const t of ["Edit", "Write"]) expect(m.tools).toContain(t);
    expect(m.tools).not.toContain("NotebookEdit");
    expect(canEdit(m)).toBe(true);
    const text = renderRole(m, [m]);
    expect(text).toContain(EDIT_RULE);
    expect(text).toContain("Write owner-intent documents yourself");
    expect(text).toContain("Owner-intent documents need at least `sonnet`");
    expect(text).not.toContain(NO_EDIT_RULE);
  });

  test("writer defaults to sonnet", () => {
    expect(renderRole(preset("writer"), [])).toContain("model: sonnet");
  });

  test("the edit rule follows the effective tools", () => {
    const m = preset("manager");
    expect(renderRole(applyOverride(m, { tools: m.tools!.filter((t) => t !== "Edit" && t !== "Write") }), [])).toContain(NO_EDIT_RULE);
    expect(renderRole(applyOverride(m, { tools: null }), [])).toContain(EDIT_RULE); // inherit all
    expect(renderRole(applyOverride(m, { tools: null, disallowedTools: ["Edit", "Write"] }), [])).toContain(NO_EDIT_RULE);
  });
});

describe("override merge", () => {
  test("allRoles applies roleOverrides over the defaults; null clears a list", async () => {
    const config = { ...(await loadConfig()), roleOverrides: { coder: { description: "Mine", disallowedTools: null, color: "red" }, architect: { tools: null } } };
    const coder = allRoles(config).find((r) => r.name === "coder")!;
    expect([coder.description, coder.disallowedTools, coder.color, coder.prompt]).toEqual(["Mine", undefined, "red", preset("coder").prompt]);
    expect(allRoles(config).find((r) => r.name === "architect")!.tools).toBeUndefined();
  });

  test("nextOverrides drops values equal to the default and empties to undefined", () => {
    const base = preset("coder");
    expect(nextOverrides(undefined, "coder", base, { description: base.description, disallowedTools: ["mcp__cm", "Agent"] })).toBeUndefined();
    const set = nextOverrides(undefined, "coder", base, { color: "red" });
    expect(set).toEqual({ coder: { color: "red" } });
    expect(nextOverrides(set, "coder", base, {}, ["color"])).toBeUndefined();
  });

  test("config.json: a bad override is a server error naming the field", () => {
    expect(pickRoleOverrides(undefined)).toEqual({});
    expect(pickRoleOverrides({ coder: { prompt: "  " } })).toEqual({}); // blank prompt = default
    const bad = JSON.stringify({ roleOverrides: { coder: { tools: ["Nope"] } } });
    const err = (() => { try { parseConfig(bad, "c.json"); } catch (e) { return e; } })() as CliError;
    expect(err.reason).toBe("server");
    expect(err.message).toStartWith("config.json roleOverrides.coder.tools: unknown tool");
  });
});

describe("updateRole overrides and reset", () => {
  test("preset fields are stored as overrides; reset per field and for the whole role", async () => {
    let c = updateRole(await loadConfig(), "manager", { tools: ["Agent", "Read", "Edit"], prompt: "Lead. {{EDIT_RULE}}", model: { pin: "fable" } });
    expect(c.roleOverrides).toEqual({ manager: { tools: ["Agent", "Read", "Edit"], prompt: "Lead. {{EDIT_RULE}}", basedOn: expect.stringMatching(/^[0-9a-f]{64}$/) } });
    c = updateRole(c, "manager", { reset: ["tools"] });
    expect(c.roleOverrides).toEqual({ manager: { prompt: "Lead. {{EDIT_RULE}}", basedOn: expect.any(String) } });
    expect(c.roleModels.manager).toBe("fable");
    c = updateRole(c, "manager", { reset: true });
    expect(c.roleOverrides).toBeUndefined();
    expect(c.roleModels.manager).toBeUndefined();
  });

  test("an empty prompt and the default tier both reset", async () => {
    let c = updateRole(await loadConfig(), "writer", { prompt: "x", model: { tier: "basic" } });
    c = updateRole(c, "writer", { prompt: "", model: { tier: "work" } });
    expect(c.roleOverrides).toBeUndefined();
    expect(c.roleModels.writer).toBeUndefined();
  });

  test("custom roles override blocked tools and color; their own fields have no reset", async () => {
    const base = addRole(await loadConfig(), { name: "ui-ux", description: "UI", model: { tier: "work" }, tools: null });
    expect(allRoles(base).find((r) => r.name === "ui-ux")!.disallowedTools).toEqual(["Agent"]);
    let c = updateRole(base, "ui-ux", { disallowed_tools: [], color: "pink", description: "UI 2" });
    expect(c.roleOverrides).toEqual({ "ui-ux": { disallowedTools: null, color: "pink" } });
    expect(c.customRoles["ui-ux"]!.description).toBe("UI 2");
    expect(() => updateRole(c, "ui-ux", { reset: ["description"] })).toThrow("custom agents only reset");
    c = updateRole(c, "ui-ux", { reset: true });
    expect(c.roleOverrides).toBeUndefined();
  });

  test("the face (icon) is an override: set on create or edit, never rendered into the agent file, reset back to the role's bot", async () => {
    const base = addRole(await loadConfig(), { name: "ui-ux", description: "UI", model: { tier: "work" }, tools: null, icon: "bot:wizard:violet" });
    expect(base.roleOverrides).toEqual({ "ui-ux": { icon: "bot:wizard:violet" } });
    const r = allRoles(base).find((x) => x.name === "ui-ux")!;
    expect(r.icon).toBe("bot:wizard:violet");
    expect(renderRole(r, [])).not.toContain("wizard");
    let c = updateRole(base, "manager", { icon: "bot:king:amber" });
    expect(c.roleOverrides?.manager).toEqual({ icon: "bot:king:amber" });
    c = updateRole(c, "ui-ux", { reset: ["icon"] });
    expect(c.roleOverrides?.["ui-ux"]).toBeUndefined();
    for (const bad of ["king:amber", "bot:nope:red", "bot:king:magenta", 7]) {
      expect(() => updateRole(base, "ui-ux", { icon: bad as string })).toThrow('icon must be "bot:<id>:<colour>"');
      expect(() => addRole(base, { name: "x-bad", description: "d", model: { tier: "work" }, tools: null, icon: bad as string })).toThrow("icon must be");
    }
  });
});

describe("CLI and install path", () => {
  test("roles edit --tools/--disallowed-tools/--color/--reset re-renders the file and the list marks it", async () => {
    await cli("install");
    const before = readFileSync(agentFile("reviewer"), "utf8");
    await cli("roles", "edit", "reviewer", "--tools", "Read,Grep", "--color", "pink");
    const text = readFileSync(agentFile("reviewer"), "utf8");
    expect(text).toContain("tools: Read, Grep\n");
    expect(text).toContain("color: pink\n");
    out.length = 0;
    await cli("roles");
    expect(out.find((l) => l.startsWith("reviewer"))).toEndWith("[customized: tools, color]");
    await cli("roles", "edit", "reviewer", "--reset", "tools");
    expect((await role("reviewer")).tools).toEqual(["Read", "Grep", "Glob", "Bash"]);
    await cli("roles", "edit", "reviewer", "--reset");
    expect((await loadConfig()).roleOverrides).toBeUndefined();
    expect(readFileSync(agentFile("reviewer"), "utf8")).toBe(before);
  });

  test("install gives an old manager.md the new default unless overridden", async () => {
    const target = resolveTarget("user");
    await install(target, await loadConfig());
    expect(readFileSync(agentFile("manager"), "utf8")).toMatch(/^tools: .*Bash/m);
    await cli("roles", "edit", "manager", "--tools", "Agent,Read");
    await install(target, await loadConfig());
    expect(readFileSync(agentFile("manager"), "utf8")).toMatch(/^tools: Agent, Read$/m);
  });

  test("uninstall after overrides restores a pre-existing file byte-for-byte", async () => {
    const mine = "---\nname: coder\ndescription: mine\n---\nmine\n";
    await Bun.write(agentFile("coder"), mine);
    const target = resolveTarget("user");
    await install(target, await loadConfig(), { force: true });
    await cli("roles", "edit", "coder", "--disallowed-tools", "none", "--color", "red");
    expect(readFileSync(agentFile("coder"), "utf8")).toContain("color: red");
    await uninstall(target);
    expect(readFileSync(agentFile("coder"), "utf8")).toBe(mine);
  });

  test("resolveRoles hands the render the effective role", async () => {
    await cli("install");
    await cli("roles", "edit", "architect", "--description", "Plans: big & small");
    const r = resolveRoles(await loadConfig()).find((x) => x.name === "architect")!;
    expect(readFileSync(agentFile("architect"), "utf8")).toContain('description: "Plans: big & small"');
    expect(r.description).toBe("Plans: big & small");
  });
});

describe("PATCH /api/agents/manager", () => {
  let db: Database;
  beforeEach(() => { db = openDb(); });
  afterEach(() => db.close());
  const send = async (body: unknown) => {
    const list = (await handleRequest(new Request(`${BASE}/api/agents`), db, PORT, undefined, RW))!;
    const headers = { origin: BASE, "x-cm-token": TOKEN, "content-type": "application/json", "if-match": ((await list.json()) as { etag: string }).etag };
    return (await handleRequest(new Request(`${BASE}/api/agents/manager`, { method: "PATCH", headers, body: JSON.stringify(body) }), db, PORT, undefined, RW))!;
  };

  test("edits a preset, reports customized + defaults, and resets", async () => {
    await cli("install");
    const res = await send({ tools: ["Agent", "Read", "Bash"], description: "Lead", disallowed_tools: ["WebFetch"] });
    expect(res.status).toBe(200);
    const { agent } = (await res.json()) as AgentWriteResult;
    expect(agent.customized).toEqual(["description", "tools", "disallowed_tools"]);
    expect(agent.defaults).toMatchObject({ description: preset("manager").description, tools: preset("manager").tools, tier: "think" });
    expect(agent.tools).toEqual(["Agent", "Read", "Bash"]);
    expect(readFileSync(agentFile("manager"), "utf8")).toContain(NO_EDIT_RULE);
    const reset = (await (await send({ reset: true })).json()) as AgentWriteResult;
    expect(reset.agent.customized).toEqual([]);
    expect(readFileSync(agentFile("manager"), "utf8")).toContain(EDIT_RULE);
  });

  test("PATCH icon saves the face on the row (customized: icon); a bad ref is 400", async () => {
    await cli("install");
    const { agent } = (await (await send({ icon: "bot:king:amber" })).json()) as AgentWriteResult;
    expect(agent.icon).toBe("bot:king:amber");
    expect(agent.customized).toEqual(["icon"]);
    expect((await send({ icon: "bot:king" })).status).toBe(400);
  });

  test("a bad reset list is 400", async () => {
    await cli("install");
    const res = await send({ reset: ["nope"] });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toStartWith("reset must be true or a list of");
    expect((await loadConfig()).roleOverrides).toBeUndefined();
  });
});

test("config.json keeps no roleOverrides key once everything is reset", async () => {
  await cli("install");
  await cli("roles", "edit", "writer", "--color", "red");
  await cli("roles", "edit", "writer", "--color", "yellow"); // the default
  expect("roleOverrides" in JSON.parse(readFileSync(configPath(), "utf8"))).toBe(false);
});
