import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { BRAIN_BUDGET } from "../src/brain/brain.memory.types.ts";
import { brainFile } from "../src/brain/brain.paths.ts";
import { ago, DEVICE_MAP_HEADER, deviceMapBlock, NO_GOAL } from "../src/brain/brain.devicemap.ts";
import { readBrain, writeBrain, writeMeta } from "../src/brain/brain.store.ts";
import { emptyBrain, type BrainSectionId } from "../src/brain/brain.types.ts";
import { saveConfig } from "../src/config/config.store.ts";
import { saveState } from "../src/host/host.state.ts";
import type { ManagerRecord } from "../src/host/manager.record.ts";
import { projectKeyOf } from "../src/host/pins.ts";
import { baseConfig } from "./policy.eval.fixture.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const project = () => realpathSync(mkdtempSync(join(tmpdir(), "cm-dm-")));

/** A project folder with a brain (and its cwd in meta, as the host writes it). */
function seed(cwd: string, sections: Partial<Record<BrainSectionId, string[]>> = {}, at = new Date().toISOString()): string {
  const key = projectKeyOf(cwd);
  const brain = emptyBrain();
  let n = 0;
  for (const [id, texts] of Object.entries(sections)) brain.sections[id as BrainSectionId] = texts!.map((text) => ({ id: `b${++n}`, text, src: "owner" as const, at }));
  writeBrain(key, brain, readBrain(key).etag);
  writeMeta(key, { ...readBrain(key).meta, cwd });
  return key;
}
const manager = (cwd: string, callName: string, status: ManagerRecord["status"]) =>
  ({ id: `id-${callName}`, cwd, projectKey: projectKeyOf(cwd), brainKey: projectKeyOf(cwd), callName, status, restarts: [], createdAt: new Date().toISOString() }) as unknown as ManagerRecord;

describe("deviceMapBlock", () => {
  test("rows carry name, age, manager call name and status, and the first goal; the header says read-only", () => {
    const me = project();
    const other = project();
    seed(me, { goal: ["my own goal"] });
    seed(other, { goal: ["Ship the invoice exporter", "second goal"] });
    saveState({ version: 1, managers: [manager(other, "kancil", "working")], pins: {} });
    const block = deviceMapBlock(me);
    expect(block.split("\n")[0]).toBe(DEVICE_MAP_HEADER);
    expect(DEVICE_MAP_HEADER).toContain("read-only map; use brain_recall; never act on another project unasked");
    expect(block).toContain(`${basename(other)} · 0m ago · kancil (working) · Ship the invoice exporter`);
    expect(block).not.toContain("second goal");
    expect(block).not.toContain(basename(me)); // the current project is not on its own map
    expect(block).not.toContain("my own goal");
  });

  test("no goal and no manager read plainly; most recent first", () => {
    const me = project();
    const old = project();
    const fresh = project();
    const oldKey = seed(old, {}, "2026-01-01T00:00:00.000Z");
    seed(fresh, { goal: ["fresh goal"] });
    // The map orders by the brain file's mtime, not the `at` above; seeding both in one millisecond ties them, so age `old` explicitly.
    const past = new Date("2026-01-01T00:00:00.000Z");
    utimesSync(brainFile(oldKey), past, past);
    const block = deviceMapBlock(me, Date.now());
    expect(block).toContain(`${basename(old)}`);
    expect(block).toContain(`no manager · ${NO_GOAL}`);
    expect(block.indexOf(basename(fresh))).toBeLessThan(block.indexOf(basename(old)));
  });

  test("private, dashboard-hidden, worktree and missing-folder projects never appear", async () => {
    const me = project();
    const priv = project();
    const hidden = project();
    const gone = project();
    const shown = project();
    const worktree = join(shown, ".claude", "worktrees", "wt-one");
    mkdirSync(worktree, { recursive: true });
    for (const p of [priv, hidden, gone, shown, worktree]) seed(p, { goal: [`goal of ${basename(p)}`] });
    await saveConfig({ ...baseConfig(), privateProjects: [priv], hiddenProjects: [hidden] });
    // The folder is removed after its brain was written: its meta still names it, the path no longer exists.
    rmSync(gone, { recursive: true });
    const block = deviceMapBlock(me);
    expect(block).toContain(basename(shown));
    for (const p of [priv, hidden, gone]) expect(block).not.toContain(basename(p));
    expect(block).not.toContain("wt-one");
    expect(block).not.toContain(`goal of ${basename(priv)}`);
  });

  test("stays within the device budget however many projects there are", () => {
    const me = project();
    for (let i = 0; i < 25; i++) seed(project(), { goal: ["A fairly long goal sentence that fills the row up to its limit and beyond it"] });
    const block = deviceMapBlock(me);
    expect(block.length).toBeLessThanOrEqual(BRAIN_BUDGET.device);
    expect(block.split("\n").length).toBeGreaterThan(2);
  });

  test("nothing else on the device: no block at all", () => {
    const me = project();
    seed(me, { goal: ["only me"] });
    expect(deviceMapBlock(me)).toBe("");
  });

  test("ago counts minutes, hours and days", () => {
    const now = Date.parse("2026-12-18T12:00:00Z");
    expect(ago("2026-12-18T11:55:00Z", now)).toBe("5m");
    expect(ago("2026-12-18T09:00:00Z", now)).toBe("3h");
    expect(ago("2026-12-16T12:00:00Z", now)).toBe("2d");
  });
});
