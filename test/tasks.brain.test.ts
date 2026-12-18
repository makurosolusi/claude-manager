import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readBrain, writeBrain } from "../src/brain/brain.store.ts";
import { emptyBrain, type BrainItem } from "../src/brain/brain.types.ts";
import { isContinuation } from "../src/tasks/tasks.brain.ts";
import { startTasks } from "../src/tasks/tasks.host.ts";
import { listTasks, upsertTask } from "../src/tasks/tasks.store.ts";
import { fakeReg, MID } from "./tasks.fixture.ts";

const dirs: string[] = [];
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

const KEY = "-tmp-g1brain"; // test-only
const AT = "2026-12-18T10:00:00.000Z";
const HEAD = `Queued (owner 2026-12-18): ${"the redirect for example.com gets https://. ".repeat(4)}Small;`; // a split note's first piece: long
const item = (id: string, text: string, o: Partial<BrainItem> = {}): BrainItem => ({ id, text, src: "owner", at: AT, session: "s1", ...o });

function setup(items: BrainItem[]) {
  const d = mkdtempSync(join(tmpdir(), "tasks-brain-"));
  dirs.push(d);
  const b = emptyBrain();
  b.seq = 800;
  b.sections.tasks = items;
  writeBrain(KEY, b, readBrain(KEY).etag);
  const reg = fakeReg([{ id: MID, cwd: "/tmp/g1brain", projectKey: KEY, brainKey: KEY, transcriptPath: null }]);
  const t = startTasks({ reg, log: () => undefined, budgetPaused: () => false, dbPath: join(d, "tasks.db"), everyMs: 3_600_000 });
  t.dispose();
  return { ...t, db: t.db! };
}

describe("isContinuation", () => {
  const head = item("b701", HEAD);
  test("the cont marker is enough", () => {
    expect(isContinuation(item("b702", "Do it after the release.", { cont: "b701" }), [head])).toBe(true);
  });
  test("legacy: next id, same time and session, lowercase start", () => {
    expect(isContinuation(item("b702", "do it after the release."), [head, item("b702", "do it after the release.")])).toBe(true);
  });
  test("legacy check applies only to items written before the marker existed", () => {
    const late = "2026-12-20T10:00:00.000Z";
    expect(isContinuation(item("b702", "do it after the release.", { at: late }), [item("b701", HEAD, { at: late })])).toBe(false);
    expect(isContinuation(item("b702", "do it after the release.", { at: late, cont: "b701" }), [])).toBe(true);
  });
  test("legacy checks that say no: capital start, other session, other time, a gap in ids", () => {
    const all = [head];
    expect(isContinuation(item("b702", "Do it after the release."), all)).toBe(false);
    expect(isContinuation(item("b702", "do it", { session: "s2" }), all)).toBe(false);
    expect(isContinuation(item("b702", "do it", { at: "2026-12-18T10:00:01.000Z" }), all)).toBe(false);
    expect(isContinuation(item("b703", "do it"), all)).toBe(false);
    // Two short items added in one put are two tasks, not a split note.
    expect(isContinuation(item("b702", "rotate the signing key"), [item("b701", "ship the release notes")])).toBe(false);
    expect(isContinuation(head, all)).toBe(false);
  });
});

describe("syncBrain with split notes", () => {
  test("a b702-like continuation gets no card; the note's first piece and a plain item do", async () => {
    const s = setup([item("b701", HEAD), item("b702", "do it after the release.", { cont: "b701" }),
      item("b710", "rotate the signing key", { at: "2026-12-18T11:00:00.000Z" })]);
    await s.tick();
    expect(listTasks(s.db, {}).items.map((t) => [t.extId, t.status]).sort()).toEqual([["b701", "backlog"], ["b710", "backlog"]]);
  });

  test("an old card made from a continuation (T-337-like, no cont marker) is cancelled, others stay open", async () => {
    const s = setup([item("b701", HEAD), item("b702", "do it after the release."),
      item("b710", "rotate the signing key", { at: "2026-12-18T11:00:00.000Z" })]);
    for (const ext of ["b702", "b710"]) upsertTask(s.db, { project: KEY, cwd: "/tmp/g1brain", scope: KEY, title: ext, source: "brain", extId: ext, status: "backlog" }, "brain", 1);
    await s.tick();
    const byExt = new Map(listTasks(s.db, {}).items.map((t) => [t.extId, t.status]));
    expect(byExt.get("b702")).toBe("cancelled");
    expect(byExt.get("b710")).toBe("backlog");
    expect(byExt.get("b701")).toBe("backlog");
  });

  test("a continuation's card that someone started is never cancelled", async () => {
    const s = setup([item("b701", HEAD), item("b702", "do it after the release.", { cont: "b701" }), item("b703", "ship the notes", { cont: "b701" })]);
    for (const [ext, status] of [["b702", "in_progress"], ["b703", "review"]] as const) {
      upsertTask(s.db, { project: KEY, cwd: "/tmp/g1brain", scope: KEY, title: ext, source: "brain", extId: ext, status }, "brain", 1);
    }
    await s.tick();
    const byExt = new Map(listTasks(s.db, {}).items.map((t) => [t.extId, t.status]));
    expect([byExt.get("b702"), byExt.get("b703")]).toEqual(["in_progress", "review"]);
  });
});
