import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { cutDoc, listDocs, PIECE_CHARS } from "../src/memory/memory.docs.ts";
import { MemoryIndex, memoryKey } from "../src/memory/memory.index.ts";
import { memoryStatus, MemoryService, startMemory, type MemoryOptions } from "../src/memory/memory.service.ts";
import { openTasksDb } from "../src/tasks/tasks.db.ts";
import { upsertTask } from "../src/tasks/tasks.store.ts";

let dir = "";
let path = "";
let tasks = "";
let hidden: string[] = [];
let folders: string[] = [];
const services: MemoryService[] = [];
const logs: string[] = [];

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "cm-readers-")));
  path = join(dir, "memory.db");
  tasks = join(dir, "tasks", "tasks.db");
  hidden = [];
  folders = [];
  logs.length = 0;
});
afterEach(() => {
  for (const s of services.splice(0)) s.stop();
  rmSync(dir, { recursive: true, force: true });
});

const put = (root: string, rel: string, text: string, secondsAgo = 100) => {
  const file = join(root, rel);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
  const at = Date.now() / 1000 - secondsAgo;
  utimesSync(file, at, at);
};
const project = (name: string, git = true): string => {
  const root = join(dir, name);
  mkdirSync(root);
  if (git) expect(Bun.spawnSync(["git", "init", "-q", root]).exitCode).toBe(0);
  folders.push(root);
  return root;
};
/** As the tasks store names it; memory.db names it `memoryKey`. */
const keyOf = (root: string) => root.replace(/[^a-zA-Z0-9]/g, "-");
const marked = () => {
  const index = MemoryIndex.openExisting(path)!;
  try {
    return index.isRead();
  } finally {
    index.close();
  }
};
const service = (over: Partial<MemoryOptions> = {}) => {
  const s = new MemoryService({ folders: () => folders, hidden: () => hidden, path, tasks, log: (l) => logs.push(l), ...over });
  services.push(s);
  return s;
};
const rows = (where = "1") => {
  const db = new Database(path);
  try {
    return db.query<{ project: string; source: string; ref: string; title: string; text: string; state: string | null }, []>(
      `SELECT project, source, ref, title, text, state FROM items WHERE ${where} ORDER BY ref, id`,
    ).all();
  } finally {
    db.close();
  }
};
const refs = () => [...new Set(rows().map((r) => r.ref))];
const addTask = (root: string, title: string, body: string): number => {
  const db = openTasksDb(tasks);
  try {
    return upsertTask(db, { project: keyOf(root), cwd: root, title, body, source: "owner" }, "owner", 10).task.id;
  } finally {
    db.close();
  }
};
const sql = (statement: string) => {
  const db = new Database(tasks);
  try {
    db.run(statement);
  } finally {
    db.close();
  }
};

describe("cutDoc", () => {
  test("pieces carry the document title and the heading path; fenced headings are text", () => {
    const cuts = cutDoc("docs/a.md", "# Guide\nintro\n## Setup\n```\n# not a heading\n```\n### Linux\napt\n## Use\nrun");
    expect(cuts.map((c) => c.title)).toEqual(["Guide", "Guide › Setup", "Guide › Setup › Linux", "Guide › Use"]);
    expect(cuts[1]!.text).toContain("# not a heading");
  });

  test("a long section is cut at paragraphs", () => {
    const paragraph = "word ".repeat(200).trim();
    const cuts = cutDoc("docs/long.md", `${paragraph}\n\n${paragraph}\n\n${paragraph}`);
    expect(cuts.map((c) => c.text)).toEqual([paragraph, paragraph, paragraph]);
    expect(cutDoc("docs/one.md", "x".repeat(PIECE_CHARS * 2 + 1)).map((c) => c.text.length)).toEqual([PIECE_CHARS, PIECE_CHARS, 1]);
  });
});

describe("documents", () => {
  test("ignored, secret, too big and leaving files are never indexed", async () => {
    const root = project("a");
    put(dir, "outside.md", "outside words");
    put(root, ".gitignore", "docs/ignored.md\n");
    put(root, "docs/kept.md", "# Kept\nkept words");
    put(root, "docs/deep/er/kept.md", "deep words");
    put(root, "README.md", "readme words");
    put(root, "notes.md", "not a document");
    put(root, "docs/ignored.md", "ignored words");
    put(root, "docs/.ssh/notes.md", "key words");
    put(root, "docs/big.md", "x".repeat(300 * 1024));
    put(root, "docs/token.md", "# T\nharmless\n## Key\nexport API_KEY=sk-ant-REDACTED");
    put(root, "docs/pem.md", "-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----");
    symlinkSync(join(dir, "outside.md"), join(root, "docs", "link.md"));
    await service().pass();
    expect(refs()).toEqual(["README.md", "docs/deep/er/kept.md", "docs/kept.md", "docs/token.md"]);
    expect(rows("ref = 'docs/token.md'").map((r) => r.text)).toEqual(["harmless"]);
  });

  test("a second pass reads nothing; changed files are read again and deleted ones forgotten", async () => {
    const root = project("a");
    put(root, "docs/a.md", "first words");
    put(root, "docs/b.md", "other words");
    const s = service();
    expect(s.status()).toEqual({ done: false });
    expect((await s.pass()).read).toBe(2);
    expect(s.status()).toEqual({ done: true });
    expect((await s.pass()).read).toBe(0);
    put(root, "docs/a.md", "second words", 1);
    rmSync(join(root, "docs/b.md"));
    expect((await s.pass()).read).toBe(1);
    expect(rows().map((r) => r.text)).toEqual(["second words"]);
  });

  test("a folder without git is walked without dotfiles", async () => {
    const root = project("plain", false);
    put(root, "docs/sub/a.md", "a");
    put(root, "docs/.hidden.md", "b");
    put(root, "docs/.cache/c.md", "c");
    put(root, "README.md", "d");
    expect(await listDocs(root)).toEqual(["docs/sub/a.md", "README.md"]);
  });

  test("a git failure skips the pass and keeps what is held", async () => {
    const root = project("a");
    put(root, "docs/a.md", "words");
    const s = service();
    await s.pass();
    rmSync(join(root, ".git"), { recursive: true });
    writeFileSync(join(root, ".git"), "gitdir: /nowhere\n");
    expect(await listDocs(root)).toBeNull();
    await s.pass();
    expect(refs()).toEqual(["docs/a.md"]);
  });

  test("the piece cap keeps the newest, and left out files are not read again", async () => {
    const root = project("a");
    put(root, "docs/new.md", "new", 10);
    put(root, "docs/old.md", "old", 1000);
    const s = service({ piecesMax: 1 });
    await s.pass();
    expect(refs()).toEqual(["docs/new.md"]);
    expect((await s.pass()).read).toBe(0);
  });
});

describe("projects", () => {
  test("hidden projects are never indexed and are purged, as are unknown ones", async () => {
    const a = project("a");
    const b = project("b");
    const c = project("c");
    for (const root of [a, b, c]) put(root, "docs/a.md", "words");
    hidden = [c];
    const s = service();
    await s.pass();
    expect(new Set(rows().map((r) => r.project))).toEqual(new Set([memoryKey(a), memoryKey(b)]));
    hidden = [a];
    folders = [a];
    await s.pass();
    expect(rows()).toEqual([]);
  });

  test("an error in one project is logged once and the others go on", async () => {
    const a = project("a");
    const b = project("b");
    put(a, "docs/a.md", "words");
    put(b, "docs/b.md", "words");
    chmodSync(join(a, "docs/a.md"), 0);
    const s = service();
    await s.pass();
    await s.pass();
    expect(refs()).toEqual(["docs/b.md"]);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toContain(join(a, "docs/a.md"));
  });
});

describe("tasks", () => {
  test("title, body, result and state are held; changes replace and deleted tasks are forgotten", async () => {
    const root = project("a");
    const one = addTask(root, "Ship it", "the body");
    const two = addTask(root, "Other", "");
    const s = service();
    await s.pass();
    expect(rows("source = 'task'").map((r) => [r.ref, r.title, r.text, r.state])).toEqual([
      [`T-${one}`, "Ship it", "the body", "todo"],
      [`T-${two}`, "Other", "", "todo"],
    ]);
    sql(`UPDATE tasks SET result = 'shipped', status = 'done', updated_at = 20 WHERE id = ${one}`);
    sql(`DELETE FROM tasks WHERE id = ${two}`);
    await s.pass();
    expect(rows().map((r) => [r.ref, r.text, r.state])).toEqual([[`T-${one}`, "the body\n\nshipped", "done"]]);
  });
});

describe("service", () => {
  test("stop ends a running pass and leaves the database free", async () => {
    const root = project("a");
    for (let i = 0; i < 50; i++) put(root, `docs/${i}.md`, "words ".repeat(100));
    const s = service();
    s.start();
    s.stop();
    const stats = await s.pass();
    expect(stats.read).toBe(0);
    await Bun.sleep(50);
    expect(logs).toEqual([]);
    const index = MemoryIndex.open(path)!;
    expect(index.count()).toBe(0);
    index.close();
  });

  test("a busy database means next pass", async () => {
    const root = project("a");
    put(root, "docs/a.md", "words");
    const s = service();
    MemoryIndex.open(path)!.close();
    const holder = new Database(path);
    holder.run("BEGIN IMMEDIATE");
    expect((await s.pass()).busy).toBe(true);
    expect(s.status()).toEqual({ done: false });
    expect(marked()).toBe(false);
    holder.run("COMMIT");
    holder.close();
    await s.pass();
    expect(marked()).toBe(true);
    expect(refs()).toEqual(["docs/a.md"]);
    expect(logs).toEqual([]);
  });

  test("a read-only dashboard writes nothing", () => {
    const home = process.env.CLAUDE_MANAGER_HOME;
    process.env.CLAUDE_MANAGER_HOME = join(dir, "home");
    try {
      const db = new Database(":memory:");
      startMemory(db, true)();
      db.close();
      expect(memoryStatus()).toBeNull();
      expect(existsSync(join(dir, "home"))).toBe(false);
    } finally {
      if (home === undefined) delete process.env.CLAUDE_MANAGER_HOME;
      else process.env.CLAUDE_MANAGER_HOME = home;
    }
  });
});
