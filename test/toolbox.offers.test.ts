import { afterEach, beforeEach, expect, setSystemTime, test } from "bun:test";
import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { writeDashboardKey } from "../src/telegram/telegram.dashkey.ts";
import { offersFile, toolOffer } from "../src/toolbox/offer.ts";
import { appendEvent, readHistory } from "../src/toolbox/store.history.ts";
import { loadVersion } from "../src/toolbox/store.read.ts";
import type { EventName, HistoryEvent } from "../src/toolbox/store.types.ts";
import { historyStatePath, recordHistory } from "../src/toolbox/toolbox.history.state.ts";
import { toolProject } from "../src/toolbox/toolbox.host.checks.ts";
import { toolboxHost } from "../src/toolbox/toolbox.host.ts";
import { refreshOffers } from "../src/toolbox/toolbox.offers.ts";
import { appendRun } from "../src/toolbox/toolbox.runs.ts";
import { useTempHome } from "./test.home.ts";
import { makeTool, manifestOf, permit, projectDir, reachOf, type ToolSpec } from "./toolbox.fixture.ts";

const ctx = useTempHome();
const open = { onClose: () => {} };
let a = "";
let b = "";
let logged: string[] = [];
let host: ReturnType<typeof newHost> | undefined;
const log = (line: string) => void logged.push(line);
const newHost = (sweepMs?: { first: number; every: number }) => toolboxHost({
  log, sweepMs, run: async () => ({ kind: "ran", exitCode: 0, stdout: "hi", stderr: "", truncated: false, timedOut: false, ms: 1, survivors: [] }),
});

beforeEach(() => {
  a = projectDir(ctx.home, "alpha");
  b = projectDir(ctx.home, "beta");
  logged = [];
});
afterEach(() => {
  host?.dispose();
  host = undefined;
  setSystemTime();
});

/** An event about one version, recorded from the project of `cwd`. */
function record(id: string, event: EventName, cwd = a, over: Partial<HistoryEvent> = {}): void {
  const { version, sha256, reach } = readHistory(id).events.findLast((e) => e.event === "created" && e.version === (over.version ?? e.version))!;
  const by = { agentType: "reviewer", managerId: "m1", agentId: "rev", device: "d" };
  recordHistory(id, (announce) => appendEvent({ id, version, event, by, project: toolProject(cwd), why: "a test", sha256, reach, ...over }, announce));
}
function reviewed(id: string, spec: ToolSpec, from = spec.cwd): void {
  makeTool(id, spec);
  record(id, "tested", from);
  record(id, "reviewed", from);
}
const list = () => (existsSync(offersFile()) ? JSON.parse(readFileSync(offersFile(), "utf8")) : []);
const refreshed = () => {
  refreshOffers(log);
  return list();
};
const offered = () => refreshed().map((o: { id: string; version: number }) => `${o.id} v${o.version}`);

test("only reviewed tools are offered, with what the reader needs, in a private file", () => {
  makeTool("draft", { cwd: a });
  reviewed("good", { cwd: a });
  writeFileSync(offersFile(), "[]", { mode: 0o644 });
  expect(refreshed()).toEqual([{ id: "good", version: 1, purpose: "Prints its words (good)", usedBy: [], project: toolProject(a) }]);
  expect(statSync(offersFile()).mode & 0o777).toBe(0o600);
  expect(toolOffer(a, "coder")).toEndWith("good v1: Prints its words (good)");
  expect(logged).toEqual([]);
});

test("the newest reviewed version is offered, not a draft after it", () => {
  reviewed("good", { cwd: a });
  reviewed("good", { cwd: a, code: "2;\n" });
  makeTool("good", { cwd: a, code: "3;\n" });
  expect(offered()).toEqual(["good v2"]);
});

test("archived, sent back, changed, damaged and secret-needing tools are not offered", () => {
  for (const id of ["gone", "back", "changed", "files", "keeps"]) reviewed(id, { cwd: a });
  reviewed("secret", { cwd: a, reach: reachOf({ secrets: ["MAIL_KEY"] }) });
  record("gone", "archived");
  record("back", "reviewed", a, { ok: false });
  appendFileSync(join(ctx.app, "toolbox", "changed", "history.jsonl"), "\n");
  appendFileSync(join(ctx.app, "toolbox", "files", "versions", "1", "main.ts"), "// more\n");
  expect(offered()).toEqual(["keeps v1"]);
  expect(logged).toEqual([expect.stringContaining("tool files is not offered")]);
});

test("the owner's no also holds back the version before it, until a later one is reviewed", () => {
  const owner = { by: { agentType: "owner", managerId: "", device: "d" } };
  reviewed("good", { cwd: a });
  makeTool("good", { cwd: a, code: "2;\n" });
  record("good", "approved", a, { ...owner, version: 2, ok: false });
  expect(offered()).toEqual([]);
  reviewed("good", { cwd: a, code: "3;\n" });
  expect(offered()).toEqual(["good v3"]);
  record("good", "approved", a, { ...owner, version: 3, ok: false });
  expect(offered()).toEqual([]);
});

/** What the host itself says when a worker runs that version there. */
async function runs(id: string, version: number, cwd: string): Promise<boolean> {
  host ??= newHost();
  const argv = ["run", id, "--version", String(version), "--"];
  const { sha256, manifest } = loadVersion(id, version);
  permit(argv, cwd, { version, sha256, reach: manifest.reach });
  return !("refused" in await host.handlers["tools.run"]({ argv, cwd }, open));
}

test("a tool is offered where it was made and runs, not where it was judged from", async () => {
  reviewed("good", { cwd: a }, b);
  refreshOffers(log);
  expect([toolOffer(a, "coder"), await runs("good", 1, a)]).toEqual([expect.stringContaining("good v1"), true]);
  expect([toolOffer(b, "coder"), await runs("good", 1, b)]).toEqual(["", false]);
});

test("when two projects made versions of one tool, each is offered its own", async () => {
  reviewed("good", { cwd: a });
  reviewed("good", { cwd: b, code: "2;\n" });
  refreshOffers(log);
  expect(toolOffer(a, "coder")).toContain("good v1:");
  expect(toolOffer(b, "coder")).toContain("good v2:");
  expect([await runs("good", 1, a), await runs("good", 2, a), await runs("good", 2, b), await runs("good", 1, b)]).toEqual([true, false, true, false]);
});

test("a tool of a private project is offered only inside it", () => {
  reviewed("quiet", { cwd: a });
  writeFileSync(join(ctx.app, "config.json"), JSON.stringify({ privateProjects: [a] }));
  refreshOffers(log);
  expect(toolOffer(a, "coder")).toContain("quiet v1");
  expect(toolOffer(b, "coder")).toBe("");
});

test("without anything to offer there is no file, and an old one goes", () => {
  refreshOffers(log);
  expect(existsSync(join(ctx.app, "toolbox"))).toBe(false);
  reviewed("good", { cwd: a });
  expect(refreshed()).toHaveLength(1);
  record("good", "archived");
  refreshOffers(log);
  expect(existsSync(offersFile())).toBe(false);
  expect(logged).toEqual([]);
});

test("a link is not followed: it is removed and what it points at stays", () => {
  reviewed("good", { cwd: a });
  const target = join(ctx.home, "target.json");
  writeFileSync(target, "mine");
  symlinkSync(target, offersFile());
  expect(refreshed()).toEqual([]);
  expect(readFileSync(target, "utf8")).toBe("mine");
  expect(logged).toEqual([expect.stringContaining("symbolic link")]);
  expect(offered()).toEqual(["good v1"]);
});

test("when the file cannot be written that is logged, also when the old one cannot go", () => {
  reviewed("good", { cwd: a });
  mkdirSync(join(offersFile(), "in-the-way"), { recursive: true });
  refreshOffers(log);
  expect(logged).toEqual([expect.stringContaining("the offers were not written"), expect.stringContaining("could not be removed either")]);
  expect(toolOffer(a, "coder")).toBe("");
});

test("when it cannot be known what is trusted, the old offers go", () => {
  reviewed("good", { cwd: a });
  expect(refreshed()).toHaveLength(1);
  writeFileSync(historyStatePath(), "{broken");
  expect(refreshed()).toEqual([]);
  expect(logged).toEqual([expect.stringContaining("tool good is not offered")]);
});

test("the host keeps the offers true: at its start and after every verb that changes a history", async () => {
  const key = writeDashboardKey();
  reviewed("good", { cwd: a });
  host = newHost();
  expect(list()).toHaveLength(1);

  const propose = ["propose", "/tmp/x", "--why", "seen twice"];
  permit(propose, a, { agentId: "smith", agentType: "toolsmith" });
  const manifest = { ...manifestOf("fresh"), purpose: { en: "Draws a picture of the database", id: "Menggambar" } };
  writeFileSync(offersFile(), "stale");
  expect(await host.handlers["tools.propose"]({ argv: propose, cwd: a, manifest: manifest as never, files: { "main.ts": "1;\n" }, cases: [{ args: [], exit: 0, stdout: ["hi"] }] }, open)).toMatchObject({ version: 1 });
  expect(list()).toHaveLength(1);

  permit(["test", "fresh"], a, { agentId: "smith", agentType: "toolsmith" });
  writeFileSync(offersFile(), "stale");
  expect(await host.handlers["tools.test"]({ argv: ["test", "fresh"], cwd: a }, open)).toMatchObject({ ok: true });
  expect(list()).toHaveLength(1);

  const review = ["review", "fresh", "--version", "1", "--sha", loadVersion("fresh", 1).sha256, "--ok", "--why", "does what it says"];
  permit(review, a, { agentId: "rev", agentType: "reviewer" });
  expect(await host.handlers["tools.review"]({ argv: review, cwd: a }, open)).toMatchObject({ ok: true });
  expect(toolOffer(a, "coder")).toContain("fresh v1: Draws a picture of the database");

  const owner = (action: "archive" | "restore") => host!.handlers["tools.owner"]({ action, id: "fresh", by: "Ana", key }, open);
  await owner("archive");
  expect(toolOffer(a, "coder")).not.toContain("fresh");
  await owner("restore");
  expect(toolOffer(a, "coder")).toContain("fresh");
});

test("a tool the sweep puts away is no longer offered", async () => {
  reviewed("good", { cwd: a });
  appendRun({ runId: "r", id: "other", version: 1, at: new Date().toISOString(), phase: "start" });
  setSystemTime(Date.now() + 91 * 24 * 3600_000);
  host = newHost({ first: 5, every: 1000 });
  expect(list()).toHaveLength(1);
  await Bun.sleep(40);
  expect(list()).toEqual([]);
});
