import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addNote } from "../src/brain/brain.memory.ts";
import { applyOps } from "../src/brain/brain.ops.ts";
import { readBrain, writeBrain } from "../src/brain/brain.store.ts";
import { projectKeyOf } from "../src/host/pins.ts";
import { MemoryIndex, memoryDbPath, memoryKey } from "../src/memory/memory.index.ts";
import { fuse, type Candidate, type HitSource } from "../src/memory/memory.rank.ts";
import { memorySearch, type MemorySearchRequest } from "../src/memory/memory.search.ts";
import { MemoryService } from "../src/memory/memory.service.ts";
import { ChatIndex, chatsDbPath } from "../src/search/search.index.ts";
import { SAID_START } from "../src/search/search.said.ts";
import { openTasksDb } from "../src/tasks/tasks.db.ts";
import { upsertTask } from "../src/tasks/tasks.store.ts";

let root = "";
let project = "";
let other = "";
const before = process.env.CLAUDE_MANAGER_HOME;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "memory-search-"));
  process.env.CLAUDE_MANAGER_HOME = join(root, "home");
  [project, other] = [join(root, "project"), join(root, "other")];
  mkdirSync(project);
  mkdirSync(other);
});
afterEach(() => {
  if (before === undefined) delete process.env.CLAUDE_MANAGER_HOME;
  else process.env.CLAUDE_MANAGER_HOME = before;
  rmSync(root, { recursive: true, force: true });
});

const note = async (text: string, o: { in?: string; global?: boolean } = {}) =>
  (await addNote({ scope: o.global ? "global" : "project", text, actor: "owner", ...(o.global ? {} : { key: projectKeyOf(o.in ?? project) }) })).item.id;

const said = (session: string, cwd: string, role: "user" | "assistant", text: string) => {
  const index = ChatIndex.open(chatsDbPath());
  index.add({ session, path: `${session}.jsonl`, inode: 1, cwd, from: 0 }, 1, SAID_START, [{ id: "m1", near: null, role, ts: Date.UTC(2026, 0, 1), text }]);
  index.close();
};

const task = (cwd: string, ref: string, title: string, text: string) => {
  const index = MemoryIndex.open()!;
  index.replaceTask(memoryKey(cwd), ref, [{ title, text, at: 1, cwd, state: "open", hash: ref }]);
  index.close();
};

const ask = (query: string, more: Partial<MemorySearchRequest> = {}) => memorySearch({ query, projects: [project], ...more });
const refs = (query: string, more: Partial<MemorySearchRequest> = {}) => ask(query, more).hits.map((h) => h.ref);

test("an Indonesian question finds an English note through a wording", async () => {
  const id = await note("Video playback stutters when the hardware decoder is off.");
  expect(refs("gambar tersendat")).toEqual([]);
  expect(refs("gambar tersendat", { wordings: ["video stutters"] })).toEqual([id]);
});

test("a whole question finds the answer in notes, chats and tasks", async () => {
  const id = await note("Kami memilih SQLite karena tidak butuh server.");
  said("s1", project, "user", "pakai sqlite saja untuk penyimpanan");
  task(project, "T-4", "Move storage", "sqlite replaces the JSON files");
  const { hits } = ask("kenapa dulu kita memilih sqlite untuk proyek ini?");
  expect(hits.map((h) => [h.source, h.ref])).toContainEqual(["owner", id]);
  expect(hits.map((h) => [h.source, h.ref])).toContainEqual(["owner", "s1/m1"]);
  expect(hits.map((h) => [h.source, h.ref])).toContainEqual(["task", "T-4"]);
  expect(hits[0]!.ref).toBe(id);
  expect(hits.find((h) => h.ref === "s1/m1")).toMatchObject({ project, link: "#/workspace?chat=s1" });
  expect(hits.find((h) => h.ref === "T-4")).toMatchObject({ title: "Move storage", project });
});

test("only the allowed projects and the notes of all projects are answered", async () => {
  await note("the kettle of the other project", { in: other });
  said("s2", other, "user", "the kettle again");
  task(other, "T-9", "kettle", "kettle");
  const global = await note("every kettle is descaled monthly", { global: true });
  expect(refs("kettle")).toEqual([global]);
  expect(ask("kettle", { projects: [] })).toEqual({ hits: [] });
  expect(refs("kettle", { projects: [other] }).sort()).toContain("T-9");
});

test("sources narrows the kinds of result", async () => {
  await note("the kettle note");
  task(project, "T-1", "kettle", "kettle");
  expect(ask("kettle", { sources: ["task"] }).hits.map((h) => h.ref)).toEqual(["T-1"]);
});

test("an expired note comes after current ones and says until when it held", async () => {
  const key = projectKeyOf(project);
  const now = await note("release is planned for monday");
  const view = readBrain(key);
  const { brain } = applyOps(view,[{ op: "add", section: "state", text: "release day is friday", until: "2020-01-01" }], { source: "owner", now: new Date().toISOString() });
  writeBrain(key, brain, view.etag);
  const old = brain.sections.state.find((i) => i.until)!.id;
  const { hits } = ask("release day friday");
  expect(hits.map((h) => h.ref)).toEqual([now, old]);
  expect(hits[1]!.until).toBe("2020-01-01");
});

test("secrets are masked and a long text is cut around the match", () => {
  const key = `sk-ant-api03-${"aB3dE5gH7j".repeat(6)}`;
  said("s3", project, "assistant", `${"filler words here. ".repeat(60)} the kettle token is ${key} ${"more filler. ".repeat(60)}`);
  const [hit] = ask("kettle").hits;
  expect(hit!.text).toContain("kettle token");
  expect(hit!.text).not.toContain(key);
  expect(hit!.text.length).toBeLessThanOrEqual(400);
});

test("without or with a broken document index the other sources answer and it says so", async () => {
  const id = await note("the kettle note");
  expect(ask("kettle")).toMatchObject({ hits: [{ ref: id }], reading: true });
  writeFileSync(memoryDbPath(), "not a database ".repeat(500));
  writeFileSync(chatsDbPath(), "not a database ".repeat(500));
  expect(ask("kettle")).toMatchObject({ hits: [{ ref: id }], reading: true });
});

test("what the reader of another process read is found under the same project, and only then is it complete", async () => {
  expect(Bun.spawnSync(["git", "init", "-q", project]).exitCode).toBe(0);
  mkdirSync(join(project, "docs"));
  writeFileSync(join(project, "docs", "a.md"), "# Kettle\ndescale the kettle");
  const tasks = join(root, "tasks.db");
  const db = openTasksDb(tasks);
  const { id } = upsertTask(db, { project: projectKeyOf(project), cwd: project, title: "Buy a kettle", source: "owner" }, "owner", 10).task;
  db.close();
  MemoryIndex.open()!.close();
  expect(ask("kettle")).toEqual({ hits: [], reading: true });
  const service = new MemoryService({ folders: () => [project], hidden: () => [], path: memoryDbPath(), tasks });
  try {
    await service.pass();
  } finally {
    service.stop();
  }
  // Where the file system ignores letter case, the folder may be asked for spelled differently.
  const asked = process.platform === "darwin" ? project.replace(/project$/, "Project") : project;
  const result = ask("kettle", { projects: [asked] });
  expect(result.reading).toBeUndefined();
  expect(result.hits.map((h) => [h.source, h.ref, h.project]).sort()).toEqual([["document", "docs/a.md", asked], ["task", `T-${id}`, asked]]);
});

test("a finished reading with nothing to hold is complete", () => {
  const index = MemoryIndex.open()!;
  expect(index.markRead()).toBe(true);
  index.close();
  expect(ask("kettle")).toEqual({ hits: [] });
});

test("with chats off nothing said in a chat comes back, the owner's words included", async () => {
  const id = await note("the kettle note");
  said("s1", project, "user", "the kettle of the owner");
  said("s2", project, "assistant", "the kettle of the agent");
  expect(refs("kettle").sort()).toEqual([id, "s1/m1", "s2/m1"].sort());
  expect(refs("kettle", { chats: false })).toEqual([id]);
  expect(refs("kettle", { chats: false, sources: ["owner", "chat"] })).toEqual([id]);
  const logged = spyOn(console, "error");
  writeFileSync(chatsDbPath(), "not a database ".repeat(500));
  ask("kettle", { chats: false });
  expect(logged.mock.calls.flat().join("\n")).not.toContain("chats");
  logged.mockRestore();
});

test("narrowing the kinds still fills the limit", async () => {
  for (let i = 0; i < 3; i++) said(`a${i}`, project, "assistant", "kettle boils");
  for (let i = 0; i < 50; i++) said(`b${i}`, project, "user", "kettle boils");
  expect(refs("kettle boils", { sources: ["chat"], limit: 3 }).sort()).toEqual(["a0/m1", "a1/m1", "a2/m1"]);
});

const chat = (session: string, cwd: string, messages: readonly { role: "user" | "assistant"; text: string }[], day = 1) => {
  const index = ChatIndex.open(chatsDbPath());
  index.add({ session, path: `${session}.jsonl`, inode: 1, cwd, from: 0 }, 1, SAID_START,
    messages.map((m, i) => ({ ...m, id: `m${i + 1}`, near: null, ts: Date.UTC(2026, 0, day, 0, i) })));
  index.close();
};

test("an old short owner message beats newer long ones that share only a common word", () => {
  chat("old", project, [{ role: "user", text: "tombol simpan harus warna hijau" }]);
  chat("new", project, Array.from({ length: 60 }, (_, i) => ({ role: "assistant" as const, text: `tombol ${i} ${"sudah saya periksa lagi ".repeat(20)}` })), 2);
  expect(refs("tombol hijau")[0]).toBe("old/m1");
  expect(refs("warna tombol apa", { wordings: ["button color"] })[0]).toBe("old/m1");
});

test("an old message is found behind more newer ones than are read, also when only one speaker is wanted", () => {
  chat("old", project, [{ role: "user", text: "kettle descaling uses citric acid" }]);
  chat("new", project, Array.from({ length: 700 }, () => ({ role: "assistant" as const, text: "kettle boils" })), 2);
  expect(refs("kettle citric")[0]).toBe("old/m1");
  expect(refs("kettle", { sources: ["owner"] })).toEqual(["old/m1"]);
  expect(ask("kettle", { sources: ["chat"] }).hits.map((h) => h.source)).toEqual(Array(5).fill("chat"));
});

test("a word is also asked for by its stem", () => {
  chat("s", project, [{ role: "user", text: "batalnya rapat besok" }]);
  expect(refs("dibatalkan")).toEqual(["s/m1"]);
});

test("chats of another folder or a deleted chat are never scored", () => {
  chat("mine", project, [{ role: "user", text: "the kettle here" }]);
  chat("inside", join(project, "sub"), [{ role: "user", text: "the kettle below" }]);
  chat("theirs", other, [{ role: "user", text: "the kettle there" }]);
  chat("dropped", project, [{ role: "user", text: "the kettle gone" }]);
  const index = ChatIndex.open(chatsDbPath());
  index.drop("dropped");
  const all = index.holding(["kettle"], [project, other]);
  const scoped = index.holding(["kettle"], [project]);
  expect([all.length, scoped.length, index.count([project])]).toEqual([3, 2, 2]);
  expect(index.read([...all], [project]).map((f) => f.session).sort()).toEqual(["inside", "mine"]);
  expect(index.holding(["kettle"], [join(root, "none")])).toHaveLength(0);
  index.close();
  expect(refs("kettle").sort()).toEqual(["inside/m1", "mine/m1"]);
});

test("odd text is only words", async () => {
  await note("the kettle note");
  task(project, "T-1", "kettle", "kettle");
  for (const q of ["", "   ", "?!", `"kettle" OR (x*`, "NEAR( AND - : ^", "kettle ".repeat(500)]) expect(() => ask(q)).not.toThrow();
  expect(refs(`"kettle" AND (`).length).toBe(2);
  expect(refs("?!")).toEqual([]);
});

test("searching counts no use of a note", async () => {
  await note("the kettle note");
  await note("a kettle everywhere", { global: true });
  const files = async () => Promise.all(
    (await Array.fromAsync(new Bun.Glob("**/*").scan({ cwd: join(root, "home"), dot: true }))).sort().map(async (f) => [f, await Bun.file(join(root, "home", f)).text()]));
  const stored = await files();
  expect(ask("kettle").hits).toHaveLength(2);
  expect(await files()).toEqual(stored);
});

test("fusion: listed more often wins, ties go by source, stale comes last, one item once", () => {
  const item = (key: string, source: HitSource, stale = false): Candidate => ({ key, source, stale, at: 1, held: 1, hit: () => { throw new Error("not built"); } });
  const [doc, owner, note_, old] = [item("d", "document"), item("o", "owner"), item("n", "note"), item("x", "owner", true)];
  const keys = (lists: Candidate[][]) => fuse(lists, 10).map((c) => c.key);
  expect(keys([[doc], [note_], [owner]])).toEqual(["o", "n", "d"]);
  expect(keys([[doc], [doc], [owner]])).toEqual(["d", "o"]);
  expect(keys([[old], [old], [doc, doc]])).toEqual(["d", "x"]);
  expect(keys([[doc, doc, note_], [note_]])).toEqual(["n", "d"]);
});
