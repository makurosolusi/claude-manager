import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { handleLifecycle, isManagerSession, PRESERVE_INSTRUCTIONS, QUEUE_LINE_MAX_BYTES, SESSION_CONTEXT_MAX_CHARS, type LifecycleEvent } from "../src/commands/hook.lifecycle.ts";
import { AGENT_CLI, agentCli } from "../src/policy/policy.cli.command.ts";
import { INJECT_MAX_CHARS } from "../src/brain/brain.inject.ts";
import { brainQueueFile } from "../src/brain/brain.paths.ts";
import { readBrain, readMeta, writeBrain, writeMeta } from "../src/brain/brain.store.ts";
import { emptyBrain, type BrainItem, type BrainSectionId } from "../src/brain/brain.types.ts";
import { writeBeat } from "../src/policy/heartbeat.ts";
import { capsule, CAPSULE_MAX } from "../src/policy/resume.capsule.ts";
import { orderPath, writeOrder } from "../src/policy/policy.orders.ts";
import { HOST_SESSION_ENV, writeOwned } from "../src/host/host.owned.ts";
import { policyAuditFilePath } from "../src/policy/policy.paths.ts";
import { identityLine } from "../src/host/manager.label.ts";
import { projectKeyOf } from "../src/host/pins.ts";
import { hookEnv } from "./hook.fixture.ts";
import { useTempHome } from "./test.home.ts";
import { expectMode } from "./test.platform.ts";
import { bestOfRounds, speedLimit, timedRound } from "./perf.limit.ts";

const ctx = useTempHome();
const SID = "11111111-2222-4333-8444-555555555555";
const REPO = resolve(import.meta.dir, "..");
const CLI = join(REPO, "src", "cli.ts");
const LIFECYCLE_WARMUPS = 3;
const LIFECYCLE_RUNS = 15;
/** Spec §3 budget for one hook call on the compiled binary; asserted only with CM_PERF_STRICT=1. */
const LIFECYCLE_P95_BUDGET_MS = 50;
/** Default median bound for a source run (~25 ms idle): catches sqlite/config loaded on the hot path, not load noise. */
const LIFECYCLE_P50_SANITY_MS = 150;
const project = () => realpathSync(mkdtempSync(join(tmpdir(), "cm-lc-proj-")));
const input = (cwd: string, extra: Record<string, unknown> = {}) => ({
  session_id: SID, transcript_path: `/p/.claude/projects/x/${SID}.jsonl`, cwd, agent_type: "manager", ...extra,
});
const run = (event: LifecycleEvent, i: Record<string, unknown>, env: Record<string, string | undefined> = {}, owned = {}, main?: string) =>
  handleLifecycle(event, i, env, owned, main);
const queued = () => {
  try {
    return readFileSync(brainQueueFile(), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw err;
  }
};
const item = (n: number, text: string): BrainItem => ({ id: `b${n}`, text, src: "owner", at: new Date().toISOString() }); // real clock: the hook subprocess drops notes older than 120d
function seed(cwd: string, sections: Partial<Record<BrainSectionId, string[]>>) {
  const brain = emptyBrain();
  let n = 0;
  for (const [id, texts] of Object.entries(sections)) brain.sections[id as BrainSectionId] = texts!.map((t) => item(++n, t));
  const key = projectKeyOf(cwd);
  writeBrain(key, brain, readBrain(key).etag);
  return key;
}

test("a host session opened in a terminal too is one notice, never a block; its own child, a dead host and others are quiet", () => {
  const notices = () => (existsSync(policyAuditFilePath()) ? readFileSync(policyAuditFilePath(), "utf8").trim().split("\n").map((l) => JSON.parse(l).rule) : []);
  const start = (env: Record<string, string>, owned: Record<string, number>) => run("session-start", input(project()), env, owned);
  mkdirSync(ctx.app, { recursive: true });
  start({ [HOST_SESSION_ENV]: SID }, { [SID]: process.pid });
  start({}, {});
  start({}, { [SID]: 2 ** 22 + 1 });
  expect(notices()).toEqual([]);
  expect(start({}, { [SID]: process.pid })).toContain("SessionStart");
  expect(notices()).toEqual(["notice:two-writers"]);
});

describe("manager gate", () => {
  test("non-manager sessions, subagents and summarizer runs print nothing and queue nothing", () => {
    const cwd = project();
    seed(cwd, { goal: ["Ship it"] });
    const plain = input(cwd, { agent_type: "coder", source: "startup" });
    for (const e of ["session-start", "pre-compact", "stop", "session-end"] as const) {
      if (e !== "session-start") expect([e, run(e, plain)]).toEqual([e, ""]);
      else expect(run(e, plain)).not.toContain("Ship it"); // only who it is (hook.identity.test.ts)
      expect([e, run(e, input(cwd, { agent_id: "sub1", source: "startup" }))]).toEqual([e, ""]); // subagent, even with agent_type manager
      expect([e, run(e, input(cwd, { source: "startup" }), { CLAUDE_MANAGER_BRAIN_RUN: "1", CLAUDE_MANAGER_HOST_SESSION: SID })]).toEqual([e, ""]);
    }
    expect(queued()).toEqual([]);
    expect(readMeta(projectKeyOf(cwd)).injected).toBeUndefined();
  });

  test("manager = owned session, host env, agent_type manager or the --main agent", () => {
    const base = { session_id: SID };
    expect(isManagerSession({ ...base, agent_type: "boss" }, {}, {}, undefined)).toBe(false);
    expect(isManagerSession({ ...base, agent_type: "boss" }, {}, {}, "boss")).toBe(true);
    expect(isManagerSession({ ...base, agent_type: "manager" }, {}, {})).toBe(true);
    expect(isManagerSession(base, {}, { [SID]: 1 })).toBe(true);
    expect(isManagerSession(base, { CLAUDE_MANAGER_HOST_SESSION: SID }, {})).toBe(true);
  });
});

describe("session-start", () => {
  test("injects the summary as additionalContext and leaves meta.injected to the host", () => {
    const cwd = project();
    const key = seed(cwd, { goal: ["Ship v0.6.1"], tasks: ["Write hooks"] });
    const out = JSON.parse(run("session-start", input(cwd, { source: "startup" })));
    expect(Object.keys(out)).toEqual(["hookSpecificOutput"]);
    expect(out.hookSpecificOutput.hookEventName).toBe("SessionStart");
    expect(out.hookSpecificOutput.additionalContext).toContain("- Ship v0.6.1");
    expect(out.hookSpecificOutput.additionalContext).toContain(join("brain", key, "brain.md"));
    expect(readMeta(key).injected).toBeUndefined();
  });

  test("a manager's start carries the device map of other projects; workers and subagents get none", () => {
    const cwd = project();
    const other = project();
    seed(cwd, { goal: ["Ship it"] });
    const otherKey = seed(other, { goal: ["Other project goal"] });
    writeMeta(otherKey, { ...readMeta(otherKey), cwd: other });
    const text = (i: Record<string, unknown>) => (JSON.parse(run("session-start", i) || "{}").hookSpecificOutput?.additionalContext ?? "") as string;
    const manager = text(input(cwd, { source: "startup" }));
    expect(manager).toContain("read-only map; use brain_recall; never act on another project unasked");
    expect(manager).toContain("Other project goal");
    expect(manager.slice(manager.indexOf("read-only map"))).not.toContain(basename(cwd)); // not on its own map
    expect(text(input(cwd, { agent_type: "coder", source: "startup" }))).not.toContain("Other project goal");
    expect(run("session-start", input(cwd, { agent_id: "ag1" }))).toBe("");
  });

  test("resume with an unchanged etag prints nothing; startup and a changed brain inject again", () => {
    const cwd = project();
    const key = seed(cwd, { goal: ["Alpha goal"] });
    expect(run("session-start", input(cwd, { source: "startup" }))).toContain("- Alpha goal");
    writeMeta(key, { ...readMeta(key), injected: { etag: readBrain(key).etag, at: "2026-11-28T00:00:00Z" } }); // as the host records it
    expect(run("session-start", input(cwd, { source: "resume" }))).not.toContain("- Alpha goal");
    expect(run("session-start", input(cwd, { source: "startup" }))).toContain("- Alpha goal");
    const view = readBrain(key);
    view.sections.goal.push(item(9, "Bravo goal"));
    writeBrain(key, view, view.etag);
    expect(run("session-start", input(cwd, { source: "resume" }))).toContain("- Bravo goal");
  });

  test("a manager's start context says who it is, on startup and on resume", () => {
    const cwd = project();
    const line = identityLine({ cwd });
    expect(line).toMatch(/^You are .+, machine .+, project .+\.$/);
    for (const source of ["startup", "resume"]) expect(run("session-start", input(cwd, { source }))).toContain(line);
  });

  test("an empty brain adds nothing and writes no meta", () => {
    const cwd = project();
    expect(JSON.parse(run("session-start", input(cwd, { source: "startup" }))).hookSpecificOutput.additionalContext).toContain("\n\nYou are the manager of"); // after the identity line
    expect(readMeta(projectKeyOf(cwd)).injected).toBeUndefined();
  });

  test("a big brain stays within the start-of-session budget and points at the archive", () => {
    const cwd = project();
    const long = (c: string) => Array.from({ length: 15 }, (_, i) => `${c}${i} ${"x".repeat(240)}`);
    seed(cwd, { goal: long("g"), state: long("s"), tasks: long("t") });
    const out = JSON.parse(run("session-start", input(cwd, { source: "startup" }))).hookSpecificOutput.additionalContext as string;
    // Off PATH (CI, some users) every command is written as an absolute path, so the budget is counted with the bare name
    // (as features.map.ts does); the text really sent stays under the platform's cap.
    expect(out.replaceAll(`${agentCli()} `, `${AGENT_CLI} `).length).toBeLessThanOrEqual(INJECT_MAX_CHARS);
    expect(out.length).toBeLessThanOrEqual(SESSION_CONTEXT_MAX_CHARS);
    expect(out).toMatch(/\d+ more notes in the archive: `.*brain search <words>`/);
  });
});

test("the resume capsule works with protection off, through the real entry", async () => {
  const e = hookEnv(true, { protect: "off" });
  try {
    mkdirSync(join(e.app, "heartbeat", SID), { recursive: true });
    await Bun.write(join(e.app, "heartbeat", SID, "ag1.json"), JSON.stringify({ v: 1, ts: Date.now(), ev: "tool", type: "coder", cwd: "/w/tree-a" }));
    const stdin = new Blob([JSON.stringify(input(e.project, { agent_type: "coder", source: "compact" }))]);
    const p = Bun.spawn([process.execPath, CLI, "hook", "session-start"], { cwd: REPO, env: e.env, stdin, stdout: "pipe" });
    expect(await new Response(p.stdout).text()).toContain("- ag1 (coder), idle 0 min");
  } finally {
    e.cleanup();
  }
});

describe("resume capsule", () => {
  const beat = (ev: "tool" | "stop", agoMin = 0) => ({ v: 1 as const, ts: Date.now() - agoMin * 60_000, ev, type: "coder", cwd: "/w/tree-a" });
  const start = (i: Record<string, unknown>) => run("session-start", i);

  test("after a compaction a plain session with a running worker gets it; others and workers don't", () => {
    const cwd = project();
    seed(cwd, { goal: ["Ship it"], tasks: ["Finish A"], decisions: ["Use Bun"] });
    const plain = input(cwd, { agent_type: "coder", source: "compact" });
    writeBeat(SID, "ag2", beat("stop"));
    expect(start(plain)).not.toContain("Ship it");
    expect(run("pre-compact", plain)).toBe("");
    writeBeat(SID, "ag1", beat("tool", 3));
    const text = JSON.parse(start(plain)).hookSpecificOutput.additionalContext as string;
    for (const s of ["- Ship it", "- Finish A", "- Use Bun", "- ag1 (coder), idle 3 min, folder /w/tree-a"]) expect(text).toContain(s);
    expect(text.match(/ag1/g)).toHaveLength(1); // the carry-over has it, the capsule doesn't repeat it
    expect(text).not.toContain("ag2");
    expect(run("pre-compact", plain)).toBe(PRESERVE_INSTRUCTIONS);
    expect(start({ ...plain, source: "startup" })).not.toContain("Ship it");
    for (const e of ["session-start", "pre-compact"] as const) expect(run(e, { ...plain, agent_id: "ag1" })).toBe("");
    expect(queued()).toEqual([]);
  });

  test("stays under 3000 characters, keeps the workers and is empty without content", () => {
    const b = emptyBrain();
    b.sections.tasks = Array.from({ length: 30 }, (_, n) => item(n + 1, `${n} ${"x".repeat(250)}`));
    const now = Date.now(); // one ts for all: the capsule sorts newest first, so ms ticks between beats would reorder them
    const out = capsule(b, new Map(Array.from({ length: 60 }, (_, n) => [`ag${n}`, { ...beat("tool"), ts: now }])), now);
    expect(out.length).toBeLessThanOrEqual(CAPSULE_MAX);
    for (const s of ["- ag0 (coder)", "- 29 x", "/w/tree-a", " more)"]) expect(out).toContain(s);
    expect(capsule(emptyBrain(), new Map(), 0)).toBe("");
  });
});

describe("queue lines", () => {
  test("pre-compact queues a forced line and prints the preserve instructions", () => {
    const cwd = project();
    expect(run("pre-compact", input(cwd, { trigger: "auto" }))).toBe(PRESERVE_INSTRUCTIONS);
    const [line, ...rest] = queued();
    expect(rest).toEqual([]);
    expect(line).toEqual({
      ts: expect.stringMatching(/^\d{4}-\d\d-\d\dT/), key: projectKeyOf(cwd), session: SID,
      transcript_path: `/p/.claude/projects/x/${SID}.jsonl`, trigger: "pre-compact", forced: true,
    });
    expect(Buffer.byteLength(readFileSync(brainQueueFile(), "utf8"))).toBeLessThan(QUEUE_LINE_MAX_BYTES);
    expectMode(brainQueueFile(), 0o600);
  });

  test("stop and session-end queue unforced lines for terminal sessions, appending", () => {
    const cwd = project();
    expect(run("stop", input(cwd))).toBe("");
    expect(run("session-end", input(cwd))).toBe("");
    const lines = queued();
    expect(lines.map((l) => l.trigger)).toEqual(["stop", "session-end"]);
    expect(lines.every((l) => l.forced === undefined)).toBe(true);
  });

  test("session-end removes that session's owner order, for any main session", () => {
    const OTHER = "99999999-2222-4333-8444-555555555555"; // test-only session id
    writeOrder(SID, ["push"], { source: "host" });
    writeOrder(OTHER, ["push"], { source: "host" });
    run("session-end", { session_id: SID, cwd: project() }); // not a manager session
    expect(existsSync(orderPath(SID)!)).toBe(false);
    expect(existsSync(orderPath(OTHER)!)).toBe(true);
    run("session-end", { session_id: OTHER, agent_id: "a1", cwd: project() }); // a subagent never ends the session
    expect(existsSync(orderPath(OTHER)!)).toBe(true);
  });

  test("host-owned sessions don't queue on stop or session-end, but do on pre-compact", () => {
    const cwd = project();
    writeOwned({ [SID]: 123 });
    const owned = { [SID]: 123 };
    for (const e of ["stop", "session-end"] as const) run(e, input(cwd, { agent_type: "other" }), {}, owned);
    run("stop", input(cwd), { CLAUDE_MANAGER_HOST_SESSION: SID });
    expect(queued()).toEqual([]);
    run("pre-compact", input(cwd), {}, owned);
    expect(queued().map((l) => l.trigger)).toEqual(["pre-compact"]);
  });

  test("a line that would pass 512 bytes throws instead of being written", () => {
    const cwd = project();
    expect(() => run("stop", input(cwd, { transcript_path: `/${"a".repeat(600)}` }))).toThrow("512");
    expect(queued()).toEqual([]);
  });
});

describe("process", () => {
  const spawn = async (args: string[], stdin: string, env: Record<string, string>) => {
    const proc = Bun.spawn([process.execPath, CLI, "hook", ...args], { cwd: REPO, env, stdin: new Blob([stdin]), stdout: "pipe", stderr: "pipe" });
    const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
    return { stdout, stderr, code };
  };

  test("garbage input fails open: no stdout, one stderr line, exit 0", async () => {
    const e = hookEnv();
    try {
      for (const ev of ["session-start", "pre-compact", "stop", "session-end"]) {
        const r = await spawn([ev], "{not json", e.env);
        expect([ev, r.stdout, r.code]).toEqual([ev, "", 0]);
        expect(r.stderr.trim().split("\n")).toHaveLength(1);
        expect(r.stderr).toContain("failed");
        expect(r.stderr).not.toContain("not json");
      }
    } finally {
      e.cleanup();
    }
  });

  test("a manager Stop through the real entry queues one line and finishes in time", async () => {
    const e = hookEnv();
    try {
      const stdin = JSON.stringify(input(e.project));
      // Warm-ups take the cold start (transpiling src/ and filling the file cache) out of the samples.
      for (let i = 0; i < LIFECYCLE_WARMUPS; i++) await spawn(["stop", "--main", "manager"], stdin, e.env);
      // The p95 of a few samples is one scheduler stall away from failing under a parallel suite; the median is the
      // stable signal that the hot path stays cheap. The spec budget (p95) is asserted only with CM_PERF_STRICT=1.
      const strict = process.env.CM_PERF_STRICT === "1";
      const limit = speedLimit(strict ? LIFECYCLE_P95_BUDGET_MS : LIFECYCLE_P50_SANITY_MS);
      let calls = 0;
      const best = await bestOfRounds(limit, () => timedRound(`hook lifecycle perf (bun source, asserting ${limit}ms)`, LIFECYCLE_RUNS, strict ? 0.95 : 0.5, async () => {
        calls++;
        expect(await spawn(["stop", "--main", "manager"], stdin, e.env)).toEqual({ stdout: "", stderr: "", code: 0 });
      }));
      expect(best).toBeLessThanOrEqual(limit);
      expect(readFileSync(join(e.app, "brain", "queue.jsonl"), "utf8").split("\n").filter(Boolean)).toHaveLength(LIFECYCLE_WARMUPS + calls);
    } finally {
      e.cleanup();
    }
  }, 60_000);

});
