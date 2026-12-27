import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { buildNeeds, DISMISSED, PUT_OFF, type NeedsSources } from "../src/needs/needs.build.ts";
import { startNeeds } from "../src/needs/needs.host.ts";
import type { NeedsView } from "../src/needs/needs.types.ts";
import { openTasksDb } from "../src/tasks/tasks.db.ts";
import { toolAsks, type ToolAsk } from "../src/toolbox/toolbox.asks.ts";
import { appendEvent, readHistory } from "../src/toolbox/store.history.ts";
import { loadVersion } from "../src/toolbox/store.read.ts";
import { recordHistory } from "../src/toolbox/toolbox.history.state.ts";
import { toolProject } from "../src/toolbox/toolbox.host.checks.ts";
import { openDb } from "../src/db/db.schema.ts";
import { toolsModule } from "../src/server/tools.api.ts";
import type { ToolRow } from "../src/tools/tools.types.ts";
import { makeTool, projectDir } from "./toolbox.fixture.ts";
import { useTempHome } from "./test.home.ts";

const home = useTempHome();
const NOW = Date.parse("2026-12-27T12:00:00Z");
const SHA = "a".repeat(64);
const none: NeedsSources = { approvals: [], requests: [], browsers: [], questions: [], parked: [], chats: [], friends: [], tools: [], jobs: [], finished: [], closed: [], partial: [] };
const asked = (id: string, o: Partial<ToolAsk> = {}): ToolAsk => ({
  id, version: 2, sha256: SHA, reach: { project: "read", network: true, hosts: ["example.com"], secrets: [] }, purpose: { en: "Says words", id: "Mengucapkan kata" }, project: "shop", at: "2026-12-27T11:00:00Z", ...o,
});

describe("a tool that waits for his yes", () => {
  test("is one card for each, keyed by version and content, after friends and before jobs", () => {
    const v = buildNeeds({
      ...none, tools: [asked("one"), asked("two", { at: "2026-12-27T10:00:00Z" }), asked("three", { purpose: { en: "x".repeat(2000), id: "y".repeat(2000) } })],
      friends: [{ id: "d:1", name: "Budi", at: 3 }], jobs: [{ id: "j", runId: "r", subject: "nightly", timeout: false, managerId: null, at: 1 }],
    }, new Map(), NOW);
    expect(v.items.map((i) => i.kind)).toEqual(["friend", "tool", "tool", "tool", "job"]);
    expect(v.items[1]).toMatchObject({ key: `tool:two:2:${"a".repeat(12)}`, managerId: null, title: "Let every project use two?", canSnooze: true, tool: { id: "two", version: 2, sha256: SHA } });
    expect(v.items.find((i) => i.tool?.id === "three")!.tool!.purpose.en.length).toBeLessThan(2000);
    expect(v.count).toBe(5);
  });

  test("names a site exactly, also one that looks like a secret, without invisible or right-to-left characters", () => {
    const host = "a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6.example.com";
    const reach = { project: "read" as const, network: true, hosts: [`‮${host}​`], secrets: [] };
    expect(buildNeeds({ ...none, tools: [asked("one", { reach })] }, new Map(), NOW).items[0]!.tool!.reach.hosts).toEqual([host]);
  });

  test("may be put off but not dismissed, and no tool means no card", () => {
    expect(PUT_OFF.tool).toEqual({ later: true, dismiss: false });
    expect(buildNeeds({ ...none, tools: [asked("one")] }, new Map([[`tool:one:2:${"a".repeat(12)}`, NOW + 10]]), NOW)).toMatchObject({ count: 0, later: 1 });
    expect(buildNeeds({ ...none, tools: [asked("one", { version: 3 })] }, new Map([[`tool:one:2:${"a".repeat(12)}`, DISMISSED]]), NOW).count).toBe(1);
    expect(buildNeeds(none, new Map(), NOW).items).toEqual([]);
  });
});

/** A real tool in the store, tested by its maker and passed by another agent. */
function reviewed(id: string) {
  const cwd = projectDir(home.home);
  makeTool(id, { cwd });
  const author = readHistory(id).events[0]!.by;
  const add = (event: "tested" | "reviewed" | "approved", by: typeof author, ok: boolean) => {
    const { sha256, manifest } = loadVersion(id, 1);
    recordHistory(id, (announce) => appendEvent({ id, version: 1, event, by, project: toolProject(cwd), why: "because", sha256, reach: manifest.reach, ok }, announce));
  };
  add("tested", author, true);
  add("reviewed", { agentType: "reviewer", managerId: "m1", agentId: "judge", device: author.device }, true);
  return { refuse: () => add("approved", { agentType: "owner", managerId: "", device: author.device }, false) };
}

describe("from the store", () => {
  test("the card shows, and leaves the list as soon as he has answered, without waiting for the next tick", async () => {
    const tool = reviewed("say-it");
    const needs = startNeeds({ db: openTasksDb(join(home.home, "tasks.db")), managers: () => [], approvals: () => [], state: () => undefined, finish: { asks: () => ({ items: [], complete: true }), closed: () => [] }, emit: () => {}, log: () => {}, now: () => NOW, later: () => {} });
    const list = async () => (await needs.handlers["needs.list"]!({}, {} as never)) as NeedsView;
    const [ask] = toolAsks(() => {});
    expect((await list()).items.map((i) => i.key)).toEqual([`tool:say-it:1:${ask!.sha256.slice(0, 12)}`]);
    tool.refuse();
    expect((await list()).items).toEqual([]);
  });

  test("the page is told what is asked, then that he said no; a tool nobody reviewed asks nothing", async () => {
    makeTool("plain", { cwd: projectDir(home.home) });
    const tool = reviewed("say-it");
    const db = openDb(join(home.app, "data.db"));
    const share = async (id: string) => {
      const res = await toolsModule.read(db, new URL("http://localhost/api/tools"))!;
      return ((await res.json()) as ToolRow[]).find((r) => r.name === id)!.toolbox!.share;
    };
    expect(await share("say-it")).toMatchObject({ version: 1, sha256: loadVersion("say-it", 1).sha256, answered: false, may: loadVersion("say-it", 1).manifest.reach, purpose: loadVersion("say-it", 1).manifest.purpose });
    expect(await share("plain")).toBeUndefined();
    tool.refuse();
    expect(await share("say-it")).toMatchObject({ version: 1, answered: true });
    expect(toolAsks(() => {})).toEqual([]);
  });
});
