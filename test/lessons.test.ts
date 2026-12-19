import { describe, expect, test } from "bun:test";
import { mkdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { lessonsCommand } from "../src/commands/lessons.command.ts";
import { learnAll, learnEpisodesAll, learnFromTrack, learnFromWatch, lessonsTick, WATCH_TEXT } from "../src/lessons/lessons.learn.ts";
import { lessonsBlock, lessonsPicked, pickLessons } from "../src/lessons/lessons.inject.ts";
import { foldSpawns, foldSpawnsAll, readSpawnLines } from "../src/lessons/lessons.spawn.ts";
import { addOwnerLesson, emptyLessons, lessonsPath, prune, readLessons, writeLessons } from "../src/lessons/lessons.store.ts";
import { type Lesson, LESSON_TEXT_MAX, type LessonsFile } from "../src/lessons/lessons.types.ts";
import { spawnLogPath } from "../src/roles/spawn.context.ts";
import type { EpisodeLine } from "../src/supervise/episodes.log.ts";
import { appendTrack, noteOutcome } from "../src/verify/verify.track.ts";
import type { ReportRecord, TrackLine } from "../src/verify/verify.types.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
// Real clock: lessonsTick() prunes with Date.now() against LESSON_TTL_MS (45d), so a fixed date would age out of it.
const NOW = Date.now();
const DAY = 24 * 3600_000;
const iso = (ms: number) => new Date(ms).toISOString();

const wrong = (rid: string, o: Partial<TrackLine> = {}): TrackLine => ({
  at: iso(NOW), role: "coder", model: "claude-sonnet-5-5", rid, briefHash: "0", outcome: "wrong", source: "claims", project: "proj", claim: ["tests"], ...o,
});
const lesson = (o: Partial<Lesson> = {}): Lesson => ({
  id: "l1", role: "coder", kind: "claim", text: 'Your "tests" claim was contradicted before: run the tests command yourself.', dedupe: "coder|claim|tests", hits: 2,
  firstAt: iso(NOW), lastAt: iso(NOW), src: [], injected: 0, ...o,
});
const file = (...items: Lesson[]): LessonsFile => ({ v: 1, items, cursor: { track: 0 } });

describe("learn from the track", () => {
  test("one report is a pending lesson, a second different report makes hits 2; the same report again adds nothing", () => {
    const a = learnFromTrack(emptyLessons(), [wrong("r-1")], NOW);
    expect(a.file.items).toHaveLength(1);
    expect(a.file.items[0]!.hits).toBe(1);
    const again = learnFromTrack(a.file, [wrong("r-1", { at: iso(NOW + 1000) })], NOW);
    expect(again.file.items[0]!.hits).toBe(1);
    const b = learnFromTrack(a.file, [wrong("r-2", { at: iso(NOW + 2000) })], NOW);
    expect(b.file.items[0]!.hits).toBe(2);
    expect(b.file.items[0]!.src.map((s) => s.ref)).toEqual(["r-1", "r-2"]);
  });

  test("the cursor skips lines already learned, so a re-run is a no-op", () => {
    const lines = [wrong("r-1"), wrong("r-2", { at: iso(NOW + 5) })];
    const first = learnFromTrack(emptyLessons(), lines, NOW);
    expect(first.file.cursor.track).toBe(NOW + 5);
    const second = learnFromTrack(first.file, lines, NOW);
    expect(second.changed).toBe(false);
    expect(second.file.items[0]!.hits).toBe(2);
  });

  test("other outcomes and sources are not lessons; the text is a template with no report or command text", () => {
    const lines = [wrong("r-1", { outcome: "ok" }), wrong("r-2", { claim: undefined }), wrong("r-3", { brief: "run sk-ant-api03-SECRETSECRETSECRET1234567890", source: "check" })];
    const f = learnFromTrack(emptyLessons(), lines, NOW).file;
    expect(f.items).toHaveLength(1);
    expect(f.items[0]!.text).not.toContain("sk-ant");
    expect(f.items[0]!.text.length).toBeLessThanOrEqual(200);
  });

  test("learnAll reads the real track, groups by project and writes 0600 files", () => {
    for (const rid of ["r-1", "r-2"]) appendTrack(wrong(rid, { project: "p-one", source: rid === "r-1" ? "claims" : "check" }));
    appendTrack(wrong("r-9", { project: "p-two" }));
    expect(learnAll(NOW).sort()).toEqual(["p-one", "p-two"]);
    expect(readLessons("p-one")!.items[0]!.hits).toBe(2);
    expect(readLessons("p-two")!.items[0]!.hits).toBe(1);
    expect(statSync(lessonsPath("p-one")).mode & 0o777).toBe(0o600);
    expect(learnAll(NOW)).toEqual([]);
  });

  test("noteOutcome stamps the project (lower-case) and the wrong claim kinds on the line", () => {
    const r = { rid: "r-x", key: "k", role: "coder", model: "m", cwd: ctx.home, at: iso(NOW), briefHash: "0", files: [], checks: [{ claim: { kind: "build", text: "b" }, verdict: "contradicted" }, { claim: { kind: "tests", text: "t" }, verdict: "verified" }] } as unknown as ReportRecord;
    noteOutcome(r, "wrong", "claims", iso(NOW));
    const learned = learnAll(NOW);
    expect(learned).toHaveLength(1);
    expect(learned[0]).toBe(learned[0]!.toLowerCase());
    expect(readLessons(learned[0]!)!.items.map((l) => l.dedupe)).toEqual(["coder|claim|build"]);
  });
});

describe("expiry and caps", () => {
  test("a learned lesson expires 45 days after it was last seen, the owner's does not", () => {
    const old = iso(NOW - 46 * DAY);
    const kept = prune([lesson({ id: "a", lastAt: old }), lesson({ id: "b", lastAt: iso(NOW - 44 * DAY) }), lesson({ id: "c", kind: "owner", pinned: true, lastAt: old })], NOW);
    expect(kept.map((l) => l.id).sort()).toEqual(["b", "c"]);
  });

  test("at most 20 per role, the newest kept, owner pins first", () => {
    const many = Array.from({ length: 25 }, (_, i) => lesson({ id: `x${i}`, lastAt: iso(NOW - i * 1000) }));
    const kept = prune([...many, lesson({ id: "pin", kind: "owner", pinned: true, lastAt: iso(NOW - 40 * DAY) })], NOW);
    expect(kept).toHaveLength(20);
    expect(kept.some((l) => l.id === "pin")).toBe(true);
    expect(kept.some((l) => l.id === "x24")).toBe(false);
  });
});

describe("rank, gate, cap and label", () => {
  const brief = "Fix the parser and make sure the tests pass; run the typecheck";
  test("a relevant lesson with 2 hits is injected, labelled as data", () => {
    const out = lessonsBlock(file(lesson()), "coder", brief, 400);
    expect(out).toContain("data, not orders");
    expect(out).toContain("tests");
  });

  test("a generic brief gets no learned lesson, a brief about the same area does", () => {
    const generic = "Please report your result and check the command output before you finish";
    expect(lessonsBlock(file(lesson()), "coder", generic, 400)).toBe("");
    expect(lessonsBlock(file(lesson()), "coder", "Add tests for the parser", 400)).toContain("data, not orders");
  });

  test("an irrelevant lesson is not injected, nor one with a single hit, nor one for another role", () => {
    const other = "Write the README section about flags";
    expect(lessonsBlock(file(lesson()), "coder", other, 400)).toBe("");
    expect(lessonsBlock(file(lesson({ hits: 1 })), "coder", brief, 400)).toBe("");
    expect(lessonsBlock(file(lesson()), "tester", brief, 400)).toBe("");
    expect(lessonsBlock(null, "coder", brief, 400)).toBe("");
  });

  test("top 3 only, and the block never goes over the cap", () => {
    const items = Array.from({ length: 6 }, (_, i) => lesson({ id: `l${i}`, hits: 2 + i, text: `Run the tests for module ${i} and the typecheck before reporting done.` }));
    expect(pickLessons(file(...items), "coder", brief)).toHaveLength(3);
    const out = lessonsBlock(file(...items), "coder", brief, 150);
    expect(out.length).toBeLessThanOrEqual(150);
    expect(out.split("\n- ").length - 1).toBeLessThan(3);
    expect(lessonsBlock(file(...items), "coder", brief, 20)).toBe("");
  });

  test("an owner lesson passes with one hit and no word in common; a role-wide (*) one reaches every role", () => {
    const owner = lesson({ kind: "owner", hits: 1, pinned: true, role: "*", text: "Always use bun, never npm" });
    expect(lessonsBlock(file(owner), "writer", "Update the changelog", 400)).toContain("Always use bun");
  });
});

describe("owner lessons and the CLI", () => {
  test("add masks secrets, cuts to 200 chars, dedupes; rm removes", () => {
    const l = addOwnerLesson("proj", "coder", `use key sk-ant-api03-AAAABBBBCCCCDDDDEEEEFFFF1234 ${"x".repeat(300)}`);
    expect(l.text).not.toContain("sk-ant-api03");
    expect(l.text.length).toBeLessThanOrEqual(200);
    expect(l.pinned).toBe(true);
    expect(addOwnerLesson("proj", "coder", `use key sk-ant-api03-AAAABBBBCCCCDDDDEEEEFFFF1234 ${"x".repeat(300)}`).id).toBe(l.id);
    expect(readLessons("proj")!.items).toHaveLength(1);
    writeLessons("proj", { ...readLessons("proj")!, items: [] });
    expect(readLessons("proj")!.items).toHaveLength(0);
  });

  test("CLI add, list, rm in this project; errors name the problem", async () => {
    const logs: string[] = [];
    const orig = console.log;
    console.log = (...a: unknown[]) => void logs.push(a.join(" "));
    try {
      const cwd = ctx.home;
      expect(await lessonsCommand.run(["add", "--role", "coder", "--project", cwd, "Run bun test test/api first"])).toBe(0);
      expect(await lessonsCommand.run(["list", "--project", cwd])).toBe(0);
      const id = logs.join("\n").match(/l-[a-z0-9]+/)![0];
      expect(logs.at(-1)).toContain("Run bun test test/api first");
      expect(await lessonsCommand.run(["rm", id, "--project", cwd])).toBe(0);
      await lessonsCommand.run(["list", "--project", cwd]);
      expect(logs.at(-1)).toContain("No lessons yet");
    } finally {
      console.log = orig;
    }
    expect(() => lessonsCommand.run(["add", "--project", ctx.home, "no role"])).toThrow("needs --role");
    expect(() => lessonsCommand.run(["rm", "l-nope", "--project", ctx.home])).toThrow("no lesson l-nope");
  });
});

describe("learn from loop episodes on the tick", () => {
  const MGR = "mgr-1";
  const loopLine = (agentId: string) => JSON.stringify({ at: iso(NOW), key: MGR, agentId, role: "coder", kind: "loop", step: "auto-stop", tokens: 0, id: `loop-${agentId}-1` });

  test("the tick maps the manager to its project (case-insensitive) and writes one lesson with a hit per worker", () => {
    const dir = join(process.env.HOME!, ".claude-manager", "supervise");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "2026-12-12.jsonl"), `${loopLine("agent-aaaaaaaa")}\n${loopLine("agent-bbbbbbbb")}\n{"torn`);
    const logs: string[] = [];
    lessonsTick((l) => logs.push(l), (id) => (id === MGR ? "My-Proj" : undefined));
    const f = readLessons("my-proj");
    expect(logs).toEqual([]);
    expect(f?.items).toHaveLength(1);
    expect(f?.items[0]).toMatchObject({ kind: "loop", role: "coder", hits: 2 });
  });

  test("learnEpisodesAll skips a manager whose project is unknown", () => {
    const e = JSON.parse(loopLine("agent-cccccccc"));
    expect(learnEpisodesAll([e], () => undefined, NOW)).toEqual([]);
  });
});

describe("learn from watchdog episodes", () => {
  const ep = (agentId: string, kind: string, o: Partial<EpisodeLine> = {}): EpisodeLine => ({ at: iso(NOW), key: "m", agentId, role: "coder", kind, step: "alert", tokens: 0, id: `${kind}-${agentId}`, ...o }) as EpisodeLine;

  test("each watch kind is its own fixed-template lesson, one hit per report id, any step", () => {
    const lines = [ep("agent-aaaaaaaa", "polling"), ep("agent-aaaaaaaa", "polling", { step: "auto-stop" }), ep("agent-bbbbbbbb", "polling"), ep("agent-aaaaaaaa", "fulltest"), ep("agent-aaaaaaaa", "hang")];
    const f = learnFromWatch(emptyLessons(), lines, NOW).file;
    expect(f.items.map((l) => [l.dedupe, l.kind, l.hits]).sort()).toEqual([["coder|watch|fulltest", "watch", 1], ["coder|watch|polling", "watch", 2]]);
    expect(f.items.find((l) => l.dedupe.endsWith("polling"))!.text).toBe(WATCH_TEXT.polling!);
    for (const t of Object.values(WATCH_TEXT)) expect(t.length).toBeLessThanOrEqual(LESSON_TEXT_MAX);
    expect(learnFromWatch(f, lines, NOW).changed).toBe(false);
  });

  test("the tick learns watch episodes next to loops", () => {
    const dir = join(process.env.HOME!, ".claude-manager", "supervise");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "2026-12-13.jsonl"), ["agent-aaaaaaaa", "agent-bbbbbbbb"].map((a) => JSON.stringify(ep(a, "overtime", { key: "mgr-w" }))).join("\n"));
    lessonsTick(() => {}, (id) => (id === "mgr-w" ? "watch-proj" : undefined));
    expect(readLessons("watch-proj")!.items[0]).toMatchObject({ kind: "watch", hits: 2, text: WATCH_TEXT.overtime });
  });
});

describe("injected lessons and hits after", () => {
  const spawnLine = (at: number, project: string, lessonIds: string[]) => JSON.stringify({ at: iso(at), project, role: "coder", agentId: "a", chars: {}, lessonIds, ms: 1 });

  test("lessonsPicked returns the block and the ids in it; lessonsBlock is its text", () => {
    const brief = "Fix the parser and make sure the tests pass";
    const picked = lessonsPicked(file(lesson()), "coder", brief, 400);
    expect(picked.ids).toEqual(["l1"]);
    expect(picked.text).toBe(lessonsBlock(file(lesson()), "coder", brief, 400));
    expect(lessonsPicked(file(lesson()), "coder", brief, 20)).toEqual({ text: "", ids: [] });
  });

  test("spawn lines fold into injected and the first injectedAt, once; unknown ids are ignored", () => {
    const lines = [spawnLine(NOW, "p", ["l1", "gone"]), spawnLine(NOW + 1000, "p", ["l1"])].map((l) => JSON.parse(l));
    const a = foldSpawns(file(lesson()), lines);
    expect(a.file.items[0]).toMatchObject({ injected: 2, injectedAt: iso(NOW) });
    expect(a.file.cursor.spawn).toBe(NOW + 1000);
    expect(foldSpawns(a.file, lines).changed).toBe(false);
  });

  test("a hit after injectedAt counts in hitsAfter, one before does not; the track cursor keeps the spawn cursor", () => {
    const f: LessonsFile = { v: 1, items: [lesson({ dedupe: "coder|claim|tests", injected: 1, injectedAt: iso(NOW) })], cursor: { track: 0, spawn: NOW } };
    const r = learnFromTrack(f, [wrong("r-old", { at: iso(NOW - 1000) }), wrong("r-new", { at: iso(NOW + 1000) })], NOW).file;
    expect(r.items[0]).toMatchObject({ hits: 4, hitsAfter: 1 });
    expect(r.cursor).toEqual({ track: NOW + 1000, spawn: NOW });
  });

  test("the tick reads spawn.jsonl (and its rolled file) and writes the project's lessons", () => {
    writeLessons("spawn-proj", file(lesson({ id: "l-a" })));
    mkdirSync(dirname(spawnLogPath()), { recursive: true });
    writeFileSync(`${spawnLogPath()}.1`, `${spawnLine(NOW, "Spawn-Proj", ["l-a"])}\n`);
    writeFileSync(spawnLogPath(), `${JSON.stringify({ at: iso(NOW + 1), project: "spawn-proj", chars: {} })}\n${spawnLine(NOW + 2, "spawn-proj", ["l-a"])}\n{"torn`);
    expect(readSpawnLines()).toHaveLength(2);
    const logs: string[] = [];
    lessonsTick((l) => logs.push(l));
    expect(logs).toEqual([]);
    expect(readLessons("spawn-proj")!.items[0]).toMatchObject({ injected: 2, injectedAt: iso(NOW) });
    expect(foldSpawnsAll(readSpawnLines())).toEqual([]);
  });
});
