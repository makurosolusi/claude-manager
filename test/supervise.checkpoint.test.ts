import { describe, expect, test } from "bun:test";
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { handleLifecycle } from "../src/commands/hook.lifecycle.ts";
import { capsuleCheckpoint, preCompactText } from "../src/commands/hook.compact.ts";
import { projectKeyOf } from "../src/host/pins.ts";
import { GROWTH_BYTES, noteContext } from "../src/policy/context.nudge.ts";
import { writeBeat } from "../src/policy/heartbeat.ts";
import { capsule, CAPSULE_MAX, rankByOverlap } from "../src/policy/resume.capsule.ts";
import { checkpointPath, decisionIds, lastOrder, checkpointText, CHECKPOINT_TEXT_MAX, readCheckpoint } from "../src/policy/state.checkpoint.ts";
import { openTasksDb } from "../src/tasks/tasks.db.ts";
import { upsertTask } from "../src/tasks/tasks.store.ts";
import type { CheckpointFile } from "../src/verify/verify.types.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
const SID = "11111111-0000-4000-8000-000000000001"; // test-only
const PAD = "x".repeat(GROWTH_BYTES + 1024);
const WINDOW = 200_000;

const assistantAt = (pct: number) => JSON.stringify({ type: "assistant", message: { model: "claude-sonnet-4-5", usage: { input_tokens: 1000, cache_creation_input_tokens: 1000, cache_read_input_tokens: (pct / 100) * WINDOW - 2000 } } });
const todos = (list: { content: string; status: string }[]) => JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", id: "t1", name: "TodoWrite", input: { todos: list } }] } });
const edit = (path: string) => JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", id: "t2", name: "Edit", input: { file_path: path } }] } });
const transcript = () => join(ctx.home, "t.jsonl");
const cwd = () => join(ctx.home, "proj");
const input = () => ({ session_id: SID, transcript_path: transcript(), cwd: cwd() });
/** A transcript with todos and an edit, then growth past the read threshold ending at `pct`. */
function session(pct: number) {
  writeFileSync(transcript(), [JSON.stringify({ type: "user", pad: PAD }), todos([{ content: "wire the budget monitor", status: "in_progress" }, { content: "old finished thing", status: "completed" }]), edit("/p/src/a.ts"), assistantAt(pct)].join("\n") + "\n");
}
const file = () => checkpointPath(projectKeyOf(cwd()));

describe("checkpoint at 70%", () => {
  test("not written below 70%", () => {
    session(60);
    noteContext(input(), {});
    expect(existsSync(file())).toBe(false);
  });

  test("written from 70% with the open todos and edited files", () => {
    session(72);
    noteContext(input(), {});
    const cp = readCheckpoint(projectKeyOf(cwd()))!;
    expect(cp).toMatchObject({ v: 1, session: SID, by: "deterministic", contextPct: 72, openTasks: ["wire the budget monitor"], refs: ["/p/src/a.ts"] });
  });

  test("a failing write never costs the context marker", () => {
    session(75);
    mkdirSync(ctx.app, { recursive: true });
    writeFileSync(join(ctx.app, "brain"), "a file where the brain dir should be"); // test-only: makes ensureBrainDir fail
    noteContext(input(), {});
    expect(readFileSync(join(ctx.app, "heartbeat", SID, "_context.json"), "utf8")).toContain('"pct":75');
  });
});

describe("decisions", () => {
  test("ids of this manager's decisions, newest first, torn lines skipped", () => {
    mkdirSync(ctx.app, { recursive: true });
    const rows = [{ id: "d-1", managerId: SID }, { id: "d-2", managerId: "other" }, { id: "d-3", managerId: SID }];
    writeFileSync(join(ctx.app, "decisions.jsonl"), `${rows.map((r) => JSON.stringify(r)).join("\n")}\n{torn`);
    expect(decisionIds(SID)).toEqual(["d-3", "d-1"]);
  });
});

describe("latest owner order", () => {
  const user = (content: unknown, extra: object = {}) => JSON.stringify({ type: "user", message: { content }, ...extra });
  test("the last typed prompt, masked and cut to 300 chars; injected blocks and tool results are skipped", () => {
    writeFileSync(transcript(), [user("first order"), user("ship it with password=hunter2hunter2 " + "z".repeat(400)), user([{ type: "tool_result", content: "x" }]), user("<system-reminder>x</system-reminder>"), user("meta", { isMeta: true })].join("\n") + "\n");
    const o = lastOrder(transcript());
    expect(o.startsWith("ship it with")).toBe(true);
    expect(o).not.toContain("hunter2hunter2");
    expect(o.length).toBeLessThanOrEqual(300);
  });

  test("a text by the app after it is not his order", () => {
    writeFileSync(transcript(), [user("make the header blue"), user("[claude-manager] Connection dua was rejected"), user("Stop hook feedback:\nreport first"), user("/compact")].join("\n") + "\n");
    expect(lastOrder(transcript())).toBe("make the header blue");
  });

  test("PreCompact prints it first and the capsule carries it", () => {
    session(80);
    appendFileSync(transcript(), `${user("add the budget row to the dashboard")}\n`);
    noteContext(input(), {});
    expect(preCompactText(input(), {}, "KEEP")).toContain("Latest owner order:\n- add the budget row to the dashboard");
    expect(capsule(null, new Map(), Date.now(), capsuleCheckpoint(input(), {}))).toContain("Latest owner order\n- add the budget row to the dashboard");
  });

  test("no transcript, no order", () => {
    expect(lastOrder(null)).toBe("");
  });
});

describe("PreCompact", () => {
  test("writes the checkpoint and prints it after the instructions, under 2000 chars, with running workers", () => {
    session(80);
    writeBeat(SID, "agent1", { v: 1, ts: Date.now(), ev: "tool", type: "coder", tool: "Bash" });
    noteContext(input(), {});
    const out = preCompactText(input(), {}, "KEEP THIS");
    expect(out.startsWith("KEEP THIS\n\nCheckpoint (deterministic, context 80%)")).toBe(true);
    expect(out).toContain("- wire the budget monitor");
    expect(out).toContain("agent1 (coder)");
    expect(out.length - "KEEP THIS\n\n".length).toBeLessThanOrEqual(CHECKPOINT_TEXT_MAX);
    expect(readCheckpoint(projectKeyOf(cwd()))!.contextPct).toBe(80);
  });

  test("a huge checkpoint is cut to 2000 characters", () => {
    const cp: CheckpointFile = { v: 1, session: SID, at: "", contextPct: 90, by: "deterministic", openTasks: Array.from({ length: 20 }, (_, i) => `task ${i} ${"y".repeat(150)}`), decisions: [], pendingVerifications: ["r-aaaaaaaa"], refs: [] };
    const t = checkpointText(cp, []);
    expect(t.length).toBeLessThanOrEqual(CHECKPOINT_TEXT_MAX);
    expect(t).toContain("more)");
  });

  test("the lifecycle hook prints it for a manager's pre-compact", () => {
    session(71);
    noteContext(input(), {});
    const out = handleLifecycle("pre-compact", { ...input() }, { CLAUDE_MANAGER_HOST_SESSION: SID }, {});
    expect(out).toContain("Checkpoint (deterministic");
  });

  test("with no cwd it returns just the instructions (fail-open)", () => {
    expect(preCompactText({ session_id: SID }, {}, "KEEP")).toBe("KEEP");
  });
});

describe("SessionStart(compact) capsule", () => {
  const cp: CheckpointFile = { v: 1, session: SID, at: "", contextPct: 80, by: "deterministic", openTasks: ["wire the budget monitor into the tick"], decisions: [], pendingVerifications: ["r-1a2b3c4d"], refs: [] };

  test("adds pending verifications and open tasks, and drops a brain task that restates one", () => {
    const brain = { sections: { goal: [], decisions: [], tasks: [{ text: "write the docs page", src: "owner" }, { text: "wire the budget monitor into the tick", src: "owner" }, { text: "wire monitor notes", src: "owner" }] } } as never;
    const out = capsule(brain, new Map(), Date.now(), cp);
    expect(out).toContain("Pending verifications");
    expect(out).toContain("- r-1a2b3c4d");
    expect(out).toContain("Open tasks (checkpoint)\n- wire the budget monitor into the tick");
    expect(out.match(/wire the budget monitor into the tick/g)).toHaveLength(1);
    expect(out.indexOf("wire monitor notes")).toBeLessThan(out.indexOf("write the docs page")); // more overlap first
  });

  test("stays under the cap with a long checkpoint", () => {
    const big = { ...cp, openTasks: Array.from({ length: 20 }, (_, i) => `${i} ${"z".repeat(150)}`) };
    expect(capsule(null, new Map(), Date.now(), big).length).toBeLessThanOrEqual(CAPSULE_MAX);
  });

  test("rankByOverlap puts the closest task first", () => {
    const items = [{ text: "unrelated chore", src: "owner" }, { text: "budget monitor docs", src: "owner" }] as never;
    expect(rankByOverlap(items, ["budget monitor wiring"]).map((i) => i.text)).toEqual(["budget monitor docs", "unrelated chore"]);
  });

  test("capsuleCheckpoint returns this session's checkpoint only", () => {
    session(75);
    noteContext(input(), {});
    expect(capsuleCheckpoint(input(), {})?.session).toBe(SID);
    expect(capsuleCheckpoint({ ...input(), session_id: "other-session" }, {})).toBeNull();
  });
});

describe("open tasks snapshot", () => {
  test("the host writes it on change (0600) and hooks read it by manager and project", async () => {
    const { writeOpenSnapshot, openTitles, openSnapshotPath, OPEN_PER_KEY } = await import("../src/tasks/tasks.open.ts");
    const { statSync } = await import("node:fs");
    const db = openTasksDb(join(ctx.app, "tasks", "tasks.db"));
    upsertTask(db, { project: "-Users-x-projects-projA", cwd: cwd(), title: "snap one", source: "manager", managerId: SID, extId: "1" }, "t", Date.now());
    upsertTask(db, { project: "projA", cwd: cwd(), title: "done one", source: "manager", managerId: SID, extId: "2", status: "done" }, "t", Date.now());
    for (let i = 0; i < OPEN_PER_KEY + 5; i++) upsertTask(db, { project: "projB", cwd: cwd(), title: `b${i}`, source: "manager", managerId: "m2", extId: `x${i}` }, "t", Date.now());
    const text = writeOpenSnapshot(db, null);
    expect(statSync(openSnapshotPath()).mode & 0o777).toBe(0o600);
    expect(writeOpenSnapshot(db, text)).toBe(text); // unchanged: not rewritten
    db.close();
    expect(openTitles("managers", SID)).toEqual(["snap one"]);
    expect(openTitles("projects", "-Users-x-projects-projA")).toEqual(["snap one"]);
    expect(openTitles("projects", "-Users-x-Projects-projA")).toEqual([]); // another letter case is not known to be the same folder
    expect(openTitles("projects", "projB")).toHaveLength(OPEN_PER_KEY);
    expect(openTitles("managers", "nobody")).toEqual([]);
  });

  test("the checkpoint's open tasks come from the snapshot, with no tasks.db opened", async () => {
    const { writeOpenSnapshot } = await import("../src/tasks/tasks.open.ts");
    const db = openTasksDb(join(ctx.app, "tasks", "tasks.db"));
    upsertTask(db, { project: "p", cwd: cwd(), title: "from snapshot", source: "manager", managerId: SID, extId: "1" }, "t", Date.now());
    writeOpenSnapshot(db, null);
    db.close();
    rmSync(join(ctx.app, "tasks", "tasks.db"));
    session(75);
    noteContext(input(), {});
    expect(readCheckpoint(projectKeyOf(cwd()))!.openTasks).toEqual(["from snapshot"]);
  });

  test("the hook bundle has no bun:sqlite", async () => {
    const res = await Bun.build({ entrypoints: [join(import.meta.dir, "../src/commands/hook.command.ts")], target: "bun" });
    expect(await res.outputs[0]!.text()).not.toContain("bun:sqlite");
  });
});
