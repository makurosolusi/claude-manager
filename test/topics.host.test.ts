import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { buildTopics, ENDED_RUNS_MAX, TOPICS_LIMIT, TOPICS_MAX } from "../src/board/topics.host.ts";
import { openTasksDb } from "../src/tasks/tasks.db.ts";
import { setLabel, upsertRun, upsertTask } from "../src/tasks/tasks.store.ts";
import type { TaskStatus } from "../src/tasks/tasks.types.ts";
import { useTempHome } from "./test.home.ts";

const home = useTempHome();
const MANAGER = "aaaaaaaa-0000-4000-8000-000000000001"; // test-only

function setup() {
  const db = openTasksDb(join(home.app, "tasks", "tasks.db"));
  const ask = (title: string, status: TaskStatus) =>
    upsertTask(db, { project: "-p", cwd: "/p", managerId: MANAGER, title, status, source: "owner", kind: "request" }, "test", 1).task.id;
  const many = (count: number, status: TaskStatus) => Array.from({ length: count }, (_, i) => ask(`${status} ${i}`, status));
  return { db, ask, many };
}

describe("buildTopics", () => {
  test("an old open request keeps its label and colour behind 60 newer ones, an old done one does not", () => {
    const s = setup();
    const done = s.ask("old done", "done");
    const open = s.ask("old open", "blocked");
    setLabel(s.db, open, "Old open");
    const newer = s.many(60, "done");
    const topics = buildTopics(s.db, MANAGER);
    expect(topics.map((t) => t.id)).toEqual([...newer.slice(-TOPICS_MAX).reverse(), open]);
    expect(topics.at(-1)).toMatchObject({ name: "Old open", hue: 1 });
    expect(topics.some((t) => t.id === done)).toBe(false);
  });

  test("a request says when it came in, and when it was closed once it is", () => {
    const s = setup();
    const when = (title: string, status: TaskStatus, at: number, done: number | null, changed: number) =>
      s.db.run("UPDATE tasks SET created_at = ?, done_at = ?, updated_at = ? WHERE id = ?", [at, done, changed, s.ask(title, status)]);
    when("open", "review", 10, null, 40);
    when("done", "done", 20, 30, 50);
    when("dropped", "cancelled", 25, null, 60);
    expect(buildTopics(s.db, MANAGER).map((t) => [t.name, t.from, "to" in t, t.to]).sort()).toEqual([["done", 20, true, 30], ["dropped", 25, true, 60], ["open", 10, false, undefined]]);
  });

  test("an automatic short name never ends on a connecting word; a given label stays as written", () => {
    const s = setup();
    s.ask("Halaman masuk dengan nomor telepon", "todo");
    s.ask("Add a page for the members of the team", "todo");
    setLabel(s.db, s.ask("Another one", "todo"), "Masuk dengan");
    expect(buildTopics(s.db, MANAGER).map((t) => t.name)).toEqual(["Masuk dengan", "Add a page", "Halaman masuk"]);
  });

  test("the whole title comes along only when the name does not already say it, as one plain line", () => {
    const s = setup();
    setLabel(s.db, s.ask("Rilis versi berikutnya setelah semua pekerjaan beres dan siap", "todo"), "Rilis berikutnya");
    s.ask("Halaman masuk", "todo");
    s.ask("Halaman masuk dengan nomor telepon", "todo");
    setLabel(s.db, s.ask("Daftar anggota", "todo"), "Daftar anggota");
    s.ask("Perbaiki\n\ntombol simpan di halaman profil", "todo");
    const topics = buildTopics(s.db, MANAGER).reverse();
    expect(topics.map((t) => [t.name, t.title])).toEqual([
      ["Rilis berikutnya", "Rilis versi berikutnya setelah semua pekerjaan beres dan siap"],
      ["Halaman masuk", undefined],
      ["Halaman masuk", "Halaman masuk dengan nomor telepon"],
      ["Daftar anggota", undefined],
      [expect.any(String), "Perbaiki tombol simpan di halaman profil"],
    ]);
    expect("title" in topics[1]!).toBe(false);
    expect("title" in topics[3]!).toBe(false);
  });

  test("words that stood behind a picture's mark begin with a capital; a link, a file, a name and any other title stay as they are", () => {
    const s = setup();
    const titles: [string, string][] = [
      ["[Gambar 1]  selain title, ubah", "Selain title, ubah"],
      [" [Image 1] [Image 2] émile, rapikan", "Émile, rapikan"],
      ["selain title [Gambar 1] ubah", "selain title ubah"],
      ["selain title", "selain title"],
      ["[Gambar 1] https://example.com/a rusak", "https://example.com/a rusak"],
      ["[Gambar 1] footer.tsx rusak", "footer.tsx rusak"],
      ["[Gambar 1] iPhone rusak", "iPhone rusak"],
    ];
    for (const [title] of titles) setLabel(s.db, s.ask(title, "todo"), "Nama");
    expect(buildTopics(s.db, MANAGER).reverse().map((t) => t.title)).toEqual(titles.map(([, shown]) => shown));
  });

  test("a picture's mark never shows in the title or the name, and an empty title is left out", () => {
    const s = setup();
    const labelled = (title: string, label: string) => setLabel(s.db, s.ask(title, "todo"), label);
    labelled("[Gambar 1] selain judul tambahkan keterangan", "Keterangan judul");
    labelled("Ubah [Image 2] jadi rapi", "Rapikan");
    labelled("[Gambar 1]", "Gambar");
    s.ask("[Gambar 1]", "todo");
    labelled("[draf] rapikan menu", "Menu");
    s.ask("[Gambar 1] Halaman masuk", "todo");
    const topics = buildTopics(s.db, MANAGER).reverse();
    expect(topics.map((t) => [t.name, t.title])).toEqual([
      ["Keterangan judul", "Selain judul tambahkan keterangan"],
      ["Rapikan", "Ubah jadi rapi"],
      ["Gambar", undefined],
      ["[Gambar 1]", undefined],
      ["Menu", "[draf] rapikan menu"],
      ["Halaman masuk", undefined],
    ]);
    expect("title" in topics[2]!).toBe(false);
    expect("title" in topics[3]!).toBe(false);
  });

  test("a helper that ended still says what it was for: only when its brief named it, when it served one task, and the newest ones", () => {
    const s = setup();
    const [a, b] = [s.ask("first", "todo"), s.ask("second", "todo")];
    const run = (runKey: string, taskId: number, endedAt: number | null, link: "explicit" | "fuzzy" = "explicit") => {
      upsertRun(s.db, { managerId: MANAGER, runKey, taskId, agentId: null, name: "coder", role: "coder", model: null, wstatus: "running", link, rid: null, startedAt: 1 });
      if (endedAt !== null) s.db.run("UPDATE task_runs SET ended_at = ? WHERE run_key = ?", [endedAt, runKey]);
    };
    const runs = () => Object.fromEntries(buildTopics(s.db, MANAGER).map((t) => [t.name, t.runs.toSorted()]));
    run("old", a, 5);
    run("done", a, 10);
    run("guessed", a, 11, "fuzzy");
    // Resumed for the second request: while it runs it is there, and once it ended its key says nothing.
    run("twice", a, 12);
    run(`twice@T-${b}`, b, null);
    expect(runs()).toEqual({ first: ["done", "old"], second: ["twice"] });
    s.db.run("UPDATE task_runs SET ended_at = 13 WHERE ended_at IS NULL");
    expect(runs()).toEqual({ first: ["done", "old"], second: [] });
    for (let i = 0; i < ENDED_RUNS_MAX - 1; i++) run(`n${i}`, b, 20 + i);
    expect(runs().first).toEqual([]);
    expect(runs().second).toHaveLength(ENDED_RUNS_MAX - 1);
  });

  test("names at most the limit: the newest ones stay and the newest open ones fill the rest", () => {
    const s = setup();
    const open = s.many(60, "todo");
    const newer = s.many(TOPICS_MAX, "done");
    const ids = buildTopics(s.db, MANAGER).map((t) => t.id);
    expect(ids).toHaveLength(TOPICS_LIMIT);
    expect(ids).toEqual([...newer.reverse(), ...open.slice(-(TOPICS_LIMIT - TOPICS_MAX)).reverse()]);
  });
});
