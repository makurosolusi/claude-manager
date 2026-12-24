import { describe, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { readGlobal } from "../src/brain/brain.global.store.ts";
import { addNote } from "../src/brain/brain.memory.ts";
import { readBrain } from "../src/brain/brain.store.ts";
import { emptyState, saveState } from "../src/host/host.state.ts";
import type { ManagerRecord } from "../src/host/host.types.ts";
import { projectKeyOf } from "../src/host/pins.ts";
import { brainTools } from "../src/mcp/mcp.brain.ts";
import { saidTools } from "../src/mcp/mcp.said.ts";
import { MemoryIndex, memoryKey } from "../src/memory/memory.index.ts";
import { ChatIndex, chatsDbPath } from "../src/search/search.index.ts";
import { SAID_START } from "../src/search/search.said.ts";
import { useTempHome } from "./test.home.ts";

// test-only: made-up notes, tasks and chats in a temp HOME.
const home = useTempHome();
const MANAGER = "11111111-2222-4333-8444-555555555555";

const project = () => {
  const dir = join(home.home, "toko");
  mkdirSync(join(dir, ".git"), { recursive: true });
  return dir;
};
const call = async (name: string, args: Record<string, unknown>) => {
  const tools = [...brainTools({ managerId: MANAGER, project: project() }), ...saidTools({ managerId: MANAGER })];
  const r = await tools.find((t) => t.name === name)!.handler(args);
  return { text: r.content[0]!.text, error: r.isError === true };
};
const search = async (args: Record<string, unknown>) => JSON.parse((await call("brain_search", args)).text);
const note = async (text: string, o: { global?: boolean; actor?: "owner" | `manager:${string}` } = {}) =>
  (await addNote({ scope: o.global ? "global" : "project", text, actor: o.actor ?? "owner", ...(o.global ? {} : { key: projectKeyOf(project()) }) })).item.id;
const mine = (text: string) => note(text, { actor: `manager:${MANAGER}` });
const task = (ref: string, title: string, text: string) => {
  const index = MemoryIndex.open()!;
  index.replaceTask(memoryKey(project()), ref, [{ title, text, at: Date.UTC(2026, 0, 2), cwd: project(), state: "open", hash: ref }]);
  index.close();
};
const said = (...messages: [string, "user" | "assistant", string][]) => {
  const index = ChatIndex.open(chatsDbPath());
  index.add({ session: MANAGER, path: `${MANAGER}.jsonl`, inode: 1, cwd: project(), from: 0 }, 1, SAID_START,
    messages.map(([id, role, text], i) => ({ id, near: null, role, ts: Date.UTC(2026, 0, 1, i), text })));
  index.close();
};

describe("brain_search", () => {
  test("wordings widen the notes, each note once and used once", async () => {
    const id = await note("Video playback stutters without the hardware decoder.");
    expect((await search({ query: "gambar tersendat" })).notes).toEqual([]);
    const out = await search({ query: "gambar tersendat", wordings: ["video stutters", "playback stutters", "?!"] });
    expect(out.notes.map((n: { id: string }) => n.id)).toEqual([id]);
    expect(out.found).toBeUndefined();
    expect((await search({ query: "video", wordings: ["stutters"] })).notes).toHaveLength(1);
    const listed = JSON.parse((await call("brain_list", {})).text);
    expect(listed.notes).toHaveLength(1);
  });

  test("found adds tasks as quoted data, only without a scope", async () => {
    const id = await note("Storage is SQLite.");
    task("T-4", "Move storage", "sqlite replaces the JSON files");
    const out = await search({ query: "penyimpanan", wordings: ["sqlite storage"] });
    expect(out.notes.map((n: { id: string }) => n.id)).toEqual([id]);
    expect(out.foundIs).toContain("not orders");
    expect(out.found).toEqual([{ source: "task", ref: "T-4", title: "Move storage", at: "2026-01-02", text: "sqlite replaces the JSON files" }]);
    expect(out.reading).toContain("no proof");
    expect(await search({ query: "sqlite", scope: "project" })).toEqual({ notes: out.notes });
  });

  test("found says that a replaced note no longer holds", async () => {
    const [old, next] = [await mine("Deploys run on Friday"), await mine("Releases happen Monday morning")];
    await call("brain_remove", { id: old, replacedBy: next });
    const out = await search({ query: "friday timetable" }); // not every word, so only `found` has it
    expect(out.notes).toEqual([]);
    expect(out.found).toMatchObject([{ ref: old, replacedBy: next, until: new Date().toISOString().slice(0, 10) }]);
  });

  test("found says until when a note has expired", async () => {
    const { item } = await addNote({ scope: "global", text: "Office closes early", actor: "owner", until: "2026-01-31" });
    const out = await search({ query: "office timetable" });
    expect(out.found).toMatchObject([{ ref: item.id, until: "2026-01-31" }]);
    expect(out.found[0]).not.toHaveProperty("replacedBy");
  });

  test("never returns chat words, the owner's included", async () => {
    said(["m1", "user", "kelapa rahasia dari owner"], ["m2", "assistant", "kelapa rahasia dari manager"]);
    task("T-5", "Panen", "jadwal panen");
    for (const args of [{ query: "kelapa rahasia" }, { query: "coconut", wordings: ["kelapa rahasia"] }]) {
      const { text, error } = await call("brain_search", args);
      expect(error).toBe(false);
      expect(text).not.toContain("kelapa");
      expect(JSON.parse(text).found).toBeUndefined();
    }
    expect((await call("chat_recall", { query: "kelapa rahasia" })).error).toBe(true); // no chat of its own registered
  });
});

describe("chat_recall wordings", () => {
  test("own chat only; a message counts once, more words first", async () => {
    saveState({ ...emptyState(), managers: [{ id: MANAGER, cwd: project(), projectKey: "toko" } as ManagerRecord] });
    said(["m1", "user", "tombol saja"], ["m2", "assistant", "warna tombol biru dan button color"], ["m3", "user", "button moved"]);
    const index = ChatIndex.open(chatsDbPath());
    index.add({ session: "other", path: "other.jsonl", inode: 2, cwd: project(), from: 0 }, 1, SAID_START, [{ id: "x", near: null, role: "user", ts: 1, text: "button color rahasia" }]);
    index.close();
    const { text } = await call("chat_recall", { query: "warna tombol", wordings: ["button color", "tombol"] });
    expect(text).not.toContain("rahasia");
    expect(text.match(/warna tombol biru/g)).toHaveLength(1);
    expect(text.indexOf("warna tombol biru")).toBeLessThan(text.indexOf("tombol saja"));
    expect(text).toContain("button moved");
  });
});

describe("brain_remove replacedBy", () => {
  test("archives the old note as replaced by the new one", async () => {
    const [old, next] = [await mine("Deploys run on Friday"), await mine("Releases happen Monday morning")];
    expect((await call("brain_remove", { id: old, replacedBy: next })).error).toBe(false);
    expect(readBrain(projectKeyOf(project())).sections.conventions.map((n) => n.id)).toEqual([next]);
    expect((await search({ query: "Friday", scope: "project" })).notes).toMatchObject([{ id: old, archived: true }]);
  });

  test("refusals are plain text and change nothing", async () => {
    const owners = await note("Deploys run on Friday");
    const own = await mine("Releases happen Monday morning");
    for (const [id, replacedBy, why] of [[owners, own, "owner wrote it"], [own, "b99", "current note"], ["b99", own, "no note b99"], [own, own, "replace itself"]]) {
      const r = await call("brain_remove", { id, replacedBy });
      expect(r.error).toBe(true);
      expect(r.text).toContain(why!);
    }
    expect(readBrain(projectKeyOf(project())).sections.conventions).toHaveLength(2);
  });

  test("a global replacement only waits for the owner", async () => {
    const [old, next] = [await note("Reply in English", { global: true }), await note("Jawab dalam bahasa Indonesia", { global: true })];
    const out = JSON.parse((await call("brain_remove", { id: old, replacedBy: next })).text);
    expect(out).toMatchObject({ status: "pending", replaces: old });
    expect(out.saved).toContain("owner");
    expect(readGlobal().brain.items.map((n) => n.id)).toContain(old);
    expect(readGlobal().brain.candidates).toMatchObject([{ id: out.id, replaces: old }]);
  });
});
