import { beforeEach, expect, test } from "bun:test";
import { appendFileSync, rmSync, symlinkSync } from "node:fs";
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

function record(event: "archived" | "restored" | "approved" | "reviewed", by: Partial<Actor>, over: Partial<HistoryEvent> = {}): void {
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
  // It stays in use here, so its next version is the way on.
  expect(await propose("line-count", a)).toEqual({ refused: expect.stringContaining("look at it with") });
  record("archived", { agentType: HOST_ACTOR });
  expect(await propose("line-count", a)).toEqual({ refused: expect.stringContaining("the owner said no to sharing it") });
});

test("one the host archived for lack of use does not", async () => {
  record("archived", { agentType: HOST_ACTOR });
  expect(await propose("line-count", a)).toMatchObject({ version: 1 });
});

const OTHER = "Draws a picture of the database";
const sendBack = () => record("reviewed", { agentType: "reviewer", agentId: "rev" }, { ok: false });

test("code sent back is refused under a new name too, whatever its description; changed code is not", async () => {
  expect(await propose("picture", a, OTHER)).toMatchObject({ version: 1 }); // nobody sent it back yet
  sendBack();
  const refused = { refused: expect.stringContaining("this code was sent back as lines v1; change what the reviewer asked for and propose it as a new version of lines") };
  expect(await propose("sketch", a, "Reads the weather of tomorrow")).toEqual(refused);
  expect(await propose("line-count", a)).toEqual(refused); // said before the purpose is compared
  expect(readHistory("sketch").events).toEqual([]);
  expect(await propose("sketch", a, "Reads the weather of tomorrow", "2;\n")).toMatchObject({ version: 1 });
  // Under its own name a corrected description is a new version.
  expect(await propose("lines", a, `${PURPOSE}, without the empty ones`)).toMatchObject({ version: 2 });
});

test("an older version sent back counts, and so does one of an archived tool, whoever archived it", async () => {
  sendBack();
  expect(await propose("lines", a, PURPOSE, "2;\n")).toMatchObject({ version: 2 });
  for (const agentType of [HOST_ACTOR, "owner"]) {
    record("archived", { agentType });
    const reply = await propose("picture", a, OTHER);
    expect(reply).toEqual({ refused: expect.stringContaining("sent back as lines v1") });
    expect(JSON.stringify(reply)).not.toContain("new version of lines"); // an archived tool takes none
  }
});

test("code sent back is refused as a later version of another tool too; an ordinary version is not", async () => {
  sendBack();
  expect(await propose("picture", a, OTHER, "2;\n")).toMatchObject({ version: 1 });
  expect(await propose("picture", a, OTHER)).toEqual({ refused: expect.stringContaining("sent back as lines v1") });
  expect(await propose("picture", a, OTHER, "3;\n")).toMatchObject({ version: 2 });
  // Made and sent back in `a`, so it is nothing to `b`.
  expect(await propose("sketch", b, OTHER, "2;\n")).toMatchObject({ version: 1 });
  expect(await propose("sketch", b, OTHER)).toEqual({ id: "sketch", version: 2, sha256: expect.any(String) });
  expect(logged).toEqual([]);
});

test("code sent back in another project neither blocks nor shows", async () => {
  sendBack();
  expect(await propose("picture", b, OTHER)).toEqual({ id: "picture", version: 1, sha256: expect.any(String) });
  appendFileSync(join(ctx.app, "toolbox", "lines", "history.jsonl"), "\n");
  expect(await propose("sketch", b, "Reads the weather of tomorrow")).toMatchObject({ version: 1 });
  expect(logged).toEqual([]);
});

test("a version that cannot be read is logged and hides no other one", async () => {
  sendBack();
  expect(await propose("lines", a, PURPOSE, "2;\n")).toMatchObject({ version: 2 });
  record("reviewed", { agentType: "reviewer", agentId: "rev" }, { ok: false, version: 2, sha256: readHistory("lines").events.at(-1)!.sha256 });
  rmSync(join(ctx.app, "toolbox", "lines", "versions", "1", "main.ts"));
  expect(await propose("picture", a, OTHER, "2;\n")).toEqual({ refused: expect.stringContaining("sent back as lines v2") });
  expect(logged.join("\n")).toContain("tool lines v1 could not be compared");
  expect(await propose("picture", a, OTHER)).toMatchObject({ version: 1 });
});

test("a tool that cannot be used blocks nobody", async () => {
  symlinkSync(ctx.home, join(ctx.app, "toolbox", "a-link"));
  rmSync(join(ctx.app, "toolbox", "lines", "versions", "1", "main.ts"));
  expect(await propose("line-count", a)).toMatchObject({ version: 1 });
  expect(logged.join("\n")).toContain("tool lines could not be compared");
  appendFileSync(join(ctx.app, "toolbox", "line-count", "history.jsonl"), "\n");
  expect(await propose("counter", a)).toMatchObject({ version: 1 });
});
