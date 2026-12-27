import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { CliError } from "../src/cli.error.ts";
import { chatArgv } from "../src/host/chat.argv.ts";
import { modelHandlers, type ModelRegistry } from "../src/host/host.model.verbs.ts";
import type { HostHandlers } from "../src/host/host.socket.ts";
import { loadBootState, saveState } from "../src/host/host.state.ts";
import type { HostState } from "../src/host/host.types.ts";
import { goOnInNew } from "../src/host/chat.next.ts";
import { openTasksDb } from "../src/tasks/tasks.db.ts";
import { typedEffort } from "../src/host/manager.effort.ts";
import { ptyArgv } from "../src/host/pty.argv.ts";
import { one, projectIn, regs, setup, type Opts } from "./manager.registry.fixture.ts";
import { useTempHome } from "./test.home.ts";

const home = useTempHome();
afterEach(async () => {
  for (const reg of regs.splice(0)) await reg.stopAll();
});

const TURNS = join(import.meta.dir, "fixtures", "fake-claude-turns.ts");
const SID = "11111111-2222-4333-8444-555555555555"; // test-only
let logs = 0;

/** A registry on the turns stand-in; `said()` is what the child read, `after` the value of a flag in one start. */
function scene(env: Record<string, string> = {}, o: Opts = {}) {
  const s = setup({ bin: TURNS, timeouts: { settingsAckMs: 4000 }, ...o });
  const log = join(home.home, `effort-${logs++}.log`);
  Object.assign(s.env, { FAKE_LOG: log, ...env });
  const said = () => readFileSync(log, "utf8").trim().split("\n");
  const flag = (cmd: string[]) => (cmd.includes("--effort") ? cmd[cmd.indexOf("--effort") + 1] : null);
  const start = (prompt = "hello") => s.reg.start({ cwd: projectIn(home.home), prompt });
  const now = (id: string) => one(s.reg, id).effortNow;
  const say = async (id: string, text: string) => {
    const uuid = crypto.randomUUID();
    await s.reg.send(id, text, uuid, "owner");
    await s.turnEnd(uuid);
  };
  return { ...s, said, flag, start, now, say };
}

describe("setEffort", () => {
  test("a live chat takes it at once, and effortNow is what Claude Code says", async () => {
    const s = scene();
    const m = await s.start();
    await s.until(() => s.now(m.id) === "medium" || undefined, "effortNow after init");
    const out = await s.reg.setEffort(m.id, "high", "d");
    expect(out.applied).toBe("live");
    expect(out.manager.effort).toBe("high");
    await s.until(() => s.now(m.id) === "high" || undefined, "effortNow high");
    expect(s.said().filter((l) => l.startsWith("flags "))).toEqual(['flags {"effortLevel":"high"}']);
    expect((await s.reg.setEffort(m.id, "high", "d")).manager.effort).toBe("high");
  });

  test("a paused chat keeps it, and its next start has --effort; null takes both away", async () => {
    const s = scene();
    const m = await s.start();
    await s.turnEnd();
    expect(s.flag(s.cmds[0]!)).toBeNull();
    await s.reg.stop(m.id);
    const kept = await s.reg.setEffort(m.id, "high", "d");
    expect(kept.applied).toBe("next-start");
    expect(kept.manager.effortNow).toBeUndefined();
    await s.reg.resume(m.id);
    expect(s.flag(s.cmds[1]!)).toBe("high");
    await s.say(m.id, "again");
    await s.until(() => s.now(m.id) === "high" || undefined, "effortNow high");

    const cleared = await s.reg.setEffort(m.id, null, "d");
    expect(cleared.applied).toBe("live");
    expect("effort" in cleared.manager).toBe(false);
    expect(s.said()).toContain('flags {"effortLevel":null}');
    await s.reg.stop(m.id);
    await s.reg.resume(m.id);
    expect(s.flag(s.cmds[2]!)).toBeNull();
  });

  test("a Claude Code without these requests keeps the pick and the chat goes on", async () => {
    const s = scene({ FAKE_NO_FLAGS: "1", FAKE_NO_SETTINGS: "1" });
    const m = await s.start();
    await s.turnEnd();
    const out = await s.reg.setEffort(m.id, "low", "d");
    expect(out.applied).toBe("next-start");
    expect(out.manager.effort).toBe("low");
    await s.say(m.id, "still there");
    expect(s.now(m.id)).toBeUndefined();
    expect(one(s.reg, m.id).effort).toBe("low");
  });

  test("/effort and auto typed by him become the pick once the turn ended; anything else leaves it", async () => {
    const s = scene();
    const m = await s.start();
    await s.turnEnd();
    await s.say(m.id, "/effort max");
    expect(one(s.reg, m.id).effort).toBe("max");
    await s.until(() => s.now(m.id) === "max" || undefined, "effortNow max");
    for (const text of ["/effort", "/effort turbo", "please /effort low"]) await s.say(m.id, text);
    expect(one(s.reg, m.id).effort).toBe("max");
    await s.say(m.id, "/effort auto");
    expect("effort" in one(s.reg, m.id)).toBe(false);
  });

  test("the app's own turn never changes the pick", async () => {
    const s = scene();
    const m = await s.start();
    await s.turnEnd();
    const uuid = crypto.randomUUID();
    await s.reg.send(m.id, "/effort max", uuid);
    await s.turnEnd(uuid);
    expect(one(s.reg, m.id).effort).toBeUndefined();
  });

  test("the pick survives a host restart and goes on into a new chat", async () => {
    let saved: HostState | undefined;
    const s = scene({}, { save: (state) => void (saved = structuredClone(state)) });
    const m = await s.start();
    await s.turnEnd();
    await s.reg.setEffort(m.id, "xhigh", "d");
    saveState(saved!);
    expect(loadBootState().managers.find((r) => r.id === m.id)?.effort).toBe("xhigh");
    const db = openTasksDb(join(home.home, "tasks.db"));
    const next = await goOnInNew({ reg: s.reg, db, takeover: () => "takeover", changed: () => undefined, log: () => undefined }, m.id);
    db.close();
    expect(one(s.reg, next.id).effort).toBe("xhigh");
    expect(s.flag(s.cmds.at(-1)!)).toBe("xhigh");
  });

  test("an unknown manager is a 404", async () => {
    await expect(scene().reg.setEffort("nope", "high", "d")).rejects.toMatchObject({ reason: "not_found" });
  });
});

describe("effort verb", () => {
  test("refuses anything but a level or null, changing nothing", async () => {
    const calls: unknown[][] = [];
    const reg = {
      setEffort: async (...a: unknown[]) => {
        if (a[0] !== "m1") throw new CliError(`manager ${a[0]} not found`, 1, "not_found");
        calls.push(a);
        return {};
      },
    } as unknown as ModelRegistry;
    const h = modelHandlers(reg, () => "opus") as Required<Pick<HostHandlers, "effort">>;
    const ctx = {} as never;
    for (const effort of ["turbo", "", 5, undefined, "ultracode"]) await expect(h.effort({ managerId: "m1", effort, by: "d" } as never, ctx)).rejects.toThrow("effort must be one of");
    await expect(h.effort({ managerId: "m1", effort: "low" } as never, ctx)).rejects.toThrow("by must");
    await expect(h.effort({ managerId: "zz", effort: "low", by: "d" }, ctx)).rejects.toThrow("not found");
    expect(calls).toHaveLength(0);
    await h.effort({ managerId: "m1", effort: "low", by: "d" }, ctx);
    await h.effort({ managerId: "m1", effort: null, by: "d" }, ctx);
    expect(calls).toEqual([["m1", "low", "d"], ["m1", null, "d"]]);
  });
});

describe("effort argv", () => {
  test("--effort only for a pick from the list, in a chat and in a terminal", () => {
    expect(chatArgv({ id: SID, mode: "resume" })).not.toContain("--effort");
    for (const argv of [chatArgv({ id: SID, mode: "resume", effort: "max" }), ptyArgv({ id: SID, mode: "resume", agent: "manager", effort: "max" })]) {
      expect(argv[argv.indexOf("--effort") + 1]).toBe("max");
    }
    expect(() => chatArgv({ id: SID, mode: "new", effort: "--evil" })).toThrow("invalid effort");
  });

  test("what he typed", () => {
    expect(typedEffort("/effort high")).toBe("high");
    expect(typedEffort("/effort auto")).toBeNull();
    for (const t of ["/effort", "/effort ultracode on", "/model opus"]) expect(typedEffort(t)).toBeUndefined();
  });
});
