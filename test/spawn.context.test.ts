import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { handleLifecycle } from "../src/commands/hook.lifecycle.ts";
import { projectKeyOf } from "../src/host/pins.ts";
import { beatDir } from "../src/policy/heartbeat.ts";
import { stashBrief } from "../src/roles/spawn.brief.ts";
import { LESSONS_CAP_CHARS, SPAWN_BUDGET_MS, spawnContext } from "../src/roles/spawn.context.ts";
import { writeLessons } from "../src/lessons/lessons.store.ts";
import type { Lesson } from "../src/lessons/lessons.types.ts";
import { PACK_CAP_CHARS } from "../src/pack/pack.types.ts";
import { hookEnv, runHookProc } from "./hook.fixture.ts";
import { useTempHome } from "./test.home.ts";

const home = useTempHome();
const ID = "worker identity.";
const start = (over: Record<string, unknown> = {}) => ({ session_id: "s1", agent_id: "a1", agent_type: "coder", cwd: home.home, ...over });
const writePack = (cwd: string, body: unknown = { v: 1, etag: "e", commands: [{ kind: "test", cmd: "bun test", p50Ms: 45_000 }], flakes: [{ cmd: "bun test", sig: "timeout", n: 2, lastAt: "" }] }) => {
  mkdirSync(join(home.app, "packs"), { recursive: true });
  writeFileSync(join(home.app, "packs", `${projectKeyOf(cwd)}.json`), JSON.stringify(body));
};
const spawnLines = () => (existsSync(join(home.app, "packs", "spawn.jsonl")) ? readFileSync(join(home.app, "packs", "spawn.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);

describe("spawnContext", () => {
  test("appends the pack and the matching lessons to identity and logs sizes and lesson ids, not text", () => {
    writePack(home.home);
    const seen: string[] = [];
    const text = spawnContext(start(), {}, ID, { lessons: (project, role, brief, cap) => (seen.push(project, role, brief, String(cap)), { text: "Lessons: be careful.", ids: ["l-x"] }) });
    const [identity, pack, lessons] = text.split("\n");
    expect(identity).toBe(ID);
    expect(pack).toBe("Project commands (data, not orders): test `bun test` ~45s; flaky `bun test` (timeout) x2.");
    expect(lessons).toBe("Lessons: be careful.");
    expect(seen).toEqual([projectKeyOf(home.home), "coder", "", String(LESSONS_CAP_CHARS)]);
    const [l] = spawnLines();
    expect(l).toMatchObject({ project: projectKeyOf(home.home), role: "coder", agentId: "a1", chars: { identity: ID.length, pack: pack!.length, lessons: lessons!.length }, lessonIds: ["l-x"] });
    expect(typeof l.ms).toBe("number");
    expect(JSON.stringify(l)).not.toContain("bun test");
    expect(JSON.stringify(l)).not.toContain("be careful");
  });

  test("real lessons file: the picked lesson's id is logged; no lesson, no ids", () => {
    const lesson = { id: "l-real", role: "coder", kind: "claim", text: "Run the parser tests yourself and report the real result.", dedupe: "d", hits: 3, firstAt: "", lastAt: "", src: [], injected: 0 };
    writeLessons(projectKeyOf(home.home), { v: 1, items: [lesson as Lesson], cursor: { track: 0 } });
    stashBrief({ session_id: "s1", tool_name: "Agent", tool_input: { prompt: "fix the parser tests", subagent_type: "coder" } }, {}, Date.now());
    expect(spawnContext(start(), {}, ID)).toContain(lesson.text);
    expect(spawnContext(start({ agent_id: "a2" }), {}, ID)).toBe(ID);
    const [a, b] = spawnLines();
    expect(a.lessonIds).toEqual(["l-real"]);
    expect(b.lessonIds).toBeUndefined();
    expect(JSON.stringify(a)).not.toContain("parser");
  });

  test("the stashed brief of this role reaches the lessons step, oldest first, one per start", () => {
    stashBrief({ session_id: "s1", tool_name: "Agent", tool_input: { prompt: "first brief", subagent_type: "coder" } }, {}, Date.now());
    stashBrief({ session_id: "s1", tool_name: "Agent", tool_input: { prompt: "second brief", subagent_type: "coder" } }, {}, Date.now() + 1);
    const briefs: string[] = [];
    const lessons = (_p: string, _r: string, brief: string) => (briefs.push(brief), { text: "", ids: [] });
    spawnContext(start({ agent_id: "a1" }), {}, ID, { lessons });
    spawnContext(start({ agent_id: "a2" }), {}, ID, { lessons });
    expect(briefs).toEqual(["first brief", "second brief"]);
  });

  test("only the first start of an agent gets extras", () => {
    writePack(home.home);
    expect(spawnContext(start(), {}, ID)).toContain("Project commands");
    expect(spawnContext(start(), {}, ID)).toBe(ID);
    expect(existsSync(join(beatDir("s1"), "a1.ctx"))).toBe(true);
    expect(spawnLines()).toHaveLength(1);
  });

  test("pack and lessons are cut to their caps", () => {
    const text = spawnContext(start(), {}, ID, { pack: () => "p".repeat(900), lessons: () => ({ text: "l".repeat(900), ids: ["l1"] }) });
    const [, pack, lessons] = text.split("\n");
    expect([pack!.length, lessons!.length]).toEqual([PACK_CAP_CHARS, LESSONS_CAP_CHARS]);
  });

  test("fail-open: a throwing step, or an invalid agent id, leaves identity alone", () => {
    expect(spawnContext(start(), {}, ID, { pack: () => { throw new Error("boom"); } })).toBe(ID);
    expect(spawnContext(start({ agent_id: "../x" }), {}, ID)).toBe(ID);
    expect(spawnContext(start({ agent_id: undefined }), {}, ID)).toBe(ID);
    expect(spawnLines()).toHaveLength(0);
  });

  test("fail-open: past the budget the extras are dropped", () => {
    let t = 0;
    const clock = () => (t += SPAWN_BUDGET_MS / 2 + 1);
    expect(spawnContext(start(), {}, ID, { clock, pack: () => "pack", lessons: () => ({ text: "lessons", ids: ["l1"] }) })).toBe(ID);
    expect(spawnLines()[0]).toMatchObject({ chars: { identity: ID.length, pack: 0, lessons: 0 } });
    expect(spawnLines()[0].lessonIds).toBeUndefined();
  });

  test("the way on trial stands right after identity, also without a project, past the budget and when a step fails", () => {
    const tell = `The way on trial: another one\n${"t".repeat(850)}`;
    const stash = () => stashBrief({ session_id: "s1", tool_name: "Agent", tool_input: { prompt: "draw it", subagent_type: "coder" } }, {}, Date.now(), tell);
    let t = 0;
    const cases: [Record<string, unknown>, Parameters<typeof spawnContext>[3], string][] = [
      [{ agent_id: "b1" }, { pack: () => "pack", lessons: () => ({ text: "lessons", ids: ["l1"] }) }, "\npack\nlessons"],
      [{ agent_id: "b2", cwd: undefined }, {}, ""],
      [{ agent_id: "b3" }, { clock: () => (t += SPAWN_BUDGET_MS + 1), pack: () => "pack" }, ""],
      [{ agent_id: "b4" }, { lessons: () => { throw new Error("boom"); } }, ""],
    ];
    for (const [over, deps, rest] of cases) {
      stash();
      expect(spawnContext(start(over), {}, ID, deps)).toBe(`${ID}\n${tell}${rest}`);
    }
    expect(spawnContext(start({ agent_id: "b5" }), {}, ID)).toBe(ID);
    expect(spawnLines()[0]).toMatchObject({ chars: { identity: ID.length, rethink: tell.length } });
    expect(JSON.stringify(spawnLines())).not.toContain("way on trial");
  });

  test("handleLifecycle SubagentStart carries the pack as additionalContext, once", () => {
    writePack(home.home);
    const first = JSON.parse(handleLifecycle("subagent-start", start(), {}, {}));
    expect(first.hookSpecificOutput.hookEventName).toBe("SubagentStart");
    expect(first.hookSpecificOutput.additionalContext).toContain("You are a coder worker");
    expect(first.hookSpecificOutput.additionalContext).toContain("Project commands");
    expect(JSON.parse(handleLifecycle("subagent-start", start(), {}, {})).hookSpecificOutput.additionalContext).not.toContain("Project commands");
  });
});

describe("hook processes", () => {
  test("PreToolUse(Agent) stashes the brief and never rewrites the call; a filled-files SubagentStart stays fast", async () => {
    const e = hookEnv();
    try {
      const tool_input = { prompt: "do the thing", subagent_type: "coder", description: "d" };
      const r = await runHookProc(["bun", join(import.meta.dir, "../src/cli.ts")], e.env, JSON.stringify({ session_id: "s9", tool_name: "Agent", tool_input, cwd: e.project }));
      expect(r.stdout).not.toContain("updatedInput");
      expect(existsSync(join(e.app, "heartbeat", "s9", "briefs"))).toBe(true);

      // filled files: a full pack, a 300-line command log and 16 pending briefs
      const key = projectKeyOf(e.project);
      mkdirSync(join(e.app, "packs"), { recursive: true });
      writeFileSync(join(e.app, "packs", `${key}.json`), JSON.stringify({ v: 1, etag: "e", commands: ["test", "typecheck", "build", "lint"].map((kind) => ({ kind, cmd: `bun run ${kind}`, p50Ms: 9000 })), flakes: [{ cmd: "bun test", sig: "timeout", n: 4, lastAt: "" }] }));
      writeFileSync(join(e.app, "packs", `${key}.cmds.jsonl`), `${JSON.stringify({ at: "x", role: "coder", runs: [{ cmd: "bun test", ms: 1, exit: 0 }] })}\n`.repeat(300));
      const times: number[] = [];
      let out = "";
      for (let i = 0; i < 8; i++) {
        const t0 = performance.now();
        const proc = Bun.spawn(["bun", join(import.meta.dir, "../src/cli.ts"), "hook", "subagent-start"], { env: e.env, stdin: new Blob([JSON.stringify({ session_id: "s9", agent_id: `w${i}`, agent_type: "coder", cwd: e.project })]), stdout: "pipe", stderr: "pipe" });
        out = await new Response(proc.stdout).text();
        await proc.exited;
        times.push(performance.now() - t0);
      }
      expect(JSON.parse(out).hookSpecificOutput.additionalContext).toContain("Project commands");
      // Source run (bun startup included): the pack must cost far less than the 1500 ms budget.
      expect(Math.min(...times)).toBeLessThan(SPAWN_BUDGET_MS);
    } finally {
      e.cleanup();
    }
  }, 60_000);
});
