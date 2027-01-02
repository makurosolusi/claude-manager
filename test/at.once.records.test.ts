import { Database } from "bun:sqlite";
import { expect, spyOn, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readBoard, stepsOf } from "../src/server/at.once.records.ts";
import { openTasksDb } from "../src/tasks/tasks.db.ts";

// The records "answer at once" speaks from: a real tasks database in a temp folder. 11 is the case of the build plan.

const NOW = Date.parse("2027-01-02T12:00:00Z");
const HOUR = 3_600_000;
const tempDir = () => mkdtempSync(join(tmpdir(), "cm-atonce-"));

interface Row { title: string; label?: string; manager?: string; source?: string; status?: string; updated?: number; done?: number }

function boardDb(rows: Row[]): string {
  const path = join(tempDir(), "tasks.db");
  const db = openTasksDb(path);
  const add = db.query(`INSERT INTO tasks (project, cwd, manager_id, scope, title, label, status, source, created_at, updated_at, done_at)
    VALUES ('p', '/p', ?, 's', ?, ?, ?, ?, ?, ?, ?)`);
  for (const r of rows) add.run(r.manager ?? "m1", r.title, r.label ?? null, r.status ?? "todo", r.source ?? "owner", NOW - 100 * HOUR, r.updated ?? NOW - HOUR, r.done ?? null);
  db.close();
  return path;
}

test("11: 12 open requests give 10 lines, last changed first; what is not listed", () => {
  const path = boardDb([
    ...Array.from({ length: 12 }, (_, i): Row => ({ title: `permintaan ${i}`, updated: NOW - HOUR + i })),
    { title: "selesai tadi", status: "done", done: NOW - HOUR },
    { title: "selesai lama", status: "done", done: NOW - 72 * HOUR },
    { title: "punya chat lain", manager: "m2" },
    { title: "tugas biasa", source: "manager" },
    { title: "tugas biasa selesai", source: "manager", status: "done", done: NOW - HOUR },
  ]);
  const board = readBoard("m1", NOW, path)!;
  expect(board.open).toBe(12);
  expect(board.lines.map((l) => l.label)).toEqual([...Array.from({ length: 10 }, (_, i) => `permintaan ${11 - i}`), "selesai tadi"]);
  expect(board.lines.at(-1)!.state).toEqual({ is: "done", at: NOW - HOUR });
});

test("states, the short name and redaction", () => {
  const path = boardDb([
    { title: "judul panjang", label: "Jawab seketika", status: "in_progress", updated: NOW - 1 },
    { title: "diperiksa", status: "review", updated: NOW - 2 },
    { title: "macet", status: "blocked", updated: NOW - 3 },
    { title: "baru", updated: NOW - 4 },
    { title: "kunci ghp_abcdefghijklmnopqrstuvwxyz0123456789", updated: NOW - 5 },
  ]);
  const board = readBoard("m1", NOW, path)!;
  expect(board.lines.slice(0, 4).map((l) => [l.label, l.state.is])).toEqual([["Jawab seketika", "begun"], ["diperiksa", "checked"], ["macet", "stuck"], ["baru", "todo"]]);
  expect(board.lines[4]!.label).not.toContain("ghp_abc");
  expect(board).toMatchObject({ open: 5, his: 0 });
  expect(board.own.map((l) => [l.label, l.state.is])).toEqual([["diperiksa", "checked"], ["Jawab seketika", "begun"], ["macet", "stuck"]]);
});

test("a path in a title or label is its last part, a web address its host; words with a slash stay", () => {
  const cases: [string, string][] = [
    ["Perbaiki src/auth/login.ts sekarang", "Perbaiki login.ts sekarang"],
    ["cek https://toko.example.com/a/b?x=1", "cek toko.example.com"],
    ["CPU/RAM dan/atau 24/7, 2/3", "CPU/RAM dan/atau 24/7, 2/3"],
    ["/Users/x/Documents/laporan akhir", "laporan akhir"],
    ["/tmp/a", "a"],
    ["/", "/"],
    ["buka ~/proyek/toko, ./skrip dan ../lama/", "buka toko, skrip dan lama"],
    ["hapus (C:\\Users\\x\\data) dan docs\\catatan.md.", "hapus (data) dan catatan.md."],
    [`/var/log/toko ${"x".repeat(300)}`, `toko ${"x".repeat(54)}…`],
  ];
  for (const [title, want] of cases) {
    expect(readBoard("m1", NOW, boardDb([{ title }]))!.lines[0]!.label).toBe(want);
    expect(readBoard("m1", NOW, boardDb([{ title: "judul", label: title }]))!.lines[0]!.label).toBe(want);
  }
});

test("own: none that waits on him or is put off; newest first inside a state", () => {
  const path = boardDb([
    { title: "lama", updated: NOW - 3 },
    { title: "baru", updated: NOW - 2 },
    { title: "ditunda", status: "backlog", updated: NOW - 1 },
  ]);
  const db = new Database(path);
  db.run(`INSERT INTO task_holds (task_id, until, from_status, by, at) SELECT id, ${NOW + 48 * HOUR}, 'todo', 'owner', ${NOW} FROM tasks WHERE title = 'ditunda'`);
  db.close();
  const board = readBoard("m1", NOW, path)!;
  expect(board).toMatchObject({ open: 3, his: 1 });
  expect(board.own.map((l) => l.label)).toEqual(["baru", "lama"]);
});

test("in progress is running only while a helper's run is open", () => {
  const path = boardDb([
    { title: "Tabel harga", status: "in_progress", updated: NOW - 1 },
    { title: "Ekspor laporan", status: "in_progress", updated: NOW - 2 },
  ]);
  const db = new Database(path);
  db.run(`INSERT INTO task_runs (manager_id, run_key, task_id, role, wstatus, link, started_at)
    SELECT 'm1', 'r1', id, 'coder', 'running', 'explicit', ${NOW - HOUR} FROM tasks WHERE title = 'Tabel harga'`);
  db.close();
  const board = readBoard("m1", NOW, path)!;
  expect(board.lines.map((l) => l.state.is)).toEqual(["doing", "begun"]);
  expect(board.own.map((l) => l.label)).toEqual(["Tabel harga", "Ekspor laporan"]);
});

test("read and nothing there is a board with nothing open", () => {
  expect(readBoard("m1", NOW, boardDb([]))).toEqual({ lines: [], open: 0, his: 0, own: [] });
});

test("3 and 11: missing, old, broken or locked gives null and no error", () => {
  const log = spyOn(console, "error").mockImplementation(() => {});
  try {
    const dir = tempDir();
    expect(readBoard("m1", NOW, join(dir, "none.db"))).toBeNull();

    const old = new Database(join(dir, "old.db"), { create: true });
    old.run("CREATE TABLE tasks (id INTEGER PRIMARY KEY, title TEXT)");
    old.close();
    expect(readBoard("m1", NOW, join(dir, "old.db"))).toBeNull();

    writeFileSync(join(dir, "broken.db"), "not a database".repeat(100));
    expect(readBoard("m1", NOW, join(dir, "broken.db"))).toBeNull();

    const path = boardDb([{ title: "a" }]);
    const writer = new Database(path);
    writer.run("PRAGMA locking_mode = EXCLUSIVE");
    writer.run("UPDATE tasks SET title = 'b'");
    const began = performance.now();
    expect(readBoard("m1", NOW, path)).toBeNull();
    expect(performance.now() - began).toBeLessThan(1_000);
    writer.close();
  } finally {
    log.mockRestore();
  }
});

test("steps: the last 6, no doubles, no task number, no path", () => {
  const call = (description: unknown) => ({ id: "t", name: "Bash", input: { description } });
  const uses = ["one", "two", "three", "four", "T-123: five", "six", "two", "seven", "Read src/auth.ts", "", 4].map(call);
  expect(stepsOf([...uses, { id: "x", name: "Read", input: null }])).toEqual(["three", "four", "five", "six", "two", "seven"]);
  expect(stepsOf([])).toEqual([]);
});
