import { describe, expect, test } from "bun:test";
import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { readBrain, writeBrain, writeMeta } from "../src/brain/brain.store.ts";
import { emptyBrain, type BrainSectionId } from "../src/brain/brain.types.ts";
import { readUsage } from "../src/brain/brain.global.store.ts";
import { saveConfig } from "../src/config/config.store.ts";
import { saveState } from "../src/host/host.state.ts";
import type { ManagerRecord } from "../src/host/manager.record.ts";
import { projectKeyOf } from "../src/host/pins.ts";
import { RECALL_LIMIT_MAX, RECALL_NOTICE, recallTools } from "../src/mcp/mcp.recall.ts";
import { baseConfig } from "./policy.eval.fixture.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const project = () => realpathSync(mkdtempSync(join(tmpdir(), "cm-rc-")));

function seed(cwd: string, sections: Partial<Record<BrainSectionId, string[]>>): string {
  const key = projectKeyOf(cwd);
  const brain = emptyBrain();
  let n = 0;
  for (const [id, texts] of Object.entries(sections)) brain.sections[id as BrainSectionId] = texts!.map((text) => ({ id: `b${++n}`, text, src: "owner" as const, at: "2026-12-01T00:00:00.000Z", ver: true }));
  writeBrain(key, brain, readBrain(key).etag);
  writeMeta(key, { ...readBrain(key).meta, cwd });
  return key;
}
const recall = async (cwd: string, args: Record<string, unknown>) => {
  const r = await recallTools({ project: cwd })[0]!.handler(args);
  return { error: !!r.isError, text: r.content[0]!.text };
};

describe("brain_recall", () => {
  test("finds another project's notes by short name or manager call name, with provenance and the notice", async () => {
    const me = project();
    const other = project();
    seed(me, { decisions: ["own secretword note"] });
    const key = seed(other, { decisions: ["use the secretword cache"], goal: ["unrelated"] });
    const rec = { id: "m9", cwd: other, projectKey: key, brainKey: key, callName: "kancil", status: "working", restarts: [], createdAt: "2026-12-01T00:00:00.000Z" } as unknown as ManagerRecord;
    saveState({ version: 1, managers: [rec], pins: {} });
    for (const project of [basename(other), "kancil", undefined]) {
      const r = await recall(me, { query: "secretword", ...(project ? { project } : {}) });
      expect(r.error).toBe(false);
      const out = JSON.parse(r.text);
      expect(out.notice).toBe(RECALL_NOTICE);
      expect(out.hits).toEqual([{ project: expect.stringContaining(basename(other)), id: "b1", section: "decisions", text: "use the secretword cache", at: "2026-12-01T00:00:00.000Z", by: "owner", verified: true }]);
    }
    expect(readUsage(key)).toEqual({}); // reading is never a use
  });

  test("a private or dashboard-hidden project never answers, with or without naming it", async () => {
    const me = project();
    const priv = project();
    const hidden = project();
    seed(priv, { decisions: ["private needle"] });
    seed(hidden, { decisions: ["hidden needle"] });
    await saveConfig({ ...baseConfig(), privateProjects: [priv], hiddenProjects: [hidden] });
    expect(JSON.parse((await recall(me, { query: "needle" })).text).hits).toEqual([]);
    for (const p of [priv, hidden]) {
      const r = await recall(me, { query: "needle", project: basename(p) });
      expect(r.error).toBe(true);
      expect(r.text).not.toContain("needle");
    }
  });

  test("the current project is an error that points at brain_search", async () => {
    const me = project();
    seed(me, { decisions: ["own needle"] });
    const r = await recall(me, { query: "needle", project: basename(me) });
    expect(r.error).toBe(true);
    expect(r.text).toContain("brain_search");
    expect(JSON.parse((await recall(me, { query: "needle" })).text).hits).toEqual([]);
  });

  test("limit is capped, an empty query is an error", async () => {
    const me = project();
    const other = project();
    seed(other, { decisions: Array.from({ length: RECALL_LIMIT_MAX + 5 }, (_, i) => `needle ${i}`) });
    expect(JSON.parse((await recall(me, { query: "needle", limit: 500 })).text).hits).toHaveLength(RECALL_LIMIT_MAX);
    expect(JSON.parse((await recall(me, { query: "needle", limit: 2 })).text).hits).toHaveLength(2);
    expect((await recall(me, { query: "  " })).error).toBe(true);
  });
});
