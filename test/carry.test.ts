import type { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { addTo, mutateGlobal } from "../src/brain/brain.global.store.ts";
import { readBrain, writeBrain } from "../src/brain/brain.store.ts";
import { emptyBrain } from "../src/brain/brain.types.ts";
import { handleLifecycle, SESSION_CONTEXT_MAX_CHARS } from "../src/commands/hook.lifecycle.ts";
import { featureMapBlock } from "../src/features/features.map.ts";
import { HOST_SESSION_ENV } from "../src/host/host.owned.ts";
import { projectKeyOf } from "../src/host/pins.ts";
import { buildCarry, CARRY_FILES_MAX, CARRY_MAX, carryPath, renderCarry, unionOrders, type Carry } from "../src/policy/carry.ts";
import { writeBeat } from "../src/policy/heartbeat.ts";
import { managerIdentity } from "../src/policy/policy.identity.ts";
import { ownerMessages, ORDER_WINDOWS } from "../src/policy/state.checkpoint.ts";
import { FOUNDATION } from "../src/roles/foundation.ts";
import { addQuestion } from "../src/tasks/questions.store.ts";
import { openTasksDb } from "../src/tasks/tasks.db.ts";
import { capture, fileRows } from "../src/tasks/tasks.inbox.ts";
import { openSnapshotPath, readOpenSnapshot, writeOpenSnapshot } from "../src/tasks/tasks.open.ts";
import { upsertTask } from "../src/tasks/tasks.store.ts";
import { TELEGRAM_LABEL } from "../src/telegram/telegram.label.ts";
import { useTempHome } from "./test.home.ts";
import { expectMode } from "./test.platform.ts";

// test-only: made-up transcripts and requests in a temp HOME.
const ctx = useTempHome();
const SID = "22222222-0000-4000-8000-000000000001";
const OTHER = "22222222-0000-4000-8000-000000000002";
const T0 = Date.parse("2026-12-20T08:00:00.000Z");
const MIN = 60_000;
const env = { [HOST_SESSION_ENV]: SID };

const cwd = () => join(ctx.home, "proj");
const transcript = () => join(ctx.home, "t.jsonl");
const input = () => ({ session_id: SID, transcript_path: transcript(), cwd: cwd(), source: "compact" });
const said = (text: string, min: number, extra: object = {}) => ({ type: "user", uuid: `u-${min}`, timestamp: new Date(T0 + min * MIN).toISOString(), message: { role: "user", content: text }, ...extra });
const write = (...rows: object[]) => writeFileSync(transcript(), rows.map((r) => `${JSON.stringify(r)}\n`).join(""));
/** What Claude's own condensing leaves here: a summary that kept nothing. */
const emptySummary = said("This session is being continued from a previous conversation. Nothing to report.", 900, { isCompactSummary: true });
const withDb = (fn: (db: Database) => void) => {
  const db = openTasksDb(join(ctx.app, "tasks", "tasks.db"));
  try {
    fn(db);
    writeOpenSnapshot(db, null);
  } finally {
    db.close();
  }
};
const send = (db: Database, text: string, min: number, managerId = SID) => capture(db, { managerId, project: "p", cwd: cwd(), uuid: `u-${min}`, text, channel: "web" }, T0 + min * MIN).id!;
const start = () => JSON.parse(handleLifecycle("session-start", input(), env, {})).hookSpecificOutput.additionalContext as string;
const full = () => readFileSync(carryPath(projectKeyOf(cwd()), SID), "utf8");
const carry = () => buildCarry({ session: SID, managerId: SID, transcript: transcript(), now: T0 + 1000 * MIN });

/** A project brain with more notes than any start can show. */
function fullBrain(key: string, pinned: boolean): void {
  const brain = emptyBrain();
  let n = 0;
  for (const s of ["goal", "state", "tasks", "decisions"] as const)
    brain.sections[s] = Array.from({ length: 12 }, (_, i) => ({ id: `b${++n}`, text: `${s} ${i} ${"b".repeat(230)}`, src: "owner" as const, at: new Date().toISOString(), ...(pinned ? { pinned } : {}) }));
  writeBrain(key, brain, readBrain(key).etag);
}

const TOPICS =["login page", "invoice export", "dark theme", "search box", "photo upload", "sound alerts", "weekly report", "backup copy", "phone layout", "price table"];

describe("nothing he asked for is lost", () => {
  test("10 orders, a summary that drops everything: 10/10 are carried, filed or not", () => {
    withDb((db) => TOPICS.forEach((t, i) => {
      const id = send(db, `please repair the ${t} for order ${i}`, i);
      if (i % 2) fileRows({ db, now: () => T0 }, { ids: [id], action: "task", title: `Repair the ${t} soon`, by: "test", force: true });
    }));
    write(...TOPICS.map((t, i) => said(`please repair the ${t} for order ${i}`, i)), emptySummary);
    const text = start();
    expect(TOPICS.filter((t) => text.includes(t))).toEqual(TOPICS);
    expect(text).toMatch(/- T-\d+ \[todo, yours\] Repair the invoice export soon/);
    for (let i = 2; i < 10; i++) expect(text).toContain(`"please repair the ${TOPICS[i]} for order ${i}"`); // the last 8, word for word
    expect(full()).toContain("login page");
  });

  test("a message only the transcript has and one only the inbox has are both there, one in both only once", () => {
    withDb((db) => {
      send(db, "both of them have this", 1);
      send(db, "only the inbox has this", 2);
    });
    write(said("both of them have this", 1), said("why is the page slow?", 3), said(`${TELEGRAM_LABEL}\nfrom my phone: ship the blue one`, 4));
    expect(carry().orders.map((o) => o.text)).toEqual(["both of them have this", "only the inbox has this", "why is the page slow?", "from my phone: ship the blue one"]);
  });

  test("a message that begins like another is its own; one the inbox cut is whole again", () => {
    const long = `the long story ${"s".repeat(3000)} and its end`;
    const at = (min: number) => T0 + min * MIN;
    const union = unionOrders([{ uuid: "a", at: at(1), text: "fix the header" }, { uuid: "b", at: at(2), text: long.slice(0, 2000) }], [{ uuid: "c", at: at(3), text: "fix the header too" }, { uuid: "d", at: at(2), text: long }]);
    expect(union.map((o) => o.text)).toEqual(["fix the header", long, "fix the header too"]);
  });

  test("requests outlive a long list of Claude's own tasks", () => {
    withDb((db) => {
      const id = send(db, "make the footer smaller please", 1);
      fileRows({ db, now: () => T0 }, { ids: [id], action: "task", title: "Make the footer smaller", by: "test" });
      for (let i = 0; i < 80; i++) upsertTask(db, { project: "p", cwd: cwd(), title: `own step ${i}`, source: "manager", managerId: SID, extId: `x${i}` }, "t", T0 + MIN + i);
    });
    write(emptySummary);
    expect(carry().requests.map((r) => r.title)).toEqual(["Make the footer smaller"]);
    expect(start()).toContain("Make the footer smaller");
  });

  test("questions, helpers with their folder, decisions with reasons, files and check commands", () => {
    withDb((db) => void addQuestion(db, { managerId: SID, project: "p", taskId: null, text: "Blue or green for the button?", recommend: null, options: [], source: "tool", askedAt: T0 }));
    writeBeat(SID, "ag1", { v: 1, ts: Date.now(), ev: "tool", type: "coder", cwd: "/w/tree-a" });
    writeFileSync(join(ctx.app, "decisions.jsonl"), `${JSON.stringify({ id: "d-1", managerId: SID, decision: "granted", worker: "coder", summary: "install one package", reason: "the chart needs it" })}\n${JSON.stringify({ id: "d-2", managerId: OTHER, reason: "from another chat" })}\n`);
    const use = (name: string, i: object) => ({ type: "assistant", message: { content: [{ type: "tool_use", id: "t", name, input: i }] } });
    write(use("Edit", { file_path: "/p/src/a.ts" }), use("Bash", { command: "bun install" }), use("Bash", { command: "cd /p && bunx tsc --noEmit" }), use("Bash", { command: "ls -la" }));
    const text = start();
    for (const s of ["Blue or green for the button?", "- ag1 (coder), idle 0 min, folder /w/tree-a", "granted coder: install one package. Why: the chart needs it", "- /p/src/a.ts", "- bun install", "bunx tsc --noEmit"]) expect(text).toContain(s);
    expect(text).not.toContain("ls -la");
    expect(text).not.toContain("from another chat");
  });
});

describe("only his own words count as his", () => {
  test("texts by the app as the last messages are not carried as his", () => {
    write(
      said("paint the header green", 1),
      said("[claude-manager] Connection dua was rejected", 2),
      said("[watch r-1a2b3c4d coder 9m/5m · same command again · suggest: interrupt]", 3),
      said("Stop hook feedback:\nreport first", 4),
      said("<task-notification><task-id>a</task-id></task-notification>", 5),
      said("/compact", 6),
      said("typed by a machine", 7, { origin: { kind: "channel" } }),
      emptySummary,
    );
    expect(carry().orders.map((o) => o.text)).toEqual(["paint the header green"]);
  });

  test("a message he sent while Claude was working counts; another agent's does not", () => {
    const queued = (prompt: string, min: number, extra: object = {}) => ({ type: "attachment", uuid: `q-${min}`, timestamp: new Date(T0 + min * MIN).toISOString(), attachment: { type: "queued_command", prompt, ...extra } });
    write(queued("and make it round", 1), queued("worker report", 2, { origin: { kind: "peer", from: "a1", body: "x" }, isMeta: true }));
    expect(carry().orders.map((o) => o.text)).toEqual(["and make it round"]);
  });

  test("the first message of a chat is carried without what the app put before it", () => {
    write(said("You are toko, machine m1, project toko.\n\nReminders:\nr1 (due Wed 09:00) call back\n\nbuild the order form", 1));
    expect(carry().orders.map((o) => o.text)).toEqual(["build the order form"]);
  });

  test("his last words are found behind a tool result larger than the first window", () => {
    write(said("the order before the big output", 1), { type: "user", uuid: "r", toolUseResult: {}, message: { content: [{ type: "tool_result", content: "x".repeat(ORDER_WINDOWS[0]! + 1000) }] } });
    expect(ownerMessages(transcript(), 8).map((m) => m.text)).toEqual(["the order before the big output"]);
  });

  test("secrets are masked in the context, in the full text and in open.json; other chats stay out", () => {
    withDb((db) => {
      send(db, "use password=hunter2hunter2 for the test", 1);
      send(db, "a private word from another chat", 2, OTHER);
    });
    write(said("use password=hunter2hunter2 for the test", 1));
    const text = start();
    expect(text).toContain("for the test");
    for (const t of [text, full(), readFileSync(openSnapshotPath(), "utf8")]) expect(t).not.toContain("hunter2hunter2");
    for (const t of [text, full()]) expect(t).not.toContain("private word");
  });
});

describe("what fits", () => {
  const big = (n: number): Carry => ({
    ...carry(),
    work: { rows: Array.from({ length: n }, (_, i) => ({ id: 100 + i, turn: "manager" as const })) },
    requests: Array.from({ length: n }, (_, i) => ({ id: 100 + i, title: `request ${i} ${"r".repeat(90)}`, status: "todo" as const })),
    questions: Array.from({ length: 10 }, (_, i) => ({ id: i, text: `question ${i} ${"q".repeat(200)}` })),
    orders: Array.from({ length: 8 }, (_, i) => ({ at: T0 + i * MIN, text: `order ${i} ${"o".repeat(3000)}` })),
  });

  test("a full one keeps its size, every request id, all 8 messages and the last line", () => {
    write(emptySummary);
    for (const max of [CARRY_MAX, 4000]) {
      const text = renderCarry(big(60), max, "/b/_carry/s.md", "chat_recall");
      expect(text.length).toBeLessThanOrEqual(max);
      for (let i = 0; i < 60; i++) expect(text).toContain(`T-${100 + i}`);
      for (let i = 0; i < 8; i++) expect(text).toContain(`order ${i} `);
      expect(text).toContain("/b/_carry/s.md");
      expect(text.trimEnd().split("\n").at(-1)).toContain("chat_recall");
    }
  });

  test("with a brain at its limit both the carry-over and the protected tail are whole; the carry-over comes first", () => {
    const key = projectKeyOf(cwd());
    fullBrain(key, false);
    withDb((db) => {
      for (let i = 0; i < 40; i++) {
        const id = send(db, `order number ${i} ${"w".repeat(1500)}`, i);
        fileRows({ db, now: () => T0 }, { ids: [id], action: "task", title: `Request number ${i} ${"t".repeat(80)}`, by: "test", force: true });
      }
    });
    write(emptySummary);
    const text = start();
    expect(text.length).toBeLessThanOrEqual(SESSION_CONTEXT_MAX_CHARS);
    expect(text.startsWith("# Carried over")).toBe(true);
    const ids = readOpenSnapshot()!.managers[SID]!.map((t) => `T-${t.id}`);
    expect(ids).toHaveLength(40);
    for (const id of ids) expect(text).toContain(id);
    for (let i = 32; i < 40; i++) expect(text).toContain(`"order number ${i} `);
    expect(text).toContain("chat_recall");
    expect(text).toContain(carryPath(key, SID));
    expect(text.endsWith([featureMapBlock(), managerIdentity(null, env), FOUNDATION].join("\n\n"))).toBe(true);
    expect(full()).toContain(`order number 39 ${"w".repeat(1500)}`);
  });
});

describe("every open item stays in view", () => {
  const section = (text: string, title: string) => text.split(`## ${title}\n`)[1]?.split("\n\n")[0];
  const seed = (requests: number, others: number, documents = 0) => withDb((db) => {
    for (let i = 0; i < requests + others + documents; i++) {
      const { id } = upsertTask(db, { project: "p", cwd: cwd(), title: `row ${i} ${"t".repeat(80)}`, source: "manager", managerId: SID, extId: `x${i}`, status: "todo" }, "t", T0 + i).task;
      if (i < requests) db.run("UPDATE tasks SET kind = 'request' WHERE id = ?", [id]);
      if (i >= requests + others) db.run("UPDATE tasks SET kind = 'research' WHERE id = ?", [id]);
    }
  });
  const loaded = (): Carry => ({
    ...carry(),
    files: Array.from({ length: 20 }, (_, i) => `/p/src/file-${i}.ts`),
    commands: Array.from({ length: 6 }, (_, i) => `bun test test/part-${i}.test.ts`),
    orders: Array.from({ length: 8 }, (_, i) => ({ at: T0 + i * MIN, text: `order ${i} ${"o".repeat(2000)}` })),
  });
  const ids = () => readOpenSnapshot()!.managers[SID]!.map((t) => `T-${t.id}`);

  test("30 open rows in a long chat: every number and every section is there", () => {
    seed(5, 25);
    write(emptySummary);
    const text = renderCarry(loaded(), CARRY_MAX, "/b/_carry/s.md", "chat_recall");
    expect(text.length).toBeLessThanOrEqual(CARRY_MAX);
    expect(section(text, "Open work: every item")).toStartWith("30 open: 30 yours. Yours: T-1, T-2,");
    for (const id of ids()) expect(section(text, "Open work: every item")).toMatch(new RegExp(`${id}\\b`));
    const titles = [...text.matchAll(/^## (.*)$/gm)].map((m) => m[1]);
    expect(titles).toEqual(["Open work: every item", "Open requests of the owner", "Other open work", "His last messages, newest first", "Files", "Check and install commands"]);
    expect(text).toContain("[todo, yours] row 0 ");
  });

  test("documents and notes are counted, never listed", () => {
    seed(1, 2, 219);
    write(emptySummary);
    const text = start();
    expect(section(text, "Open work: every item")).toBe("3 open: 3 yours. Yours: T-1, T-2, T-3; not counted: 219 documents and notes");
    expect(text).not.toContain("T-4 ");
    expect(section(text, "Other open work")!.split("\n")).toHaveLength(2);
  });

  test("little room: the list of every item stays, and a section without room says how many it left out", () => {
    seed(5, 25);
    write(emptySummary);
    const text = renderCarry(loaded(), 900, null, null);
    expect(text.length).toBeLessThanOrEqual(900);
    expect(section(text, "Open work: every item")).toStartWith("30 open: 30 yours.");
    expect(section(text, "Files")).toBe("(20 left out)");
    expect(section(text, "His last messages, newest first")).toBe("(8 left out)");
    expect([...text.matchAll(/^## /gm)]).toHaveLength(6);
  });

  test("200 rows leave room for his newest message, and the list says what it could not name", () => {
    seed(100, 100);
    write(emptySummary);
    const c = loaded();
    const text = renderCarry(c, CARRY_MAX, null, null);
    expect(text.length).toBeLessThanOrEqual(CARRY_MAX);
    expect(section(text, "His last messages, newest first")).toContain(`order 7 ${"o".repeat(100)}`);
    const rows = c.work.rows.map((r) => ({ ...r }));
    const tiny = renderCarry({ ...c, work: { rows: [...rows, ...rows, ...rows, ...rows, ...rows], counts: { ...c.work.counts!, open: 1000, manager: 1000 } } }, CARRY_MAX, null, null);
    expect(section(tiny, "Open work: every item")).toMatch(/\(\d+ more not listed\)$/);
    expect(section(tiny, "His last messages, newest first")).toContain(`order 7 ${"o".repeat(100)}`);
  });

  test("turns are grouped, yours first; an old snapshot lists the numbers without them", () => {
    const c: Carry = { ...carry(), work: { rows: [{ id: 3, turn: "working" }, { id: 1, turn: "manager" }, { id: 4, turn: "owner" }, { id: 2, turn: "manager" }], counts: { open: 6, working: 1, manager: 4, owner: 1, until: 0, undecided: 0, material: 0 } } };
    expect(section(renderCarry(c, CARRY_MAX, null, null), "Open work: every item")).toBe("6 open: 1 working, 4 yours, 1 waits on the owner. Yours: T-1, T-2. Working: T-3. Waits on the owner: T-4 (2 more not listed)");
    mkdirSync(dirname(openSnapshotPath()), { recursive: true });
    writeFileSync(openSnapshotPath(), JSON.stringify({ v: 1, managers: { [SID]: [{ id: 7, title: "an older request", status: "todo", priority: 2 }] }, projects: {} }));
    write(emptySummary);
    const text = start();
    expect(section(text, "Open work: every item")).toBe("1 open: T-7");
    expect(text).not.toContain("undefined");
  });

  test("with no open row there is no such section", () => {
    write(said("paint it", 1));
    const text = start();
    expect(text).toContain('"paint it"');
    expect(text).not.toContain("Open work:");
  });

  test("a long title with a line break and a key is one masked line", () => {
    withDb((db) => void upsertTask(db, { project: "p", cwd: cwd(), title: `first\nsecond password=hunter2hunter2 ${"l".repeat(500)}`, source: "manager", managerId: SID, extId: "x", status: "todo" }, "t", T0));
    write(emptySummary);
    const text = start();
    expect(section(text, "Other open work")).toMatch(/^- T-1 \[todo, yours\] first second .*$/);
    expect(text).not.toContain("hunter2hunter2");
  });
});

test("with a brain full of pinned notes all 6 running helpers are listed", async () => {
  const at = new Date().toISOString();
  await mutateGlobal((b) => {
    for (const [i, t] of TOPICS.entries()) addTo(b, `the ${t} ${`always${i} `.repeat(20)}`, { by: "owner" }, at, true, true, "dashboard");
  });
  fullBrain(projectKeyOf(cwd()), true);
  for (let i = 1; i <= 6; i++) writeBeat(SID, `helper${i}`, { v: 1, ts: Date.now(), ev: "tool", type: "coder", cwd: `/w/tree-${i}` });
  write(emptySummary);
  const text = start();
  expect(text).toContain("## Owner's rules"); // the pinned notes are there, behind
  for (let i = 1; i <= 6; i++) expect(text).toContain(`- helper${i} (coder), idle 0 min, folder /w/tree-${i}`);
  expect(text.indexOf("helper6")).toBeLessThan(text.indexOf("# Project brain"));
});

describe("the whole text on disk", () => {
  const key = () => projectKeyOf(cwd());
  const startAs = (id: string, more: Record<string, string> = {}) => handleLifecycle("session-start", { ...input(), session_id: id, agent_type: "manager" }, more, {});

  test("each chat has its own file, readable by the owner only", () => {
    write(said("words of the first chat", 1));
    startAs(SID);
    write(said("words of the second chat", 1));
    startAs(OTHER);
    expect(readFileSync(carryPath(key(), SID), "utf8")).toContain("words of the first chat");
    expect(readFileSync(carryPath(key(), SID), "utf8")).not.toContain("second chat");
    expect(readFileSync(carryPath(key(), OTHER), "utf8")).not.toContain("first chat");
    expectMode(carryPath(key(), SID), 0o600);
    expectMode(dirname(carryPath(key(), SID)), 0o700);
  });

  test("an id that is no plain id never becomes a path; the text is still handed over", () => {
    for (const bad of ["../escape", "a/b", "..", "", "x.md"]) expect(() => carryPath(key(), bad)).toThrow("invalid chat id");
    write(said("keep this order", 1));
    const text = JSON.parse(startAs("../escape", env)).hookSpecificOutput.additionalContext as string;
    expect(text).toContain('"keep this order"');
    expect(text).not.toContain("The whole text is in");
    expect(existsSync(join(ctx.app, "brain", key(), "escape.md"))).toBe(false);
  });

  test("a new file removes the oldest beyond the limit and nothing else", () => {
    const dir = dirname(carryPath(key(), SID));
    mkdirSync(dir, { recursive: true });
    for (let i = 0; i < CARRY_FILES_MAX + 3; i++) {
      writeFileSync(join(dir, `old-${i}.md`), "x");
      utimesSync(join(dir, `old-${i}.md`), 1000 + i, 1000 + i);
    }
    writeFileSync(join(dir, "note.txt"), "not ours");
    write(said("a new one", 1));
    startAs(SID);
    const left = readdirSync(dir).filter((f) => f.endsWith(".md"));
    expect(left).toHaveLength(CARRY_FILES_MAX);
    expect(left).toContain(`${SID}.md`);
    for (const i of [0, 1, 2, 3]) expect(left).not.toContain(`old-${i}.md`);
    expect(existsSync(join(dir, "note.txt"))).toBe(true);
  });

  test("a plain terminal session is pointed at its transcript, not at a tool it doesn't have", () => {
    write(said("paint it", 1));
    const text = JSON.parse(startAs(SID)).hookSpecificOutput.additionalContext as string;
    const carried = text.slice(0, text.indexOf("\n\nYou are "));
    expect(carried).not.toContain("chat_recall");
    expect(carried.split("\n").at(-1)).toContain(transcript());
    expect(readFileSync(carryPath(key(), SID), "utf8")).not.toContain("chat_recall");
    expect(start()).toContain("chat_recall"); // a hosted chat has it
    expect(renderCarry(carry(), CARRY_MAX, null, null)).not.toContain("Before you say");
  });
});

describe("a broken part never costs the rest", () => {
  test("a broken tasks.db and a torn open.json: his words still come from the transcript", () => {
    mkdirSync(dirname(openSnapshotPath()), { recursive: true });
    writeFileSync(join(ctx.app, "tasks", "tasks.db"), "not a database");
    writeFileSync(openSnapshotPath(), '{"v":1,"man');
    write(said("keep the old logo", 1), emptySummary);
    expect(start()).toContain('"keep the old logo"');
  });

  test("a missing questions table costs only the questions", () => {
    withDb((db) => {
      send(db, "keep my request alive", 1);
      db.run("DROP TABLE owner_questions");
    });
    const snap = readOpenSnapshot()!;
    expect(snap.questions).toBeUndefined();
    expect(snap.orders![SID]!.map((o) => o.text)).toEqual(["keep my request alive"]);
  });

  test("an open.json from before still reads: its tasks are carried", () => {
    mkdirSync(dirname(openSnapshotPath()), { recursive: true });
    writeFileSync(openSnapshotPath(), JSON.stringify({ v: 1, managers: { [SID]: [{ id: 7, title: "an older request", status: "todo", priority: 2 }] }, projects: {} }));
    write(emptySummary);
    expect(start()).toContain("- T-7 [todo] an older request");
  });

  test("no transcript, or a brain folder that can't be written: the rest is still handed over", () => {
    withDb((db) => void send(db, "the inbox alone has this", 1));
    rmSync(transcript(), { force: true });
    mkdirSync(join(ctx.app, "brain"), { recursive: true });
    writeFileSync(join(ctx.app, "brain", projectKeyOf(cwd())), "a file where the folder should be");
    const text = start();
    expect(text).toContain("the inbox alone has this");
    expect(text).not.toContain("_carry");
    expect(text).toContain(FOUNDATION);
  });

  test("with nothing to carry, and on a plain start, there is no block and no file", () => {
    write(emptySummary);
    expect(start()).not.toContain("# Carried over");
    write(said("paint it", 1));
    expect(handleLifecycle("session-start", { ...input(), source: "startup" }, env, {})).not.toContain("# Carried over");
    expect(existsSync(carryPath(projectKeyOf(cwd()), SID))).toBe(false);
  });
});
