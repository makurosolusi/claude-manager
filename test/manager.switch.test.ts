import { afterEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { CliError } from "../src/cli.error.ts";
import { runSwitch } from "../src/commands/switch.command.ts";
import { loadConfig, saveConfig, type Config } from "../src/config/config.store.ts";
import { restartHint } from "../src/divisions/divisions.terminal.ts";
import { HostCallError } from "../src/host/host.client.ts";
import { buildHandlers, Subscribers } from "../src/host/host.dispatch.ts";
import type { HostCall, HostResult, ManagerRecord } from "../src/host/host.types.ts";
import type { ManagerRegistry } from "../src/host/manager.registry.ts";
import { switchNote, switchTarget } from "../src/host/manager.switch.ts";
import { switchTool, TERMINAL_MANAGER_ID } from "../src/mcp/mcp.switch.ts";
import { MANAGER_PROMPT } from "../src/roles/prompts/manager.prompt.ts";
import { one, projectIn, regs, setup } from "./manager.registry.fixture.ts";
import { useTempHome } from "./test.home.ts";

afterEach(async () => {
  await Promise.all(regs.splice(0).map((r) => r.stopAll()));
});
const home = useTempHome();

const ROSTER = ["architect", "coder", "tester", "reviewer", "debugger"]; // test-only
const withBackend = async (): Promise<Config> => ({
  ...(await loadConfig()),
  divisions: { list: [{ id: "backend", name: "Backend", purpose: "", manager: "manager", roster: ROSTER }] },
});
const SID = "aaaaaaaa-0000-4000-8000-000000000001"; // test-only session id

describe("switchTarget", () => {
  test("id, agent name and display name all resolve; default and manager are the plain manager", async () => {
    const config = await withBackend();
    for (const typed of ["backend", "backend-manager", "Backend", " BACKEND "]) expect(switchTarget(config, typed).agent).toBe("backend-manager");
    for (const typed of ["default", "Default", "manager"]) expect(switchTarget(config, typed)).toMatchObject({ division: "default", agent: "manager", label: "Default" });
  });

  test("an unknown division is a 404 listing the known ids", async () => {
    const err = (() => {
      try {
        switchTarget({ ...({} as Config), divisions: { list: [{ id: "backend", name: "Backend", purpose: "", manager: "manager", roster: [] }] } }, "frontend");
      } catch (e) {
        return e as CliError;
      }
    })();
    expect(err).toBeInstanceOf(CliError);
    expect(err!.reason).toBe("not_found");
    expect(err!.message).toBe('unknown division "frontend". Divisions: default, backend');
  });

  test("the note names the division and its roster", async () => {
    expect(switchNote(switchTarget(await withBackend(), "backend"))).toBe("Switched to Backend (5 agents): architect, coder, tester, reviewer, debugger");
    expect(switchNote({ division: "x", agent: "x-manager", label: "X", roster: ["a", "b", "c", "d", "e", "f", "g"] })).toBe("Switched to X (7 agents): a, b, c, d, e, f, …");
  });
});

describe("ManagerRegistry.switchAgent", () => {
  test("waits for the turn to end, then resumes the same session as the new agent with a chat note", async () => {
    const s = setup({ fixture: "interrupt", find: () => join(home.home, "session.jsonl") });
    const m = await s.reg.start({ cwd: projectIn(home.home), prompt: "run sleep 60" });
    await s.until(() => s.evs().find((e) => e.type === "message" && e.toolUses.length > 0), "tool call");
    const res = await s.reg.switchAgent(m.id, "backend-manager", "Switched to Backend (5 agents)", "test");
    expect(res.outcome).toBe("scheduled");
    await Bun.sleep(50);
    expect(s.cmds).toHaveLength(1); // never mid-turn
    expect(one(s.reg, m.id).agent).toBe("manager");
    await s.reg.interrupt(m.id, { by: "owner" }); // ends the turn
    await s.until(() => (s.cmds.length === 2 ? true : undefined), "restart");
    const argv = s.cmds[1]!;
    expect(argv[argv.indexOf("--resume") + 1]).toBe(m.id);
    expect(argv[argv.indexOf("--agent") + 1]).toBe("backend-manager");
    expect(one(s.reg, m.id).agent).toBe("backend-manager");
    const note = s.evs().find((e) => e.type === "system" && e.kind === "switched" && e.text === "Switched to Backend (5 agents)");
    expect(note).toMatchObject({ at: expect.any(Number) });
    expect(s.reg.status(m.id).events).toContainEqual(note!); // the ring's copy carries the same stamp
    expect(s.events.some((e) => e.type === "status" && e.manager.agent === "backend-manager")).toBe(true);
  });

  test("a quiet manager switches at once; the same agent is a no-op; a bad agent name is a 400", async () => {
    const s = setup({ find: () => join(home.home, "session.jsonl") });
    const m = await s.reg.start({ cwd: projectIn(home.home), prompt: "hi" });
    await s.turnEnd();
    expect((await s.reg.switchAgent(m.id, "backend-manager", "n", "test")).outcome).toBe("switched");
    expect(s.cmds).toHaveLength(2);
    expect((await s.reg.switchAgent(m.id, "backend-manager", "n", "test")).outcome).toBe("unchanged");
    expect(s.cmds).toHaveLength(2);
    await expect(s.reg.switchAgent(m.id, "--evil", "n", "test")).rejects.toThrow("invalid agent");
  });
});

describe("switch verb", () => {
  const handlers = (reg: Partial<ManagerRegistry>, config: Config, paused = false) => buildHandlers({
    registry: reg as ManagerRegistry, approvals: {} as never, subscribers: new Subscribers(), restore: () => "noop", health: () => [], crashNote: () => null,
    agents: async () => null, loadConfig: () => config,
    budget: { gate: () => { if (paused) throw new CliError("budget paused for today", 1, "conflict"); }, handlers: () => ({}) } as never,
  });
  const ctx = {} as never;
  const rec = { id: SID, agent: "manager" } as ManagerRecord; // test-only partial record

  test("resolves the division and hands the agent and note to the registry", async () => {
    const calls: unknown[][] = [];
    const reg = { status: () => ({ manager: rec }) as never, switchAgent: async (...a: unknown[]) => (calls.push(a), { manager: rec, outcome: "scheduled" as const }) };
    const out = await handlers(reg, await withBackend()).switch!({ managerId: SID, division: "Backend", by: "manager" }, ctx);
    expect(calls).toEqual([[SID, "backend-manager", "Switched to Backend (5 agents): architect, coder, tester, reviewer, debugger", "manager"]]);
    expect(out).toMatchObject({ outcome: "scheduled", division: "backend", label: "Backend" });
  });

  test("unknown division and a paused budget refuse before the registry is touched", async () => {
    const reg = { status: () => ({ manager: rec }) as never, switchAgent: async () => { throw new Error("must not be called"); } };
    await expect(handlers(reg, await withBackend()).switch!({ managerId: SID, division: "ops" }, ctx)).rejects.toThrow("Divisions: default, backend");
    await expect(handlers(reg, await withBackend(), true).switch!({ managerId: SID, division: "backend" }, ctx)).rejects.toThrow("budget paused");
  });
});

describe("manager_switch_division tool", () => {
  const tool = (reply: () => unknown) => {
    const sent: HostCall[] = [];
    const t = switchTool({ managerId: SID, call: async (req) => (sent.push(req), reply()) });
    return { sent, t };
  };
  const ok = (outcome: HostResult<"switch">["outcome"]) => () => ({ manager: {}, outcome, division: "backend", label: "Backend", note: "Switched to Backend (5 agents)" });

  test("schedules the switch for this manager and says it happens after this reply", async () => {
    const { sent, t } = tool(ok("scheduled"));
    const res = await t.handler({ division: "backend" });
    expect(sent).toEqual([{ verb: "switch", args: { managerId: SID, division: "backend", by: "manager" } }]);
    expect(res).toMatchObject({ content: [{ type: "text", text: "Switching to Backend after this reply." }] });
    expect(res.isError).toBeFalsy();
  });

  test("a terminal session sets the project's division and returns the /restart line to relay, without calling the host", async () => {
    const sent: HostCall[] = [];
    const t = switchTool({ managerId: TERMINAL_MANAGER_ID, project: "/p", call: async (req) => (sent.push(req), {}), switchTerminal: async (div, project) => restartHint(`${div}@${project}`) });
    const res = await t.handler({ division: "backend" });
    expect(res.isError).toBeFalsy();
    expect(res).toMatchObject({ content: [{ type: "text", text: `Not switched yet: this session runs in the owner's terminal. Tell the owner word for word: ${restartHint("backend@/p")}` }] });
    expect(sent).toEqual([]);
    const refused = switchTool({ managerId: TERMINAL_MANAGER_ID, call: async () => ({}), switchTerminal: async () => { throw new Error("x already sets an agent"); } });
    const err = await refused.handler({ division: "backend" });
    expect(err.isError).toBe(true);
    expect(JSON.stringify(err.content)).toContain("Not switched: x already sets an agent");
  });

  test("a host refusal is a tool error with the host's message; a missing division never calls the host", async () => {
    const { t } = tool(() => { throw new HostCallError('unknown division "ops". Divisions: default, backend', 404); });
    const res = await t.handler({ division: "ops" });
    expect(res.isError).toBe(true);
    expect(JSON.stringify(res.content)).toContain("Divisions: default, backend");
    const empty = tool(ok("switched"));
    expect((await empty.t.handler({})).isError).toBe(true);
    expect(empty.sent).toEqual([]);
  });
});

describe("claude-manager switch", () => {
  const run = async (args: string[], o: { managers?: Partial<ManagerRecord>[]; env?: Record<string, string> }) => {
    const sent: HostCall[] = [];
    const out: string[] = [];
    const config = await withBackend();
    const call = async (req: HostCall) => {
      sent.push(req);
      if (req.verb === "list") return { managers: o.managers ?? [] };
      return { manager: {}, outcome: "scheduled", division: "backend", label: "Backend", note: "n" };
    };
    const code = await runSwitch(args, { call, loadConfig: () => config, env: o.env ?? {}, cwd: "/nowhere", out: (t) => void out.push(t) });
    return { code, sent, text: out.join("") };
  };

  test("a terminal session gets the project's agent setting and the /restart line", async () => {
    await saveConfig(await withBackend());
    const project = join(home.home, "proj");
    const r = await run(["backend"], { env: { CLAUDE_CODE_SESSION_ID: SID, CLAUDE_PROJECT_DIR: project } });
    expect(r.code).toBe(0);
    expect(r.text).toBe(`${restartHint("Backend")}\n`);
    expect(r.text).toContain("Type /restart in that session to continue this conversation as Backend's manager.");
    expect(r.text).toContain("type /exit, then run: claude --continue");
    expect(r.sent.map((c) => c.verb)).toEqual(["list"]);
    expect(await Bun.file(join(project, ".claude", "settings.local.json")).json()).toEqual({ agent: "backend-manager" });
    expect((await loadConfig()).divisions!.projectDefaults).toEqual({ [project]: "backend" });
  });

  test("a host manager is switched through the host", async () => {
    const r = await run(["Backend", "--manager", SID], { managers: [{ id: SID }] });
    expect(r.sent.at(-1)).toEqual({ verb: "switch", args: { managerId: SID, division: "Backend", by: "loopback" } });
    expect(r.text).toContain("to Backend after its current turn");
  });

  test("an unknown division lists the known ones", async () => {
    await expect(run(["ops"], { env: { CLAUDE_CODE_SESSION_ID: SID } })).rejects.toThrow("Divisions: default, backend");
  });
});

test("the manager prompt tells it to call the switch tool, relay its words and never pretend", () => {
  expect(MANAGER_PROMPT).toContain("call `manager_switch_division`");
  expect(MANAGER_PROMPT).toContain("relay its instruction to the owner word for word; never pretend you switched");
  expect(MANAGER_PROMPT).toContain('never say "from now on X goes to the <division> division" or imply this session switched');
  expect(MANAGER_PROMPT).toContain("Setting a project default (`divisions default`) is not a switch: say it applies only to sessions started later.");
});
