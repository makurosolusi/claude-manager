import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { CliError } from "../src/cli.error.ts";
import { MANAGERS_DEFAULTS } from "../src/config/config.managers.ts";
import { Approvals } from "../src/host/approvals.ts";
import { chatArgv } from "../src/host/chat.argv.ts";
import { ChatProcess } from "../src/host/chat.process.ts";
import { parseConfig } from "../src/config/config.store.ts";
import { modelHandlers, roleDefaultModel, type ModelRegistry } from "../src/host/host.model.verbs.ts";
import type { HostHandlers } from "../src/host/host.socket.ts";
import type { ManagerRecord } from "../src/host/host.types.ts";
import { ManagerRegistry } from "../src/host/manager.registry.ts";
import { childLaunch } from "../src/host/manager.spawn.ts";
import type { ModLaunch, RegistryDeps } from "../src/host/manager.types.ts";
import { PtyProcess } from "../src/host/pty.process.ts";
import { useTempHome } from "./test.home.ts";

const FAKE = join(import.meta.dir, "fixtures", "fake-claude.ts");
const FAKE_TUI = join(import.meta.dir, "fixtures", "fake-tui.ts");
const SID = "11111111-2222-4333-8444-555555555555"; // test-only
const MOD: ModLaunch = { pluginDir: "/mods/cm", env: { CM_MOD: "1" } }; // test-only
// test-only set_model ack deadlines: the deadline starts at setModel(), before the fresh fake child has even started (it
// prints nothing until it reads stdin, so there is no ready signal). A call expecting an ack gets a deadline far above
// bun's startup under load (it returns as soon as the ack lands); only a never-acking call uses the short one.
const ACK_EXPECTED_MS = 10_000, NO_ACK_MS = 300;

const launch = (extra: Partial<Parameters<typeof childLaunch>[0]> = {}) =>
  childLaunch({ claudeBin: ["claude"], id: SID, agent: "manager", mode: "new", mcpConfig: "/m.json", env: { A: "1" }, ...extra });
const after = (cmd: string[], flag: string) => cmd[cmd.indexOf(flag) + 1];

describe("childLaunch", () => {
  test("TaskCreate is switched on for a manager's child unless the owner set the variable himself", () => {
    expect(launch().env).toMatchObject({ A: "1", CLAUDE_CODE_ENABLE_TODO_TOOLS: "1" });
    expect(launch({ env: { CLAUDE_CODE_ENABLE_TODO_TOOLS: "0" } }).env.CLAUDE_CODE_ENABLE_TODO_TOOLS).toBe("0");
  });
  test("a preset's mode is passed as the flag; without one Claude Code decides", () => {
    expect(launch().cmd).not.toContain("--permission-mode");
    const { cmd } = launch({ permissionMode: "plan" });
    expect(cmd.slice(cmd.indexOf("--permission-mode")).slice(0, 2)).toEqual(["--permission-mode", "plan"]);
  });
  test("--model only when set, so the pick wins over the agent frontmatter", () => {
    expect(launch().cmd).not.toContain("--model");
    const { cmd } = launch({ model: "haiku" });
    expect(after(cmd, "--model")).toBe("haiku");
    expect(after(cmd, "--agent")).toBe("manager");
    expect(launch({ model: "haiku", mode: { fork: "x" } }).cmd).toContain("--model");
  });

  test("--plugin-dir and env ride along only when the mod is given", () => {
    expect(launch().cmd).not.toContain("--plugin-dir");
    const r = launch({ mod: MOD });
    expect(after(r.cmd, "--plugin-dir")).toBe("/mods/cm");
    expect(r.env).toMatchObject({ A: "1", CM_MOD: "1" });
    expect(launch({ mod: null }).cmd).not.toContain("--plugin-dir");
    // A mod that is off (older claude, failed verify) still brings its env but no plugin dir.
    const off = launch({ mod: { env: { CM_MOD: "1" } } });
    expect(off.cmd).not.toContain("--plugin-dir");
    expect(off.env.CM_MOD).toBe("1");
  });

  test("exactly one --plugin-dir, whatever the launch mode", () => {
    for (const mode of ["new", "resume", { fork: SID }] as const) {
      expect(launch({ mod: MOD, mode }).cmd.filter((a) => a === "--plugin-dir")).toHaveLength(1);
    }
  });

  test("--max-budget-usd from the remaining money; 0 or less is a 409", () => {
    expect(after(launch({ maxBudgetUsd: 1.5 }).cmd, "--max-budget-usd")).toBe("1.5000");
    expect(launch({ maxBudgetUsd: null }).cmd).not.toContain("--max-budget-usd");
    expect(() => launch({ maxBudgetUsd: 0 })).toThrow("no budget left");
    expect(() => launch({ maxBudgetUsd: 0 })).toThrow(CliError);
  });
});

describe("ChatProcess.setModel", () => {
  const run = (fixture: string, ms = ACK_EXPECTED_MS) =>
    ChatProcess.spawn(["bun", FAKE, ...chatArgv({ id: SID, mode: "new" })], {
      cwd: import.meta.dir, env: { PATH: process.env.PATH ?? "", FAKE_CLAUDE_FIXTURE: fixture }, timeouts: { setModelAckMs: ms },
    });

  test("sends set_model and returns the resolved id from the ack", async () => {
    const cp = run("set-model-ok");
    expect(await cp.setModel("haiku")).toBe("claude-haiku-5-5");
    expect(await cp.setModel("opus")).toBe("claude-opus-5-5");
    await cp.stop();
  });

  test("an error ack and a missing ack throw with the session, model and cause", async () => {
    const bad = run("set-model-error");
    await expect(bad.setModel("nope")).rejects.toThrow("set_model nope for session ? (pid " + bad.pid + ") failed: unknown model");
    await bad.stop();
    const quiet = run("set-model-silent", NO_ACK_MS);
    await expect(quiet.setModel("haiku")).rejects.toThrow(`no ack within ${NO_ACK_MS} ms`);
    await quiet.stop();
    await expect(quiet.setModel("haiku")).rejects.toThrow("the child exited");
  });
});

describe("model verb", () => {
  test("validates before touching anything and passes the role model for null", async () => {
    const calls: unknown[][] = [];
    const reg = {
      status: (id: string) => {
        if (id !== "m1") throw new CliError(`manager ${id} not found`, 1, "not_found");
        return { manager: { id, agent: "manager" } };
      },
      setModel: async (...a: unknown[]) => (calls.push(a), { id: "m1" }),
    } as unknown as ModelRegistry;
    const h = modelHandlers(reg, () => "opus") as Required<Pick<HostHandlers, "model">>;
    const ctx = {} as never;
    await expect(h.model({ managerId: "m1", model: "--evil", by: "d" }, ctx)).rejects.toThrow("invalid model");
    await expect(h.model({ managerId: "m1", model: "", by: "d" }, ctx)).rejects.toThrow("non-empty");
    await expect(h.model({ managerId: "m1", model: 5 as never, by: "d" }, ctx)).rejects.toThrow("string or null");
    await expect(h.model({ managerId: "zz", model: "haiku", by: "d" }, ctx)).rejects.toThrow("not found");
    await expect(h.model({ managerId: "m1", model: "haiku" } as never, ctx)).rejects.toThrow("by must");
    expect(calls).toHaveLength(0);
    await h.model({ managerId: "m1", model: "haiku", by: "d" }, ctx);
    await h.model({ managerId: "m1", model: null, by: "d" }, ctx);
    expect(calls).toEqual([["m1", "haiku", "opus", "d"], ["m1", null, "opus", "d"]]);
  });
});

describe("roleDefaultModel", () => {
  const config = (o: object = {}) => parseConfig(JSON.stringify({ tiers: { basic: "B", work: "W", think: "T" }, ...o }), "test"); // test-only
  const of = (agent: string, o?: object) => roleDefaultModel(config(o), { agent });

  test("the role's tier as a full id: a coder manager runs on work, the manager preset on think", () => {
    expect(of("coder")).toBe("W");
    expect(of("researcher")).toBe("B");
    expect(of("manager")).toBe("T");
  });

  test("roleModels win (tier or pinned id); a custom role uses its tier; no role falls back to the manager preset", () => {
    expect(of("coder", { roleModels: { coder: "think" } })).toBe("T");
    expect(of("coder", { roleModels: { coder: "claude-x-1" } })).toBe("claude-x-1");
    expect(of("helper", { customRoles: { helper: { tier: "basic", description: "d" } } })).toBe("B");
    expect(of("my-agent-file")).toBe("T");
    expect(of("my-agent-file", { roleModels: { "my-agent-file": "work" } })).toBe("W");
    expect(of("my-agent-file", { roleModels: { manager: "basic" } })).toBe("B");
  });
});

describe("model verb on the real registry", () => {
  const home = useTempHome();
  const regs: ManagerRegistry[] = [];
  afterEach(async () => void (await Promise.all(regs.splice(0).map((r) => r.stopAll()))));

  /** `ackMs`: the set_model ack deadline (test-only); long by default, since a fresh child must start first. */
  function setup(mode: "chat" | "terminal", o: { fixture?: string; model?: string; deps?: Partial<RegistryDeps>; ackMs?: number } = {}) {
    const cwd = join(home.home, "proj");
    mkdirSync(cwd, { recursive: true });
    const rec: ManagerRecord = {
      id: crypto.randomUUID(), cwd, projectKey: cwd, brainKey: cwd, agent: "manager", mode, pinned: false, status: "suspended",
      transcriptPath: null, createdAt: new Date().toISOString(), lastEventAt: null, pid: null, exit: null, restarts: [],
      ...(o.model ? { model: o.model } : {}),
    };
    const cmds: string[][] = [];
    const saved: string[] = [];
    const reg = new ManagerRegistry({
      claudeBin: ["bun", FAKE], approvals: new Approvals({ timeoutMin: 0, audit: () => null }),
      env: { PATH: process.env.PATH ?? "", FAKE_CLAUDE_FIXTURE: o.fixture ?? "set-model-ok" }, onEvent: () => {}, settings: { ...MANAGERS_DEFAULTS },
      loadSnapshot: () => null, save: (s) => void saved.push(JSON.stringify(s.managers[0]?.model ?? null)), state: { version: 1, managers: [rec], pins: {} },
      log: () => undefined, findTranscript: () => null, restore: async () => {},
      timeouts: { sigintAfterMs: 2000, sigtermAfterMs: 1000, sigkillAfterMs: 1000, setModelAckMs: o.ackMs ?? ACK_EXPECTED_MS },
      spawn: (cmd, opts) => (cmds.push(cmd), ChatProcess.spawn(cmd, opts)),
      ptySpawn: (cmd, opts) => (cmds.push(cmd), PtyProcess.spawn(["bun", FAKE_TUI], opts)), // test-only: the fake TUI ignores claude's argv
      ...o.deps,
    });
    regs.push(reg);
    const h = modelHandlers(reg) as Required<Pick<HostHandlers, "model">>;
    const call = (model: string | null) => h.model({ managerId: rec.id, model, by: "d1" }, {} as never) as Promise<ManagerRecord>;
    return { reg, rec, call, cmds, saved };
  }

  test("a suspended manager only persists; the next spawn passes --model, null clears it", async () => {
    const s = setup("chat");
    const r = await s.call("sonnet");
    expect(r.model).toBe("sonnet");
    expect(s.cmds).toHaveLength(0);
    expect(s.saved.at(-1)).toBe('"sonnet"');
    await s.reg.resume(s.rec.id);
    expect(after(s.cmds[0]!, "--model")).toBe("sonnet");
    expect((await s.call(null)).model).toBeUndefined();
    expect(s.reg.list()[0]!.model).toBeUndefined();
  });

  test("a live chat child switches through set_model and the record follows the ack", async () => {
    const s = setup("chat", { model: "opus" });
    await s.reg.resume(s.rec.id);
    expect((await s.call("haiku")).model).toBe("haiku");
    expect(s.reg.list()[0]!.model).toBe("haiku");
    expect((await s.call(null)).model).toBeUndefined(); // second ack of the fixture: sent the role model
  });

  test("a cleared pick sends the role default: a coder manager goes back to the work tier", async () => {
    const sent: string[] = [];
    const s = setup("chat", { model: "opus" });
    s.rec.agent = "coder";
    await s.reg.resume(s.rec.id);
    const reg = { status: (id: string) => s.reg.status(id), setEffort: s.reg.setEffort.bind(s.reg), setModel: (...a: Parameters<ManagerRegistry["setModel"]>) => (sent.push(a[2]), s.reg.setModel(...a)) };
    const h = modelHandlers(reg) as Required<Pick<HostHandlers, "model">>; // the default resolver reads the (temp home) config
    expect(await h.model({ managerId: s.rec.id, model: null, by: "d1" }, {} as never)).toMatchObject({ id: s.rec.id });
    expect(sent).toEqual([roleDefaultModel(parseConfig("{}", "test"), { agent: "coder" })]);
    expect(sent[0]).toBe(parseConfig("{}", "test").tiers.work);
  });

  test("a failed switch is a 409 naming the manager and leaves the record unchanged", async () => {
    // The fixture acks once: the second switch must time out, so its deadline stays well under the test's 5 s.
    const s = setup("chat", { fixture: "set-model-error", model: "opus", ackMs: 2000 });
    await s.reg.resume(s.rec.id);
    await expect(s.call("nope")).rejects.toThrow(`switching manager ${s.rec.id} to nope failed: chat: set_model nope`);
    await expect(s.call("nope2")).rejects.toMatchObject({ reason: "conflict" });
    expect(s.reg.list()[0]!.model).toBe("opus");
  });

  test("a live terminal child persists only (no restart); its argv has the model, mod and no budget", async () => {
    const mod = async () => MOD;
    const s = setup("terminal", { model: "opus", deps: { mod, budget: { remainingUsd: () => 2 } } });
    await s.reg.resume(s.rec.id);
    expect(after(s.cmds[0]!, "--model")).toBe("opus");
    expect(after(s.cmds[0]!, "--plugin-dir")).toBe("/mods/cm");
    expect(s.cmds[0]!.filter((a) => a === "--plugin-dir")).toHaveLength(1);
    expect(s.cmds[0]).not.toContain("--max-budget-usd");
    const r = await s.call("haiku");
    expect(r.model).toBe("haiku");
    expect(s.cmds).toHaveLength(1);
  });

  test("a chat child gets --max-budget-usd and the mod; no remaining budget is a 409 and no child", async () => {
    const s = setup("chat", { deps: { mod: async () => MOD, budget: { remainingUsd: () => 2.25 } } });
    await s.reg.resume(s.rec.id);
    expect(after(s.cmds[0]!, "--max-budget-usd")).toBe("2.2500");
    expect(s.cmds[0]!.filter((a) => a === "--plugin-dir")).toHaveLength(1);
    const broken = setup("chat", { deps: { mod: async () => Promise.reject(new Error("verify blew up")) } });
    await broken.reg.resume(broken.rec.id); // a failing mod never stops the start
    expect(broken.cmds[0]).not.toContain("--plugin-dir");
    const none = setup("chat", { deps: { budget: { remainingUsd: () => 0 } } });
    await expect(none.reg.resume(none.rec.id)).rejects.toThrow("no budget left");
    expect(none.cmds).toHaveLength(0);
  });

  test("start { model } persists it on the new record and passes --model; a bad model is a 400", async () => {
    const s = setup("chat");
    const cwd = join(home.home, "other");
    mkdirSync(cwd, { recursive: true });
    const m = await s.reg.start({ cwd, model: "haiku", separate: true });
    expect(m.model).toBe("haiku");
    expect(after(s.cmds[0]!, "--model")).toBe("haiku");
    await expect(s.reg.start({ cwd, model: "--x", separate: true })).rejects.toThrow("invalid model");
  });
});
