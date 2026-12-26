import { describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { lessonsCommand } from "../src/commands/lessons.command.ts";
import { projectKeyOf } from "../src/host/pins.ts";
import { criticRecordPath, noteLook, parseReport, readCriticRecord } from "../src/lessons/critic.record.ts";
import { criticTrack } from "../src/lessons/critic.summary.ts";
import { lessonsPicked } from "../src/lessons/lessons.inject.ts";
import { lessonsTick } from "../src/lessons/lessons.learn.ts";
import { folderOfKey } from "../src/lessons/lessons.shared.ts";
import { foldSpawnsAll } from "../src/lessons/lessons.spawn.ts";
import { addOwnerLesson, prune, readLessons, withoutProjectName, writeLessons } from "../src/lessons/lessons.store.ts";
import { type Lesson, SHARED_KEY } from "../src/lessons/lessons.types.ts";
import { stashBrief } from "../src/roles/spawn.brief.ts";
import { spawnContext, spawnLogPath } from "../src/roles/spawn.context.ts";
import { openDb } from "../src/db/db.schema.ts";
import { CriticPanels } from "../src/web/components/agent.critic.panel.tsx";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
const NOW = Date.now();
const DAY = 24 * 3600_000;
const iso = (ms: number) => new Date(ms).toISOString();

const lesson = (o: Partial<Lesson> = {}): Lesson => ({
  id: "l1", role: "critic", kind: "owner", text: "Check the empty state", dedupe: "critic|owner|check the empty state", hits: 1,
  firstAt: iso(NOW), lastAt: iso(NOW), src: [{ type: "owner", ref: "owner" }], injected: 0, pinned: true, ...o,
});

/** A project folder under the temp HOME and its lessons key. */
function project(name: string): { dir: string; key: string } {
  const dir = join(ctx.home, "work", name);
  mkdirSync(join(dir, ".git"), { recursive: true });
  return { dir, key: projectKeyOf(dir).toLowerCase() };
}

function cli(...args: string[]): string {
  const out: string[] = [];
  const log = console.log;
  console.log = (s: string) => void out.push(s);
  try {
    lessonsCommand.run(args);
  } finally {
    console.log = log;
  }
  return out.join("\n");
}

describe("shared critic lessons", () => {
  test("added in one project, listed and removed from another; other roles stay in their project", () => {
    const a = project("alpha"), b = project("beta");
    cli("add", "--role", "critic", "Check the empty state", "--project", a.dir);
    cli("add", "--role", "coder", "Only in alpha", "--project", a.dir);
    expect(readLessons(a.key)!.items.map((l) => l.role)).toEqual(["coder"]);
    expect(cli("list", "--role", "critic", "--project", b.dir)).toContain("Check the empty state");
    expect(cli("list", "--role", "coder", "--project", b.dir)).not.toContain("Only in alpha");
    cli("rm", readLessons(SHARED_KEY)!.items[0]!.id, "--project", b.dir);
    expect(readLessons(SHARED_KEY)!.items).toEqual([]);
  });

  test("the project's name is replaced, whole words only", () => {
    expect(withoutProjectName("In the My-App page, my app and MY_APP differ from my-apps", "my-app")).toBe("In the project page, the project and the project differ from my-apps");
    const p = project("shop-web");
    cli("add", "--role", "critic", "Shop web headers must align", "--project", p.dir);
    expect(readLessons(SHARED_KEY)!.items[0]!.text).toBe("the project headers must align");
  });

  test("--from: a repeat adds a hit and each is counted; another role or value is a usage error", () => {
    const p = project("alpha");
    cli("add", "--role", "critic", "--from", "miss", "Check long names", "--project", p.dir);
    cli("add", "--role", "critic", "--from", "miss", "Check long names", "--project", p.dir);
    cli("add", "--role", "critic", "--from", "false-alarm", "Do not flag the logo", "--project", p.dir);
    expect(readLessons(SHARED_KEY)!.items.map((l) => [l.hits, l.from]).sort()).toEqual([[1, "false-alarm"], [2, "miss"]]);
    expect(readCriticRecord().map((l) => ("signal" in l ? l.signal : null))).toEqual(["miss", "miss", "false-alarm"]);
    expect(() => cli("add", "--role", "coder", "--from", "miss", "x", "--project", p.dir)).toThrow("--role critic only");
    expect(() => cli("add", "--role", "critic", "--from", "nope", "x", "--project", p.dir)).toThrow("miss or false-alarm");
  });

  test("the tick moves project lessons once, without the project name, and the same text only once", () => {
    const a = project("shop-web"), b = project("beta");
    expect(folderOfKey(a.key)?.toLowerCase().endsWith(join("work", "shop-web"))).toBe(true);
    writeLessons(a.key, { v: 1, cursor: { track: 0 }, items: [lesson({ id: "a1", text: "shop-web tables overflow", dedupe: "critic|owner|shop-web tables overflow" }), lesson({ id: "c1", role: "coder", dedupe: "coder|owner|x" })] });
    writeLessons(b.key, { v: 1, cursor: { track: 0 }, items: [lesson({ id: "b1", text: "beta tables overflow", dedupe: "critic|owner|beta tables overflow" })] });
    lessonsTick(() => {});
    const once = readFileSync(join(ctx.home, ".claude-manager", "lessons", "_shared.json"), "utf8");
    expect(readLessons(SHARED_KEY)!.items.map((l) => l.text)).toEqual(["the project tables overflow"]);
    expect(readLessons(a.key)!.items.map((l) => l.id)).toEqual(["c1"]);
    expect(readLessons(b.key)!.items).toEqual([]);
    // stopped half way: the project file still has it
    writeLessons(a.key, { v: 1, cursor: { track: 0 }, items: [lesson({ id: "a1", text: "shop-web tables overflow" })] });
    lessonsTick(() => {});
    expect(readFileSync(join(ctx.home, ".claude-manager", "lessons", "_shared.json"), "utf8")).toBe(once);
  });

  test("8 lessons and 1,600 characters for the critic, best match first, shared and unmoved read together; 3 and 400 for others", () => {
    const p = project("alpha");
    for (let i = 0; i < 9; i++) addOwnerLesson(p.key, "critic", `Rule number ${i} ${"x".repeat(40)}`);
    addOwnerLesson(p.key, "critic", "Dialog buttons must align");
    for (let i = 0; i < 6; i++) addOwnerLesson(p.key, "coder", `Coder rule ${i} ${"y".repeat(150)}`);
    writeLessons(p.key, { ...readLessons(p.key)!, items: [...readLessons(p.key)!.items, lesson({ id: "old", text: "Unmoved one", hits: 5, dedupe: "critic|owner|unmoved one" })] });
    const spawn = (role: string, id: string) => spawnContext({ session_id: "s1", agent_id: id, agent_type: role, cwd: p.dir }, { CLAUDE_MANAGER_HOST_SESSION: "m1" }, "ID");
    const picked = lessonsPicked({ v: 1, cursor: { track: 0 }, items: readLessons(SHARED_KEY)!.items }, "critic", "review the dialog buttons", 1600);
    expect(picked.ids).toHaveLength(8);
    expect(picked.text.split("\n")[1]).toBe("- Dialog buttons must align");
    const critic = spawn("critic", "agent-critic-1");
    expect(critic.match(/^- /gm)).toHaveLength(8);
    expect(critic).toContain("Unmoved one");
    const coder = spawn("coder", "agent-coder-1");
    expect(coder.match(/^- /gm)!.length).toBeLessThanOrEqual(3);
    expect(coder.slice("ID\n".length).length).toBeLessThanOrEqual(400);
    stashBrief({ tool_name: "Agent", session_id: "s1", tool_input: { prompt: "review the dialog buttons", subagent_type: "critic" } }, { CLAUDE_MANAGER_HOST_SESSION: "m1" });
    spawn("critic", "agent-critic-2");
    const lines = readFileSync(spawnLogPath(), "utf8").trim().split("\n").map((l) => JSON.parse(l));
    // ids are logged only when there is a brief to match, and never for another role
    expect(lines.map((l) => l.matchedIds?.length)).toEqual([undefined, undefined, 1]);
  });

  test("an old never-matched lesson drops out after 10 spawns and is listed with why; a matched one stays", () => {
    const old = iso(NOW - 91 * DAY);
    writeLessons(SHARED_KEY, { v: 1, cursor: { track: 0 }, items: [lesson({ id: "never", firstAt: old, text: "Never matched", dedupe: "n" }), lesson({ id: "hit", firstAt: old, text: "Matched one", dedupe: "h" })] });
    foldSpawnsAll(Array.from({ length: 10 }, (_, i) => ({ at: iso(NOW - 1000 + i), project: "p", role: "critic", lessonIds: ["never", "hit"], matchedIds: ["hit"] })));
    lessonsTick(() => {});
    const items = readLessons(SHARED_KEY)!.items;
    expect(items.map((l) => [l.id, l.dropped])).toEqual([["hit", undefined], ["never", "unmatched"]]);
    const out = cli("list", "--role", "critic", "--project", project("alpha").dir);
    expect(out).toContain("Dropped (no longer given to the critic):\nnever  no task ever matched it  Never matched");
    expect(lessonsPicked(readLessons(SHARED_KEY), "critic", "x", 1600).ids).toEqual(["hit"]);
  });

  test("passed over counts too, and young lessons stay; at most 40 active and 20 dropped", () => {
    const old = iso(NOW - 91 * DAY);
    expect(prune([lesson({ firstAt: old, passed: 10 })], NOW)[0]!.dropped).toBe("unmatched");
    expect(prune([lesson({ passed: 30, injected: 30 })], NOW)[0]!.droppedAt).toBeUndefined();
    const many = prune(Array.from({ length: 70 }, (_, i) => lesson({ id: `x${i}`, dedupe: `d${i}` })), NOW);
    expect(many.filter((l) => !l.droppedAt)).toHaveLength(40);
    expect(many.filter((l) => l.dropped === "full")).toHaveLength(20);
  });
});

describe("the critic's record", () => {
  test("verdict and findings are read from the report", () => {
    const report = "STATUS: DONE: looked\nSEND BACK\nAsked: met\n[blocking] a: b\n- [should] c\n[small] d";
    expect(parseReport(report)).toEqual({ verdict: "SEND BACK", blocking: 1, should: 1, small: 1 });
    expect(parseReport("STATUS: DONE: ok\n**PASS WITH POINTS**\n").verdict).toBe("PASS WITH POINTS");
    expect(parseReport("STATUS: DONE: PASS, nothing to add").verdict).toBe("PASS");
    expect(parseReport("STATUS: BLOCKED: no pictures").verdict).toBeNull();
  });

  test("one line per critic stop, none for another role, and the page's counts", () => {
    noteLook("coder", "a1", "STATUS: DONE\nPASS");
    noteLook("critic", "a2", "STATUS: DONE\nSEND BACK\n[blocking] x", new Date(NOW - 40 * DAY));
    noteLook("critic", "a2", "STATUS: DONE\nPASS");
    noteLook("critic", "a3", "STATUS: BLOCKED: no pictures");
    expect(readCriticRecord()).toHaveLength(3);
    expect(readFileSync(criticRecordPath(), "utf8")).not.toContain("pictures");
    addOwnerLesson("p", "critic", "Check dates", new Date(NOW), { from: "miss" });
    mkdirSync(dirname(criticRecordPath()), { recursive: true });
    writeFileSync(join(dirname(criticRecordPath()), basename(criticRecordPath())), "torn\n", { flag: "a" });
    const db = openDb(join(ctx.home, "t.db"));
    const track = criticTrack(db, NOW);
    db.close();
    expect(track).toMatchObject({ looks: 3, sentBack: 1, passed: 1, points: 1, tokens: 0, since: iso(NOW - 40 * DAY) });
    expect(track.recent).toMatchObject({ looks: 2, sentBack: 0, points: 0 });
    expect(track.lessons.map((l) => [l.text, l.source])).toEqual([["Check dates", "miss"]]);
  });

  test("the panel shows the numbers and lessons, or says there is no look yet", () => {
    const zero = { looks: 0, sentBack: 0, passed: 0, points: 0, falseAlarms: 0, misses: 0, tokens: 0 };
    const empty = renderToStaticMarkup(<CriticPanels record={{ ...zero, recent: zero, since: null, lessons: [] }} />);
    expect(empty).toContain("No looks yet. It is called before finished visible work is reported.");
    expect(empty).not.toContain("<table");
    const full = renderToStaticMarkup(<CriticPanels record={{ ...zero, looks: 7, tokens: 46000, recent: { ...zero, looks: 2 }, since: iso(NOW), lessons: [{ id: "a", text: "Check dates", source: "false-alarm", at: iso(NOW) }] }} />);
    for (const s of ["Track record", "Last 30 days", "All time", "Sent back", "46,000", "What it has learned", "Check dates", "False alarm"]) expect(full).toContain(s);
    expect(full).not.toContain("No looks yet");
  });
});
