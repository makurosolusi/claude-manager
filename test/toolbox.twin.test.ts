import { beforeEach, expect, test } from "bun:test";
import { appendFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { HOST_ACTOR } from "../src/toolbox/rules.state.ts";
import { appendEvent, readHistory } from "../src/toolbox/store.history.ts";
import type { Actor, HistoryEvent } from "../src/toolbox/store.types.ts";
import { recordHistory } from "../src/toolbox/toolbox.history.state.ts";
import { toolboxHost } from "../src/toolbox/toolbox.host.ts";
import { useTempHome } from "./test.home.ts";
import { manifestOf, permit, projectDir } from "./toolbox.fixture.ts";

const ctx = useTempHome();
const PURPOSE = "Counts the lines of every file in a folder";
let a = "";
let b = "";
let logged: string[] = [];
let host: ReturnType<typeof toolboxHost>;

beforeEach(async () => {
  a = projectDir(ctx.home, "alpha");
  b = projectDir(ctx.home, "beta");
  logged = [];
  host = toolboxHost({ log: (line) => void logged.push(line) });
  expect(await propose("lines", a)).toMatchObject({ version: 1 });
});

function propose(id: string, cwd: string, purpose = PURPOSE, code = "1;\n") {
  const argv = ["propose", "/tmp/x", "--why", "seen twice"];
  permit(argv, cwd, { agentId: "smith", agentType: "toolsmith" });
  const manifest = { ...manifestOf(id), purpose: { en: purpose, id: "Menghitung baris" } };
  return host.handlers["tools.propose"]({ argv, cwd, manifest: manifest as never, files: { "main.ts": code }, cases: [{ args: [], exit: 0, stdout: [] }] }, { onClose: () => {} });
}

function record(event: "archived" | "restored" | "approved", by: Partial<Actor>, over: Partial<HistoryEvent> = {}): void {
  const { version, project, sha256, reach } = readHistory("lines").events[0]!;
  recordHistory("lines", (announce) => appendEvent({ id: "lines", version, event, by: { agentType: "owner", managerId: "", device: "d", ...by }, project, why: "a test", sha256, reach, ...over }, announce));
}

test("a new tool for nearly the same is refused and the other one named", async () => {
  expect(await propose("line-count", a, "Counts the lines of every file in a folder!")).toEqual({ refused: expect.stringContaining("tool lines of this project does nearly the same; look at it") });
  expect(readHistory("line-count").events).toEqual([]);
  expect(await propose("line-count", a, "Draws a picture of the database")).toMatchObject({ version: 1 });
});

test("a new version of the tool itself is no twin", async () => {
  expect(await propose("lines", a, PURPOSE, "2;\n")).toMatchObject({ version: 2 });
});

test("a tool of another project neither blocks nor shows", async () => {
  const reply = await propose("line-count", b);
  expect(reply).toMatchObject({ id: "line-count", version: 1 });
  expect(JSON.stringify(reply)).not.toContain("lines");
  expect(logged).toEqual([]);
  // `b` now has its own, and only that one is named to it.
  expect(await propose("counter", b)).toEqual({ refused: expect.stringContaining("tool line-count of this project") });
});

test("an id another project took does not get round the tools made here", async () => {
  await propose("other", b, "Draws a picture of the database");
  expect(await propose("other", a)).toEqual({ refused: expect.stringContaining("tool lines of this project") });
});

test("one the owner archived or said no to still blocks", async () => {
  record("archived", {});
  expect(await propose("line-count", a)).toEqual({ refused: expect.stringContaining("the owner archived it") });
  record("restored", {});
  record("approved", {}, { ok: false });
  expect(await propose("line-count", a)).toEqual({ refused: expect.stringContaining("the owner said no to it") });
  record("archived", { agentType: HOST_ACTOR });
  expect(await propose("line-count", a)).toEqual({ refused: expect.stringContaining("the owner said no to it") });
});

test("one the host archived for lack of use does not", async () => {
  record("archived", { agentType: HOST_ACTOR });
  expect(await propose("line-count", a)).toMatchObject({ version: 1 });
});

test("a tool that cannot be used blocks nobody", async () => {
  rmSync(join(ctx.app, "toolbox", "lines", "versions", "1", "main.ts"));
  expect(await propose("line-count", a)).toMatchObject({ version: 1 });
  expect(logged.join("\n")).toContain("tool lines could not be compared");
  appendFileSync(join(ctx.app, "toolbox", "line-count", "history.jsonl"), "\n");
  expect(await propose("counter", a)).toMatchObject({ version: 1 });
});
