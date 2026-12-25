import { describe, expect, spyOn, test } from "bun:test";
import { appendFileSync, existsSync, mkdirSync, readdirSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { openDb } from "../src/db/db.schema.ts";
import { toolsModule } from "../src/server/tools.api.ts";
import { versionDir } from "../src/toolbox/store.paths.ts";
import { appendRun, runsLog } from "../src/toolbox/toolbox.runs.ts";
import { toolProject } from "../src/toolbox/toolbox.host.checks.ts";
import { TEXT_MAX } from "../src/tools/tools.toolbox.ts";
import { toolKey, type ToolboxDetail, type ToolRow, type ToolUseReply } from "../src/tools/tools.types.ts";
import { BASE } from "./claude.fixture.ts";
import { useTempHome } from "./test.home.ts";
import { makeTool, projectDir, reachOf, recordEvent } from "./toolbox.fixture.ts";

const home = useTempHome();
const SECRET = `sk-ant-api03-${"Ab1".repeat(20)}`;

function db() {
  mkdirSync(home.app, { recursive: true });
  return openDb(join(home.app, "data.db"));
}
const get = async (d: ReturnType<typeof db>, path: string) => {
  const res = await toolsModule.read(d, new URL(`${BASE}${path}`))!;
  return { status: res.status, body: (await res.json()) as any };
};
const boxRows = async (d = db()) => ((await get(d, "/api/tools")).body as ToolRow[]).filter((r) => r.origin === "toolbox");
const detail = async (id: string, d = db()) => (await get(d, `/api/tools/toolbox?id=${id}`)).body as ToolboxDetail;

describe("toolbox tools on /api/tools", () => {
  test("no toolbox folder: no rows, no error, nothing made", async () => {
    const d = db();
    expect(await boxRows(d)).toEqual([]);
    expect((await get(d, "/api/tools/use")).status).toBe(200);
    expect((await get(d, "/api/tools/toolbox?id=nothing")).status).toBe(404);
    expect(existsSync(join(home.app, "toolbox"))).toBe(false);
  });

  test("a row says purpose, reach, state, maker and project", async () => {
    const cwd = projectDir(home.home, "shop");
    makeTool("say-it", { cwd, reach: reachOf({ project: "change", network: true, hosts: ["example.com"] }) });
    makeTool("quiet", { cwd });
    recordEvent("say-it", "tested", cwd);
    const rows = await boxRows();
    expect(rows.find((r) => r.name === "say-it")).toMatchObject({
      reach: ["changes", "sends"], does: { en: "Prints its words (say-it)" }, inputs: [],
      toolbox: { state: "tested", version: 1, live: null, madeBy: "toolsmith", bornIn: "shop", may: { project: "change", hosts: ["example.com"], secrets: [] } },
    });
    expect(rows.find((r) => r.name === "quiet")!.reach).toEqual([]);
  });

  test("an id equal to another tool's name hides neither, and their use stays apart", async () => {
    const cwd = projectDir(home.home);
    mkdirSync(join(home.claude, "skills", "tidy-up"), { recursive: true });
    writeFileSync(join(home.claude, "skills", "tidy-up", "SKILL.md"), "---\nname: tidy-up\ndescription: Tidies\n---\n");
    makeTool("tidy-up", { cwd });
    const d = db();
    d.run("INSERT INTO tool_calls (tool_use_id, message_id, session_id, ts, name) VALUES ('t1', 'm', 's1', '2026-12-20T00:00:00.000Z', 'tidy-up')");
    const project = toolProject(cwd);
    for (const [runId, agent] of [["r1", "coder"], ["r2", undefined]] as const) {
      const line = { runId, id: "tidy-up", version: 1, at: "2026-12-21T00:00:00.000Z" };
      appendRun({ ...line, phase: "start", verb: "run", project, ...(agent ? { agentId: "a", agentType: agent } : {}) });
      appendRun({ ...line, phase: "end", ok: true, exitCode: 0, ms: 5 });
    }
    const rows = ((await get(d, "/api/tools")).body as ToolRow[]).filter((r) => r.name === "tidy-up");
    expect(rows.map(toolKey).sort()).toEqual(["tidy-up", "toolbox/tidy-up"]);
    const use = ((await get(d, "/api/tools/use")).body as ToolUseReply).tools;
    expect(use.find((u) => u.name === "tidy-up")!.total).toBe(1);
    const own = use.find((u) => u.name === "toolbox/tidy-up")!;
    expect(own.total).toBe(2);
    expect(own.byAgent).toEqual([{ name: "coder", n: 1 }, { name: "main", n: 1 }]);
    expect(own.byProject).toEqual([{ name: "project", n: 2 }]);
  });

  test("a changed file and a damaged history give a row with its problem, the rest stay", async () => {
    const cwd = projectDir(home.home);
    makeTool("edited", { cwd });
    makeTool("garbled", { cwd });
    makeTool("fine", { cwd });
    writeFileSync(join(versionDir("edited", 1), "main.ts"), "console.log('other');\n");
    appendFileSync(join(home.app, "toolbox", "garbled", "history.jsonl"), "{not json\n");
    const problems = Object.fromEntries((await boxRows()).map((r) => [r.name, r.toolbox!.problem]));
    expect(problems).toEqual({ edited: "changed", garbled: "changed", fine: undefined });
    const view = await detail("edited");
    expect(view.versions[0]!.problem).toBe("changed");
    expect(view.versions[0]!.files.find((f) => f.path === "main.ts")!.text).toContain("other");
  });

  test("links in the store are not followed", async () => {
    const cwd = projectDir(home.home);
    makeTool("linked", { cwd });
    const outside = join(home.home, "outside.txt");
    writeFileSync(outside, "outside-marker");
    symlinkSync(outside, join(versionDir("linked", 1), "extra.ts"));
    expect((await boxRows())[0]!.toolbox!.problem).toBe("changed");
    expect(JSON.stringify(await detail("linked"))).not.toContain("outside-marker");
    renameSync(join(home.app, "toolbox", "linked"), join(home.home, "moved"));
    symlinkSync(join(home.home, "moved"), join(home.app, "toolbox", "linked"));
    expect((await boxRows())[0]!.toolbox!.problem).toBe("unreadable");
    expect((await detail("linked")).versions).toEqual([]);
  });

  test("a runs record that is a link is not read, and the detail says so", async () => {
    makeTool("ran", { cwd: projectDir(home.home) });
    writeFileSync(join(home.home, "elsewhere.jsonl"), `${JSON.stringify({ at: "x", runId: "r", phase: "start", id: "ran", version: 1 })}\n`);
    symlinkSync(join(home.home, "elsewhere.jsonl"), runsLog());
    expect(await detail("ran")).toMatchObject({ runs: [], runsFailed: true });
  });

  test("a bad id is refused before any path is built", async () => {
    const d = db();
    for (const id of ["..%2Fx", "UPPER", "a", ""]) expect((await get(d, `/api/tools/toolbox?id=${id}`)).status).toBe(400);
  });

  test("detail: files masked and cut, cases, history and the last 20 runs; reading writes nothing", async () => {
    const cwd = projectDir(home.home);
    makeTool("long", { cwd, code: `const word = "x";\n${"// filler line\n".repeat(4000)}` });
    const project = toolProject(cwd);
    for (let i = 0; i < 25; i++) appendRun({ at: `2026-12-21T00:00:${String(i).padStart(2, "0")}.000Z`, runId: `r${i}`, phase: "start", verb: "run", id: "long", version: 1, project });
    appendRun({ at: "2026-12-21T00:01:00.000Z", runId: "r24", phase: "end", id: "long", version: 1, ok: false, refused: `no, because ${SECRET}` });
    const before = readdirSync(home.app, { recursive: true }).sort();
    const view = await detail("long");
    const main = view.versions[0]!.files.find((f) => f.path === "main.ts")!;
    expect([main.cut, main.text.length]).toEqual([true, TEXT_MAX]);
    expect(view.versions[0]!.cases).toEqual([{ args: ["hi"], exit: 0, stdout: ["hi"] }]);
    expect(view.history).toMatchObject([{ event: "created", who: "toolsmith", why: "seen twice", project: "project" }]);
    expect(view.runs).toHaveLength(20);
    expect(view.runs[0]).toMatchObject({ ok: false, agent: "main" });
    expect(view.runs[0]!.refused).not.toContain(SECRET);
    expect(readdirSync(home.app, { recursive: true }).sort().filter((p) => !String(p).startsWith("data.db"))).toEqual(before.filter((p) => !String(p).startsWith("data.db")));
  });

  test("a run's interruption, stop and left processes reach the detail", async () => {
    const cwd = projectDir(home.home);
    makeTool("stopped", { cwd });
    const ends = [{ interrupted: true as const }, { refused: "stopped", ran: true as const }, { survivors: 2 }];
    ends.forEach((end, i) => {
      const line = { runId: `r${i}`, id: "stopped", version: 1, at: `2026-12-21T00:00:0${i}.000Z` };
      appendRun({ ...line, phase: "start", verb: "run" });
      appendRun({ ...line, phase: "end", ok: false, ...end });
    });
    const [left, ran, cut] = (await detail("stopped")).runs;
    expect(cut).toMatchObject({ interrupted: true });
    expect(ran).toMatchObject({ refused: "stopped", ran: true });
    expect(left).toMatchObject({ survivors: 2 });
  });

  test("a damaged tool is logged once, not at every page load", async () => {
    makeTool("noisy-one", { cwd: projectDir(home.home) });
    writeFileSync(join(versionDir("noisy-one", 1), "main.ts"), "console.log('other');\n");
    const d = db();
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      await boxRows(d);
      const first = warn.mock.calls.length;
      expect(first).toBeGreaterThan(0);
      await boxRows(d);
      await detail("noisy-one", d);
      expect(warn.mock.calls.length).toBe(first);
    } finally {
      warn.mockRestore();
    }
  });

  test("a secret put into a tool's file is masked", async () => {
    makeTool("leaky", { cwd: projectDir(home.home) });
    writeFileSync(join(versionDir("leaky", 1), "main.ts"), `const key = "${SECRET}";\n`);
    expect(JSON.stringify(await detail("leaky"))).not.toContain(SECRET);
  });
});
