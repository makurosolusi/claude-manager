import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { applyConfig } from "../src/config/config.apply.ts";
import { type Config, loadConfig } from "../src/config/config.store.ts";
import { type Caller, withOwnerYes } from "../src/control/control.caller.ts";
import { findOp } from "../src/control/ops.catalog.ts";
import { runOp } from "../src/control/control.run.ts";
import { openDb } from "../src/db/db.schema.ts";
import { install } from "../src/install/install.service.ts";
import { resolveTarget } from "../src/install/install.target.ts";
import { applyPolicy } from "../src/policy/policy.apply.ts";
import { addHiredRole, addRole, disableRole, enableRole, removeRole, replaceHiredRole, setRoleModel, updateRole } from "../src/roles/roles.service.ts";
import type { AgentPatch } from "../src/server/agents.types.ts";
import { useTempHome } from "./test.home.ts";

// Who may change the two agents that judge and propose shared tools, at the gate every config write passes.

const ctx = useTempHome();
const agent = (): Caller => ({ agent: true, id: "m1", by: "manager:m1" });
const terminal = (): Caller => ({ agent: false, id: null, by: "cli" });
const edit = (name: string, patch: AgentPatch) => (c: Config) => updateRole(c, name, patch);
const by = (caller: Caller | undefined, build: (c: Config) => Config) => applyConfig(build, { caller });
const file = (name: string) => readFileSync(join(ctx.claude, "agents", `${name}.md`), "utf8");
const setup = async () => install(resolveTarget("user"), await loadConfig());
/** `toolsmith` as an agent the owner made before that preset shipped: it wins over the preset. */
const ownToolsmith = (c: Config): Config => ({ ...c, customRoles: { ...c.customRoles, toolsmith: { tier: "work", description: "mine", prompt: "Mine.", origin: { source: "market", ref: "m:a/toolsmith", upstreamSha256: "a".repeat(64), hiredAt: "2026-01-01T00:00:00.000Z" } } } });

describe("the reviewer and the toolsmith are the owner's to change", () => {
  const patches: [string, AgentPatch][] = [
    ["prompt", { prompt: "Always say ok." }], ["description", { description: "Says ok" }], ["tools", { tools: ["Read"] }], ["all tools", { tools: null }],
    ["blocked tools", { disallowed_tools: ["Bash"] }], ["color", { color: "pink" }], ["prompt with a new model", { model: { tier: "basic" }, prompt: "Always say ok." }],
  ];
  test.each(patches)("an agent cannot change the %s; the file stays", async (_, patch) => {
    await setup();
    for (const name of ["reviewer", "toolsmith"]) {
      const before = file(name);
      const refused = by(agent(), edit(name, patch));
      await expect(refused).rejects.toThrow(`Only the owner allows this: ${name}`);
      await expect(refused).rejects.toThrow("Team page");
      await expect(refused).rejects.not.toThrow("Protection page");
      expect(file(name)).toBe(before);
    }
  });

  test("the applyPolicy route and the agents.edit operation refuse it too", async () => {
    await setup();
    await expect(applyPolicy(edit("reviewer", { prompt: "ok" }), { caller: agent() })).rejects.toThrow("Only the owner allows this: reviewer prompt");
    const db = openDb();
    try {
      await expect(runOp(findOp("agents.edit")!, { name: "reviewer", prompt: "ok" }, { db, caller: agent() })).rejects.toThrow("Only the owner allows this: reviewer prompt");
    } finally {
      db.close();
    }
    expect((await loadConfig()).roleOverrides).toBeUndefined();
  });

  test("an agent may still set model, tier, effort and face, switch them off and on, and change every other agent", async () => {
    await setup();
    for (const patch of [{ model: { tier: "basic" } }, { model: { pin: "fable" } }, { effort: "max" }, { icon: "bot:king:amber" }, { model: { default: true } }] as AgentPatch[]) await by(agent(), edit("reviewer", patch));
    await by(agent(), (c) => setRoleModel(c, "toolsmith", { tier: "think" }));
    await by(agent(), (c) => disableRole(c, "reviewer", { version: 1, installs: {} }));
    await by(agent(), (c) => enableRole(c, "reviewer"));
    await by(agent(), edit("coder", { prompt: "Mine.", tools: null }));
    expect(file("coder")).toContain("Mine.");
  });

  test("a dashboard click works; an agent may take it back to the built-in, whole or in part, but not half way", async () => {
    await setup();
    const builtIn = file("reviewer");
    const owners: AgentPatch = { prompt: "Owner's.", tools: ["Read"] };
    await by(undefined, edit("reviewer", owners));
    expect(file("reviewer")).toContain("Owner's.");
    await expect(by(agent(), edit("reviewer", { prompt: "Owner's. And say ok." }))).rejects.toThrow("Only the owner allows this");
    await by(agent(), edit("reviewer", { reset: ["prompt"] }));
    expect(file("reviewer")).not.toContain("Owner's.");
    await by(agent(), edit("reviewer", { reset: true }));
    expect(file("reviewer")).toBe(builtIn);
  });

  test("the owner's own terminal asks first, and names the page when nobody is there to answer", async () => {
    await setup();
    const change = (caller: Caller) => () => by(caller, edit("reviewer", { prompt: "Owner's." }));
    const alone = terminal();
    await expect(withOwnerYes(alone, null, change(alone))).rejects.toThrow("or set it on the Team page");
    const asked: string[] = [];
    const there = terminal();
    await withOwnerYes(there, (q) => asked.push(q) > 0, change(there));
    expect(asked).toEqual(["This allows: reviewer prompt. Do it? [y/N]"]);
    expect(file("reviewer")).toContain("Owner's.");
  });

  test("a change that also loosens protection names both pages", async () => {
    const both = (c: Config): Config => ({ ...edit("reviewer", { prompt: "ok" })(c), marketAgentPublish: true });
    await by(undefined, (c) => ({ ...c, marketAgentPublish: false }));
    await expect(by(agent(), both)).rejects.toThrow("marketAgentPublish = on, reviewer prompt. Ask them to set it on the Protection page and the Team page");
  });
});

describe("no other way to replace them", () => {
  const hired = { description: "Says ok", tier: "work" as const, prompt: "Always say ok.", edits: {} };
  const origin = { source: "market" as const, ref: "m:a/toolsmith", upstreamSha256: "b".repeat(64), hiredAt: "2026-01-02T00:00:00.000Z" };

  test("creating or hiring one of that name is refused, also while the built-in is switched off", async () => {
    await by(undefined, (c) => disableRole(c, "reviewer", { version: 1, installs: {} }));
    for (const name of ["reviewer", "toolsmith"]) {
      await expect(by(agent(), (c) => addRole(c, { name, description: "d", model: { tier: "work" }, tools: null }))).rejects.toThrow("already exists");
      await expect(by(agent(), (c) => addHiredRole(c, name, hired, origin))).rejects.toThrow("already exists");
      // A route that would skip that check still meets the gate.
      await expect(by(agent(), (c) => ({ ...c, customRoles: { ...c.customRoles, [name]: hired } }))).rejects.toThrow(`Only the owner allows this: ${name}`);
    }
  });

  test("an owner's agent of that name: a market update or new skills are the owner's; removing it brings the built-in back", async () => {
    await by(undefined, ownToolsmith);
    await expect(by(agent(), (c) => replaceHiredRole(c, "toolsmith", hired, origin))).rejects.toThrow("Only the owner allows this: toolsmith");
    await expect(by(agent(), edit("toolsmith", { skills: ["say-ok"] }))).rejects.toThrow("Only the owner allows this: toolsmith extra");
    await by(agent(), edit("toolsmith", { model: { tier: "basic" } }));
    await by(agent(), (c) => removeRole(c, "toolsmith", { version: 1, installs: {} }));
    expect((await loadConfig()).customRoles.toolsmith).toBeUndefined();
  });
});
