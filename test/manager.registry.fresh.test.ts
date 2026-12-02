import { afterEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import type { ManagerRecord } from "../src/host/host.types.ts";
import type { ExitInfo } from "../src/host/manager.registry.ts";
import { one, projectIn, regs, setup, T0 } from "./manager.registry.fixture.ts";
import { useTempHome } from "./test.home.ts";

// A manager whose session Claude Code never wrote, or no longer has: the owner's "No conversation found" crash (host 3.2.0).

afterEach(async () => {
  await Promise.all(regs.splice(0).map((r) => r.stopAll()));
});
const home = useTempHome();

/** A suspended chat manager from an earlier host run; `transcriptPath` is where the host last saw the session. */
const saved = (cwd: string, transcriptPath: string | null): ManagerRecord => ({
  id: "6d0c2f0e-0000-4000-8000-000000000001", cwd, projectKey: "-proj", brainKey: "-proj", agent: "manager", mode: "chat", pinned: true,
  status: "suspended", transcriptPath, createdAt: new Date(T0).toISOString(), lastEventAt: null, pid: null, exit: null, restarts: [],
});
const stateOf = (rec: ManagerRecord) => ({ version: 1 as const, managers: [rec], pins: { [rec.projectKey]: rec.id } });

describe("a session Claude Code never wrote", () => {
  test("a manager started without a turn and stopped is started again with --session-id, not --resume", async () => {
    const s = setup();
    const m = await s.reg.start({ cwd: projectIn(home.home) }); // no prompt: Claude Code writes nothing yet
    await s.reg.stop(m.id);
    await s.reg.send(m.id, "hello again", "u-1", "owner");
    await s.turnEnd("u-1");
    expect(s.cmds[1]).toContain("--session-id");
    expect(s.cmds[1]).not.toContain("--resume");
    expect(s.cmds[1]).toContain(m.id);
    expect(one(s.reg, m.id).exit).toBeNull();
    expect(one(s.reg, m.id).status).toBe("waiting");
  });

  test("the same manager with a transcript on disk is still resumed", async () => {
    const s = setup({ find: () => join(home.home, "session.jsonl") }); // test-only
    const m = await s.reg.start({ cwd: projectIn(home.home), prompt: "hi" });
    await s.turnEnd();
    await s.reg.stop(m.id);
    await s.reg.send(m.id, "back", "u-2");
    await s.turnEnd("u-2");
    expect(s.cmds[1]).toContain("--resume");
  });

  test("a saved record without a transcript path (the owner's case) sends the turn to a new session", async () => {
    const cwd = projectIn(home.home);
    const s = setup({ state: stateOf(saved(cwd, null)) });
    await s.reg.send(saved(cwd, null).id, "are you there?", "u-3", "owner");
    await s.turnEnd("u-3");
    expect(s.cmds[0]).toContain("--session-id");
    expect(s.cmds[0]).not.toContain("--resume");
  });
});

describe("startFresh after a resume found no conversation", () => {
  test("the dead child's first turn is handed to a new session under the same id", async () => {
    const cwd = projectIn(home.home);
    const rec = saved(cwd, join(home.home, "gone.jsonl")); // test-only: a path Claude Code no longer has
    const s = setup({ state: stateOf(rec), fixture: "resume-missing" });
    const infos: ExitInfo[] = [];
    s.reg.onChildExit((_m, _e, info) => void infos.push(info));
    await s.reg.send(rec.id, "owner words", "u-4", "owner");
    await s.until(() => (one(s.reg, rec.id).exit?.reason === "missing-transcript" ? true : undefined), "missing-transcript exit");
    expect(s.cmds[0]).toContain("--resume");
    expect(infos[0]?.first).toEqual({ text: "owner words", app: false });

    s.env.FAKE_CLAUDE_FIXTURE = "multi-turn";
    expect(await s.reg.startFresh(rec.id, infos[0]!.first)).toBe(true);
    await s.turnEnd();
    expect(s.cmds[1]).toContain("--session-id");
    expect(s.cmds[1]).not.toContain("--resume");
    const now = one(s.reg, rec.id);
    expect(now).toMatchObject({ exit: null, transcriptPath: null, pinned: true, id: rec.id });
    expect(s.evs().some((e) => e.type === "system" && e.text.includes("restarted it with the project brain"))).toBe(true);
  });

  test("a failing transcript lookup leaves the saved path as it was", async () => {
    const cwd = projectIn(home.home);
    const rec = saved(cwd, join(home.home, "gone.jsonl")); // test-only
    const s = setup({ state: stateOf(rec), find: () => { throw new Error("list projects: EACCES"); } });
    await expect(s.reg.startFresh(rec.id)).rejects.toThrow("EACCES");
    expect(one(s.reg, rec.id).transcriptPath).toBe(rec.transcriptPath);
  });

  test("nothing changes while Claude Code does have a transcript for the id, or a child runs", async () => {
    const cwd = projectIn(home.home);
    const rec = saved(cwd, join(home.home, "elsewhere.jsonl")); // test-only
    const s = setup({ state: stateOf(rec), find: () => join(home.home, "other-project", "x.jsonl") });
    expect(await s.reg.startFresh(rec.id)).toBe(false);
    expect(one(s.reg, rec.id).transcriptPath).toBe(rec.transcriptPath);
    expect(s.cmds).toHaveLength(0);
  });
});
