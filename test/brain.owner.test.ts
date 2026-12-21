import type { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { Checkpointer } from "../src/brain/brain.checkpoint.ts";
import { mutateGlobal, readGlobal, suggestGlobal } from "../src/brain/brain.global.store.ts";
import { addNote, editNote, pinNote, removeNote } from "../src/brain/brain.memory.ts";
import { GLOBAL_ITEMS_MAX } from "../src/brain/brain.memory.types.ts";
import { brainFile } from "../src/brain/brain.paths.ts";
import { readBrain, readHistory, undo, writeBrain } from "../src/brain/brain.store.ts";
import { BRAIN_CAPS, emptyBrain, sectionCap, type Brain, type BrainOp } from "../src/brain/brain.types.ts";
import { actorFromEnv } from "../src/commands/brain.command.ts";
import { runOp } from "../src/control/control.run.ts";
import { callerOf } from "../src/control/control.caller.ts";
import { findOp } from "../src/control/ops.catalog.ts";
import { openDb } from "../src/db/db.schema.ts";
import { brainHandlers } from "../src/host/host.brain.verbs.ts";
import { serveHost } from "../src/host/host.socket.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const KEY = "proj-a";
const MGR = "manager:11111111-2222-3333-4444-555555555555"; // test-only
const AGENT = callerOf({ CLAUDE_MANAGER_HOST_SESSION: MGR.slice("manager:".length) });
const OWNER = callerOf({});
let db: Database;
let host: { stop(): void } | null = null;
let t = Date.parse("2026-11-25T10:00:00.000Z");
const tick = () => new Date((t += 1000));
// The brain write route reads the host's managers for the T-854 cross-project guard; no Central here.
const handlers = () => ({ ...brainHandlers({ now: () => tick().getTime(), checkpoint: () => ({ queued: false }) }), list: () => ({ managers: [] }) });
beforeEach(() => { db = openDb(); host = serveHost({ handlers: handlers() as never, log: () => {} }); });
afterEach(() => { db.close(); host?.stop(); host = null; });

const note = (text: string, actor: "owner" | typeof MGR, o: { pinned?: boolean; section?: "tasks" | "decisions" } = {}) =>
  addNote({ scope: "project", key: KEY, text, actor, now: tick(), ...o } as Parameters<typeof addNote>[0]).then((r) => r.item);
const lastTs = () => readHistory(KEY, 1)[0]!.ts;
const undoOp = (ts: string, caller = AGENT) => runOp(findOp("brain.undo")!, { key: KEY, ts }, { db, caller });
const bytes = () => readFileSync(brainFile(KEY), "utf8");
const texts = () => Object.values(readBrain(KEY).sections).flat().map((i) => i.text);

describe("brain.undo by an agent", () => {
  test("undoes a manager's own line, and is recorded as the agent's; it can undo that again", async () => {
    await note("Use Bun for scripts", MGR);
    await undoOp(lastTs());
    expect(texts()).toEqual([]);
    expect(readHistory(KEY, 1)[0]).toMatchObject({ source: "restore", session: AGENT.id! });
    await undoOp(lastTs());
    expect(texts()).toEqual(["Use Bun for scripts"]);
  });

  test("never a line the owner wrote, nor the owner's own undo", async () => {
    await note("Owner rule", "owner");
    const before = bytes();
    await expect(undoOp(lastTs())).rejects.toThrow("only the owner");
    await note("Manager rule", MGR);
    await undoOp(lastTs(), OWNER);
    await expect(undoOp(lastTs())).rejects.toThrow("only the owner");
    expect(texts()).toEqual(["Owner rule"]);
    expect(bytes()).toContain(before.trim().split("\n").find((l) => l.includes("Owner rule"))!);
  });

  test("never through a manager's line to a note the owner pinned, edited or wrote, nor to a decision", async () => {
    const pinned = await note("Pinned later", MGR);
    const ts1 = lastTs();
    await pinNote("project", pinned.id, true, "owner", KEY, tick());
    const edited = await note("Edited later by the owner", MGR);
    const ts2 = lastTs();
    await editNote("project", edited.id, "The words the owner chose", "owner", KEY, tick());
    await note("Chose SQLite", MGR, { section: "decisions" });
    const ts3 = lastTs();
    const task = await note("Owner task", "owner", { section: "tasks" });
    const cur = readBrain(KEY);
    writeBrain(KEY, { seq: cur.seq, sections: { ...cur.sections, tasks: [] } }, cur.etag, { ts: tick().toISOString(), source: "brain-update", ops: [{ op: "done", id: task.id }], inverse: [{ op: "restore", section: "tasks", item: cur.sections.tasks[0]!, index: 0 }] });
    const ts4 = lastTs();
    const before = bytes();
    for (const ts of [ts1, ts2, ts3, ts4]) await expect(undoOp(ts)).rejects.toThrow("only the owner");
    expect(bytes()).toBe(before);
    expect(undo(KEY, ts4, tick()).sections.tasks).toHaveLength(1); // the owner can
  });

  test("pin and edit verbs sent by an agent act as that agent", async () => {
    const n = await note("Owner rule", "owner");
    const h = handlers();
    expect(() => h["brain.item"]!({ key: KEY, id: n.id, action: "pin", by: MGR } as never, {} as never)).toThrow("owner-only");
    const v = readBrain(KEY);
    expect(() => h["brain.put"]!({ key: KEY, sections: emptyBrain().sections, etag: v.etag, by: MGR } as never, {} as never)).toThrow("only the owner");
  });
});

describe("brain.candidate by an agent", () => {
  test("promotes as a non-owner: the owner's notes never roll, the note is not the agent's to change", async () => {
    await mutateGlobal((b) => {
      for (let i = 0; i < GLOBAL_ITEMS_MAX; i++) b.items.push({ id: `g${++b.seq}`, text: `owner rule ${i}`, scope: "global", pinned: false, createdAt: "2026-01-01T00:00:00.000Z", source: { by: "owner" }, uses: 0 });
    });
    await suggestGlobal(KEY, ["Prefer small pull requests"], tick().toISOString());
    const full = readGlobal().brain.items.map((i) => i.id);
    const id = readGlobal().brain.candidates[0]!.id;
    await expect(runOp(findOp("brain.candidate")!, { id, action: "promote" }, { db, caller: AGENT })).rejects.toThrow("only the owner");
    expect(readGlobal().brain.items.map((i) => i.id)).toEqual(full);
    expect(readGlobal().brain.candidates.map((c) => c.id)).toEqual([id]); // still pending
    await runOp(findOp("brain.candidate")!, { id: readGlobal().brain.candidates[0]!.id, action: "promote" }, { db, caller: OWNER });
    expect(readGlobal().brain.items.at(-1)!.text).toBe("Prefer small pull requests"); // the owner's own write makes room
  });
});

test("every agent session is an agent to the brain commands, also with CLAUDECODE alone", () => {
  expect([actorFromEnv({}), actorFromEnv({ CLAUDECODE: "1" }), actorFromEnv({ CLAUDE_CODE_SESSION_ID: "s-1" })]).toEqual(["owner", "manager:unknown", "manager:s-1"]);
});

describe("history is on disk before brain.md changes", () => {
  /** test-only: brain.md's temp file can't be written, as on a full disk. */
  async function withBrokenWrite(fn: () => unknown) {
    const tmp = `${brainFile(KEY)}.${process.pid}.tmp`;
    mkdirSync(tmp);
    try {
      await expect((async () => fn())()).rejects.toThrow("brain.md");
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }
  const full = (): Brain => ({
    seq: sectionCap("conventions"),
    sections: { ...emptyBrain().sections, conventions: Array.from({ length: sectionCap("conventions") }, (_, i) => ({ id: `b${i + 1}`, text: `rule ${i}`, src: "update" as const, at: "2026-01-01T00:00:00.000Z" })) },
  });
  const archived = () => readHistory(KEY, 1)[0]?.rolled?.map((r) => r.text);
  beforeEach(() => { expect(BRAIN_CAPS.fileBytes).toBeGreaterThan(0); writeBrain(KEY, full(), readBrain(KEY).etag); });

  test("a note added by a command", async () => {
    await withBrokenWrite(() => note("one more rule", MGR));
    expect(archived()).toEqual(["rule 0"]);
  });
  test("the host's own edit", async () => {
    const v = readBrain(KEY);
    await withBrokenWrite(() => handlers()["brain.put"]!({ key: KEY, sections: { ...v.sections, conventions: [...v.sections.conventions, { text: "one more rule" }] }, etag: v.etag } as never, {} as never));
    expect(archived()).toEqual(["rule 0"]);
  });
  test("an undo", async () => {
    await removeNote("project", "b3", MGR, KEY, tick());
    const ts = lastTs();
    await note("took its place", MGR);
    await withBrokenWrite(() => undo(KEY, ts, tick()));
    expect([readHistory(KEY, 1)[0]!.undoes, archived()]).toEqual([ts, ["rule 0"]]);
  });
  test("a checkpoint", async () => {
    const ops: BrainOp[] = [{ op: "add", section: "conventions", text: "one more rule" }];
    const ck = new Checkpointer({
      summarize: async () => ({ ops, costUsd: 0, model: "haiku" }), readDelta: () => ({ text: "user: hi", nextOffset: 1, changed: true, lastAssistantText: "ok" }),
      parseBrainUpdate: () => null, now: () => tick().getTime(), setTimer: () => 0, clearTimer: () => {}, settings: { brainCheckpointMinIntervalMin: 10 }, model: "haiku",
    } as unknown as ConstructorParameters<typeof Checkpointer>[0]);
    const tmp = `${brainFile(KEY)}.${process.pid}.tmp`;
    mkdirSync(tmp);
    ck.enqueue({ key: KEY, session: "sess1234abcd", transcriptPath: "/t.jsonl", trigger: "turn_end" });
    await ck.whenIdle(KEY);
    rmSync(tmp, { recursive: true, force: true });
    expect(archived()).toEqual(["rule 0"]);
  });
});
