import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { annotate } from "../src/brain/brain.context.ts";
import { contradictions } from "../src/brain/brain.contradict.ts";
import { brainWarnings } from "../src/brain/brain.health.ts";
import { hygieneOf } from "../src/brain/brain.hygiene.ts";
import { summaryFor } from "../src/brain/brain.inject.ts";
import { readGlobal, touchNotes } from "../src/brain/brain.global.store.ts";
import { addNote, listNotes, searchNotes, searchPage } from "../src/brain/brain.memory.ts";
import { brainTools } from "../src/mcp/mcp.brain.ts";
import { applyOps } from "../src/brain/brain.ops.ts";
import { brainDir } from "../src/brain/brain.paths.ts";
import { blobHash, buildRefs, splitRefArgs, staleIds } from "../src/brain/brain.refs.ts";
import { parseBrain, renderBrain } from "../src/brain/brain.render.ts";
import { scoreOf } from "../src/brain/brain.score.ts";
import { defaultMeta, readBrain, readHistory, undo, writeBrain, writeMeta } from "../src/brain/brain.store.ts";
import { emptyBrain, type BrainView } from "../src/brain/brain.types.ts";
import { AGENT_CLI, agentCli } from "../src/policy/policy.cli.command.ts";
import { openSnapshotPath } from "../src/tasks/tasks.open.ts";
import { writeRecord } from "../src/verify/verify.store.ts";
import type { ReportRecord } from "../src/verify/verify.types.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const KEY = "smart-proj";
const T0 = "2026-12-01T00:00:00.000Z";
const owner = { source: "owner" as const, now: T0 };

/** A project dir with src/a.ts, registered as the brain's cwd. */
function project(): string {
  const cwd = mkdtempSync(join(tmpdir(), "cm-smart-"));
  mkdirSync(join(cwd, "src"));
  writeFileSync(join(cwd, "src/a.ts"), "export const a = 1;\n");
  writeMeta(KEY, { ...defaultMeta(), cwd });
  return cwd;
}
const mgr = "manager:abc12345" as const;

describe("meta tokens", () => {
  test("by, ver and refs round-trip through brain.md", () => {
    const refs = [{ p: "src/a.ts", h: "0123456789ab" }, { p: "commit:abcdef1", h: "" }];
    const b = applyOps(emptyBrain(), [{ op: "add", section: "state", text: "uses a.ts", by: "role:coder", ver: true, refs }], owner).brain;
    const item = b.sections.state[0]!;
    expect(item).toMatchObject({ by: "role:coder", ver: true, refs });
    expect(parseBrain(renderBrain(b))).toEqual(b);
    expect(renderBrain(b)).toContain("by:role:coder ver:y ref:src/a.ts@0123456789ab ref:commit:abcdef1@");
  });

  test("ver:y only for the owner or a resolved record id", () => {
    const m = { source: "update" as const, session: "abc12345", now: T0 };
    const ver = (op: object, o: { source: "owner" | "update"; session?: string; now: string } = m) => applyOps(emptyBrain(), [{ op: "add", section: "state", text: "x", ver: true, ...op } as never], o).brain.sections.state[0]!.ver;
    expect(ver({})).toBeUndefined();
    expect(ver({ rid: "not-a-rid" })).toBeUndefined();
    expect(ver({ rid: "r-1a2b3c4d" })).toBe(true);
    expect(ver({}, owner)).toBe(true);
  });

  test("a bad ref or by is rejected, not written", () => {
    const r = applyOps(emptyBrain(), [{ op: "add", section: "state", text: "x", refs: [{ p: "a b", h: "" }] }, { op: "add", section: "state", text: "y", by: "a b" }], owner);
    expect(r.rejected).toHaveLength(2);
  });
});

describe("refs", () => {
  test("hash equals git's blob id; refs come from text paths and --ref, at most 3 args", async () => {
    const cwd = project();
    const git = Bun.spawnSync(["git", "hash-object", "src/a.ts"], { cwd }).stdout.toString().trim();
    expect(git.startsWith(blobHash(Buffer.from("export const a = 1;\n")))).toBe(true);
    writeFileSync(join(cwd, "b.md"), "doc\n");
    const refs = buildRefs(cwd, "see src/a.ts and nothing/missing.ts for details", ["b.md"]);
    expect(refs.map((r) => r.p)).toEqual(["b.md", "src/a.ts"]);
    expect(() => buildRefs(cwd, "x", ["../outside.txt"])).toThrow(/not a file inside/);
    expect(splitRefArgs(["role:coder", "src/a.ts"])).toEqual({ by: "role:coder", refs: ["src/a.ts"] });
    expect(() => splitRefArgs(["a", "b", "c", "d"])).toThrow(/at most 3/);
    rmSync(cwd, { recursive: true, force: true });
  });

  test("a changed file marks the note stale; hashing waits for a new mtime", async () => {
    const cwd = project();
    const r = await addNote({ scope: "project", text: "a.ts exports the constant", actor: mgr, key: KEY, cwd, refs: ["src/a.ts"], by: "model:opus" });
    expect(r.item.refs?.[0]?.p).toBe("src/a.ts");
    expect(listNotes({ scope: "project", key: KEY })[0]!.source.by).toBe(mgr);
    const view = readBrain(KEY);
    expect(summaryFor(view, { source: "startup", path: "p", global: null })).not.toContain("(stale?)");
    expect(staleIds(cwd, KEY, view.sections.conventions).size).toBe(0);
    writeFileSync(join(cwd, "src/a.ts"), "export const a = 2; // changed\n");
    expect([...staleIds(cwd, KEY, view.sections.conventions)]).toEqual([view.sections.conventions[0]!.id]);
    const s = summaryFor(view, { source: "startup", path: "p", global: null });
    expect(s).toContain("a.ts exports the constant (unverified) (stale?)");
    expect(await Bun.file(join(brainDir(KEY), "refs.cache.json")).text()).toContain("src/a.ts");
    const orphan = JSON.parse(await Bun.file(join(brainDir(KEY), "refs.cache.json")).text());
    writeFileSync(join(brainDir(KEY), "refs.cache.json"), JSON.stringify({ ...orphan, "gone/old.ts": { m: 1, h: "x" } }));
    staleIds(cwd, KEY, view.sections.conventions);
    expect(await Bun.file(join(brainDir(KEY), "refs.cache.json")).text()).not.toContain("gone/old.ts");
    rmSync(cwd, { recursive: true, force: true });
  });
});

describe("hygiene", () => {
  test("a note stale 14 days is archived, searchable and undoable; owner notes stay", async () => {
    const cwd = project();
    await addNote({ scope: "project", text: "a.ts holds the constant", actor: mgr, key: KEY, cwd, refs: ["src/a.ts"] });
    await addNote({ scope: "project", text: "owner says a.ts is sacred", actor: "owner", key: KEY, cwd, refs: ["src/a.ts"] });
    writeFileSync(join(cwd, "src/a.ts"), "export const a = 3; // changed\n");
    const day = 86_400_000;
    const t0 = Date.parse("2026-12-01T00:00:00Z");
    expect(await hygieneOf(KEY, t0)).toEqual({ archived: 0, merged: 0, closed: 0 });
    expect(await hygieneOf(KEY, t0 + 13 * day)).toEqual({ archived: 0, merged: 0, closed: 0 });
    expect(await hygieneOf(KEY, t0 + 15 * day, true)).toEqual({ archived: 1, merged: 0, closed: 0 });
    expect(listNotes({ scope: "project", key: KEY })).toHaveLength(2); // dry run wrote nothing
    expect(await hygieneOf(KEY, t0 + 15 * day)).toEqual({ archived: 1, merged: 0, closed: 0 });
    const left = listNotes({ scope: "project", key: KEY });
    expect(left.map((n) => n.text)).toEqual(["owner says a.ts is sacred"]);
    const hit = (await searchNotes("holds the constant", { key: KEY })).find((n) => n.archived);
    expect(hit?.text).toContain("holds the constant");
    const ts = new Date(t0 + 15 * day).toISOString();
    const line = readHistory(KEY, 1)[0]!;
    expect(line).toMatchObject({ ts, source: "brain-update", session: "hygiene", trigger: "hygiene" });
    undo(KEY, ts);
    expect(listNotes({ scope: "project", key: KEY })).toHaveLength(2);
    rmSync(cwd, { recursive: true, force: true });
  });

  test("a later copy of a note with the same refs merges into the older one", async () => {
    const cwd = project();
    const refs = [{ p: "src/a.ts", h: blobHash(Buffer.from("export const a = 1;\n")) }];
    const b = emptyBrain();
    b.seq = 3;
    b.sections.conventions = [
      { id: "b1", text: "Run the tests with bun test before pushing", src: "update", at: T0, refs },
      { id: "b2", text: "Run the tests with bun test before pushing today", src: "update", at: T0, refs },
      { id: "b3", text: "Run the tests with bun test before pushing", src: "update", at: T0 }, // other refs: kept
    ];
    writeBrain(KEY, b, readBrain(KEY).etag);
    expect(await hygieneOf(KEY, Date.parse(T0))).toEqual({ archived: 0, merged: 1, closed: 0 });
    expect(readBrain(KEY).sections.conventions.map((i) => i.id)).toEqual(["b1", "b3"]);
    rmSync(cwd, { recursive: true, force: true });
  });

  test("an open-task note is marked done once every task it names is closed; undo puts it back", async () => {
    const b = emptyBrain();
    b.seq = 5;
    b.sections.tasks = [
      { id: "b1", text: "Finish T-10 and T-11", src: "update", at: T0 }, // T-11 still open: kept
      { id: "b2", text: "Ship T-10", src: "update", at: T0 }, // all closed: done
      { id: "b3", text: "Owner asked for T-12", src: "owner", at: T0 }, // the owner's: done is allowed
      { id: "b4", text: "Pinned T-12 follow-up", src: "update", at: T0, pinned: true }, // pinned: kept
      { id: "b5", text: "Write the docs", src: "update", at: T0 }, // no T-ref: kept
    ];
    writeBrain(KEY, b, readBrain(KEY).etag);
    expect(await hygieneOf(KEY, Date.parse(T0))).toEqual({ archived: 0, merged: 0, closed: 0 }); // no snapshot: nothing proves a task closed
    mkdirSync(dirname(openSnapshotPath()), { recursive: true });
    writeFileSync(openSnapshotPath(), JSON.stringify({ v: 1, managers: {}, projects: { p: [{ id: 11, title: "x", status: "open", priority: "normal" }] } }));
    expect(await hygieneOf(KEY, Date.parse(T0), true)).toEqual({ archived: 0, merged: 0, closed: 2 });
    expect(readBrain(KEY).sections.tasks).toHaveLength(5); // dry run wrote nothing
    expect(await hygieneOf(KEY, Date.parse(T0))).toEqual({ archived: 0, merged: 0, closed: 2 });
    expect(readBrain(KEY).sections.tasks.map((i) => i.id)).toEqual(["b1", "b4", "b5"]);
    const line = readHistory(KEY, 1)[0]!;
    expect(line).toMatchObject({ session: "hygiene", trigger: "hygiene" });
    undo(KEY, line.ts);
    expect(readBrain(KEY).sections.tasks.map((i) => i.id).sort()).toEqual(["b1", "b2", "b3", "b4", "b5"]);
    rmSync(openSnapshotPath(), { force: true });
  });
});

describe("on-demand lookups", () => {
  test("search returns the best 10 by default, at most 30, and counts the rest; MCP rows are slim", async () => {
    const now = new Date(T0);
    for (let i = 1; i <= 35; i++) await addNote({ scope: "global", text: `alpha rule ${i}`, actor: "owner", now });
    const top = readGlobal().brain.items.find((n) => n.text === "alpha rule 35")!.id;
    for (let i = 0; i < 5; i++) await touchNotes([top], null, T0); // most used ranks first
    const page = await searchPage("alpha", { scope: "global" }, now);
    expect(page.notes).toHaveLength(10);
    expect(page.more).toBe(25);
    expect(page.notes[0]!.text).toBe("alpha rule 35");
    expect(await searchPage("alpha", { scope: "global", limit: 99 }, now)).toMatchObject({ more: 5 });
    const cwd = project();
    const by = Object.fromEntries(brainTools({ managerId: "abc12345", project: cwd }).map((t) => [t.name, t]));
    const list = JSON.parse((await by.brain_list!.handler({ scope: "global", limit: 2 })).content[0]!.text);
    expect(list.more).toBe("+33 more");
    expect(list.notes).toHaveLength(2);
    expect(Object.keys(list.notes[0]).sort()).toEqual(["id", "scope", "text"]);
    const hits = JSON.parse((await by.brain_search!.handler({ query: "alpha rule", scope: "global" })).content[0]!.text);
    expect(hits).toMatchObject({ more: "+25 more" });
    expect(hits.notes).toHaveLength(10);
    rmSync(cwd, { recursive: true, force: true });
  });
});

describe("guards", () => {
  test("an owner-written copy is never merged, and a run that removes nothing writes no history", async () => {
    const cwd = project();
    const b = emptyBrain();
    b.seq = 2;
    b.sections.conventions = [
      { id: "b1", text: "Run the tests with bun test before pushing", src: "update", at: T0 },
      { id: "b2", text: "Run the tests with bun test before pushing", src: "owner", at: T0 },
    ];
    writeBrain(KEY, b, readBrain(KEY).etag);
    const before = readHistory(KEY, 100).length;
    expect(await hygieneOf(KEY, Date.parse(T0))).toEqual({ archived: 0, merged: 0, closed: 0 });
    expect(readBrain(KEY).sections.conventions.map((i) => i.id)).toEqual(["b1", "b2"]);
    expect(readHistory(KEY, 100)).toHaveLength(before);
    rmSync(cwd, { recursive: true, force: true });
  });

  test("ver:y from a record id needs a record that exists and is resolved", async () => {
    const cwd = project();
    const rec = (rid: string, resolved?: ReportRecord["resolved"]) => writeRecord({ v: 1, rid, key: "731dc1fb-0922-4035-b3c2-9260ed6af2e1", ...(resolved ? { resolved } : {}) } as unknown as ReportRecord);
    rec("r-aaaaaaa1");
    rec("r-aaaaaaa2", { how: "diff", at: T0, ref: "x" });
    const add = (text: string, rid: string) => addNote({ scope: "project", text, actor: mgr, key: KEY, cwd, rid }).then((r) => r.item.ver);
    expect(await add("first claim about alpha", "r-zzzzzzzz")).toBeUndefined();
    expect(await add("second claim about beta", "r-aaaaaaa1")).toBeUndefined();
    expect(await add("third claim about gamma", "r-aaaaaaa2")).toBe(true);
    rmSync(cwd, { recursive: true, force: true });
  });
});

describe("contradictions and doctor", () => {
  test("same section, high overlap, different numbers: a pair; other sections and plain duplicates are not", () => {
    const a = { id: "b1", text: "The dev server runs on port 3000", section: "conventions" };
    const b = { id: "b2", text: "The dev server runs on port 4000", section: "conventions" };
    expect(contradictions([a, b])).toEqual([["b1", "b2"]]);
    expect(contradictions([a, { ...b, section: "state" }])).toEqual([]);
    expect(contradictions([a, { ...a, id: "b9" }])).toEqual([]);
    expect(contradictions([a, { id: "b3", text: "Billing exports invoices nightly", section: "conventions" }])).toEqual([]);
  });

  test("session start carries one contradiction line", () => {
    const b = applyOps(emptyBrain(), [{ op: "add", section: "conventions", text: "The dev server runs on port 3000" }, { op: "add", section: "conventions", text: "The dev server runs on port 4000" }], owner).brain;
    const s = summaryFor(b, { source: "startup", path: "p", global: null, now: Date.parse(T0) }); // inject now: on the real clock T0 items turn stale after 120d
    expect(s.match(/may contradict/g)).toHaveLength(1);
    expect(s).toContain("Notes b1 and b2 may contradict each other");
  });

  test("doctor warns on contradictions, pinned overflow and more than 10 stale notes", () => {
    const cwd = project();
    const old = { p: "src/a.ts", h: "000000000000" };
    const items = Array.from({ length: 11 }, (_, i) => ({ id: `b${i + 1}`, text: `note ${i}`, src: "update" as const, at: T0, refs: [old] }));
    const pins = Array.from({ length: 6 }, (_, i) => ({ id: `b${i + 20}`, text: `pinned ${i} ${"x".repeat(280)}`, src: "owner" as const, at: T0, pinned: true }));
    const clash = [{ id: "b40", text: "port is 3000 for dev", src: "owner" as const, at: T0 }, { id: "b41", text: "port is 4000 for dev", src: "owner" as const, at: T0 }];
    const view = { ...emptyBrain(), key: KEY, cwd, etag: "e", updatedAt: null, meta: defaultMeta() } as BrainView;
    view.sections.state = items;
    view.sections.risks = pins;
    view.sections.conventions = clash;
    const w = brainWarnings(view);
    expect(w.some((x) => /pinned notes take \d+ of 1600/.test(x))).toBe(true);
    expect(w.some((x) => /11 notes rest on files that changed/.test(x))).toBe(true);
    expect(w.some((x) => x.includes("b40 vs b41"))).toBe(true);
    expect(brainWarnings({ ...view, sections: { ...view.sections, state: items.slice(0, 10), risks: [], conventions: [] } })).toEqual([]);
    rmSync(cwd, { recursive: true, force: true });
  });
});

describe("relevance and injection size", () => {
  test("a note sharing words with the checkpoint's tasks outranks an equal one", async () => {
    const cwd = project();
    const b = applyOps(emptyBrain(), [{ op: "add", section: "state", text: "invoice export writes csv files" }, { op: "add", section: "state", text: "weather widget draws svg icons" }], { source: "update", session: "abc12345", now: T0 }).brain;
    writeBrain(KEY, b, readBrain(KEY).etag);
    writeFileSync(join(brainDir(KEY), "_checkpoint.json"), JSON.stringify({ v: 1, openTasks: ["fix the invoice export bug"], refs: [] }));
    const notes = annotate(listNotes({ scope: "project", key: KEY }), { key: KEY, cwd });
    const [inv, wx] = notes;
    expect(inv!.rel).toBeGreaterThan(0);
    expect(wx!.rel).toBeUndefined();
    expect(scoreOf(inv!, Date.parse(T0))).toBeGreaterThan(scoreOf(wx!, Date.parse(T0)));
    rmSync(cwd, { recursive: true, force: true });
  });

  test("the budget still holds: a full brain injects within the same caps, and owner notes grow by nothing", () => {
    const ops = Array.from({ length: 14 }, (_, i) => ({ op: "add" as const, section: "conventions" as const, text: `convention ${i} ${"word ".repeat(12 + i)}distinct${i * 7}` }));
    const owned = applyOps(emptyBrain(), ops, owner).brain;
    const models = applyOps(emptyBrain(), ops, { source: "update", session: "abc12345", now: T0 }).brain;
    // The archive line names the CLI: `claude-manager` on PATH, else the binary's absolute path under the (temp) HOME,
    // whose length depends on the machine (CI has no claude-manager on PATH). Measure it as the short name.
    const size = (b: typeof owned) => summaryFor(b, { source: "startup", path: "p", global: null, now: Date.parse(T0) }).replaceAll(agentCli(), AGENT_CLI).length;
    expect(summaryFor(owned, { source: "startup", path: "p", global: null })).not.toMatch(/unverified|stale/);
    // Sizes of the same brain measured on the commit before this change (owner 1647, manager 1743): the longer tag is paid for inside the same budget.
    expect(size(owned)).toBeLessThanOrEqual(1647);
    expect(size(models)).toBeLessThanOrEqual(1743);
  });
});
