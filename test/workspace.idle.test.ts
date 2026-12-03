import { afterEach, describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { MIN, one, projectIn, regs, setup } from "./manager.registry.fixture.ts";
import { useTempHome } from "./test.home.ts";

// Phase 3 track D: a Workspace chat pauses after workspaceIdleStopMin; every other manager keeps hostIdleSuspendMin.

afterEach(async () => {
  await Promise.all(regs.splice(0).map((r) => r.stopAll()));
});
const home = useTempHome();
const project = (name = "proj") => projectIn(home.home, name);
const SETTINGS = { hostIdleSuspendMin: 30, workspaceIdleStopMin: 2 };

describe("workspace idle pause", () => {
  test("only the flagged record pauses after the short window; the flag persists", async () => {
    const s = setup({ settings: SETTINGS });
    const ws = await s.reg.start({ cwd: project("a"), prompt: "hi", separate: true, workspace: true });
    const plain = await s.reg.start({ cwd: project("b"), prompt: "hi", separate: true });
    await s.until(() => (s.evs().filter((e) => e.type === "turn_end").length >= 2 ? true : undefined), "two turn_end");
    expect(one(s.reg, ws.id).workspace).toBe(true);
    expect(one(s.reg, plain.id).workspace).toBeUndefined();
    expect(await s.reg.reapTick(new Date(s.clock.t + 1 * MIN))).toEqual([]);
    expect(await s.reg.reapTick(new Date(s.clock.t + 3 * MIN))).toEqual([ws.id]);
    expect(one(s.reg, ws.id)).toMatchObject({ status: "suspended", exit: { reason: "reaped" }, workspace: true });
    expect(one(s.reg, plain.id).status).not.toBe("suspended");
    expect(await s.reg.reapTick(new Date(s.clock.t + 31 * MIN))).toEqual([plain.id]);
  });

  test("an open Agent call keeps a workspace chat running", async () => {
    const fixture = join(home.home, "agent.jsonl");
    writeFileSync(fixture, [
      { __cue: "wait_user" },
      { type: "command_lifecycle", command_uuid: "{{USER_UUID}}", state: "started" },
      { type: "assistant", parent_tool_use_id: null, message: { id: "msg_a", content: [{ type: "tool_use", id: "toolu_a", name: "Agent", input: {} }] } },
      { type: "result", subtype: "success", is_error: false, user_message_uuid: "{{USER_UUID}}" },
    ].map((l) => JSON.stringify(l)).join("\n"));
    const s = setup({ fixture, settings: SETTINGS });
    await s.reg.start({ cwd: project(), prompt: "delegate", workspace: true });
    await s.turnEnd();
    expect(await s.reg.reapTick(new Date(s.clock.t + 120 * MIN))).toEqual([]);
  });

  test("a pending approval keeps a workspace chat running", async () => {
    const s = setup({ fixture: "permission-allow", settings: SETTINGS });
    const m = await s.reg.start({ cwd: project(), prompt: "run git status", workspace: true });
    await s.approval();
    expect(await s.reg.reapTick(new Date(s.clock.t + 120 * MIN))).toEqual([]);
    expect(one(s.reg, m.id).status).toBe("needs_you");
  });

  test("a send after the pause resumes the same session and delivers the turn", async () => {
    const s = setup({ settings: SETTINGS });
    const m = await s.reg.start({ cwd: project(), prompt: "the codeword is PELICAN", workspace: true });
    await s.turnEnd();
    expect(await s.reg.reapTick(new Date(s.clock.t + 3 * MIN))).toEqual([m.id]);
    await s.reg.send(m.id, "what is the codeword?", "u-2");
    await s.turnEnd("u-2");
    expect(one(s.reg, m.id)).toMatchObject({ id: m.id, workspace: true });
    expect(one(s.reg, m.id).pid).toBeNumber();
  });

  test("adopt with workspace flags the new record", async () => {
    const s = setup({ settings: SETTINGS });
    const rec = await s.reg.adopt({ sessionId: crypto.randomUUID(), cwd: project(), mode: "fork", workspace: true });
    expect(one(s.reg, rec.id).workspace).toBe(true);
  });
});
