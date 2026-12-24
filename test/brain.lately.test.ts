import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LATELY_MAX_CHARS, latelyEntries, latelyFor, latelyLines } from "../src/brain/brain.lately.ts";
import { configPath } from "../src/config/config.store.ts";
import { projectKeyOf } from "../src/host/pins.ts";
import { openTasksDb } from "../src/tasks/tasks.db.ts";

const NOW = Date.parse("2026-12-25T10:00:00.000Z");
const DAY = 86_400_000;
let home: string;
let before: string | undefined;

beforeEach(() => {
  before = process.env.CLAUDE_MANAGER_HOME;
  home = mkdtempSync(join(tmpdir(), "cm-lately-"));
  process.env.CLAUDE_MANAGER_HOME = home;
});
afterEach(() => {
  process.env.CLAUDE_MANAGER_HOME = before;
  rmSync(home, { recursive: true, force: true });
});

const project = (name: string) => {
  const dir = join(home, name);
  mkdirSync(join(dir, ".git"), { recursive: true });
  return dir;
};

function store() {
  const db = openTasksDb();
  let n = 0;
  return {
    db,
    said: (cwd: string, at = NOW - DAY, text = "please do it") =>
      db.run("INSERT INTO task_inbox (manager_id, project, cwd, channel, msg_uuid, text, at) VALUES ('m', ?, ?, 'web', ?, ?, ?)", [projectKeyOf(cwd), cwd, `u${n++}`, text, at]),
    request: (cwd: string, title: string, status = "todo") =>
      db.run("INSERT INTO tasks (project, cwd, scope, title, status, source, kind, created_at, updated_at) VALUES (?, ?, 's', ?, ?, 'manager', 'request', ?, ?)", [projectKeyOf(cwd), cwd, title, status, NOW, NOW + n++]),
    question: (cwd: string, text: string, answer: string | null = null) =>
      db.run("INSERT INTO owner_questions (manager_id, project, text, asked_at, state, answer, closed_at) VALUES ('m', ?, ?, ?, ?, ?, ?)",
        [projectKeyOf(cwd), text, NOW + n++, answer === null ? "open" : "answered", answer, answer === null ? null : NOW]),
  };
}

const lines = (cwd: string, hidden: string[] = []) => latelyLines({ cwd, now: NOW, hidden });

describe("latelyLines", () => {
  test("own project shows text; another gives name and count only", () => {
    const [mine, other] = [project("mine"), project("other")];
    const s = store();
    s.said(mine); s.said(mine); s.said(other); s.said(other, NOW - 8 * DAY); s.said(other, NOW - DAY, "[claude-manager] note");
    s.request(mine, "Fix login"); s.request(other, "Secret plan"); s.request(mine, "Old one", "done");
    s.question(mine, "Ship now?"); s.question(other, "Other secret?");
    s.question(mine, "Which colour?", "blue"); s.question(other, "Theirs?", "their words");
    s.db.close();
    expect(lines(mine)).toEqual([
      "Messages he wrote, last 7 days: this project 2, other 1.",
      "Open requests: this project 1, other 1. Newest here: T-1 Fix login",
      "Questions waiting for him: this project 1, other 1. Newest here: Q-1 Ship now?",
      "His last answer here: blue (to Q-3 Which colour?)",
    ]);
  });

  test("hidden and private projects are not even counted, and a hidden caller gets nothing", () => {
    const [mine, secret] = [project("mine"), project("secret")];
    const s = store();
    s.said(mine); s.said(secret); s.request(secret, "x"); s.question(secret, "y?");
    s.db.close();
    expect(lines(mine, [secret])).toEqual(["Messages he wrote, last 7 days: this project 1."]);
    expect(lines(secret, [secret])).toEqual([]);
    writeFileSync(configPath(), JSON.stringify({ privateProjects: [secret] }));
    expect(latelyFor(mine).join()).not.toContain("secret");
  });

  test("redacts secrets and stays within the limit, keeping every line", () => {
    const mine = project("mine");
    const s = store();
    const secret = `ghp_${"a1B2".repeat(9)}`; // test-only
    s.said(mine);
    s.request(mine, `use ${secret} ${"long ".repeat(100)}`);
    s.question(mine, "why ".repeat(100));
    s.question(mine, "q?", "because ".repeat(100));
    s.db.close();
    const out = lines(mine);
    expect(out).toHaveLength(4);
    expect(out.join("\n").length).toBeLessThanOrEqual(LATELY_MAX_CHARS);
    expect(out.join("\n")).not.toContain("ghp_");
  });

  test("the owner's removed lines and the caller's skipped ones are left out", () => {
    const mine = project("mine");
    const s = store();
    s.said(mine); s.request(mine, "a"); s.question(mine, "b?");
    s.db.close();
    writeFileSync(configPath(), JSON.stringify({ memoryLatelyHidden: ["projects"] }));
    expect(latelyEntries({ cwd: mine, now: NOW, hidden: [], skip: ["requests"] }).map((e) => e.kind)).toEqual(["questions"]);
  });

  test("a part that can't be read leaves only its line out, and says so once", () => {
    const mine = project("mine");
    const s = store();
    s.said(mine); s.request(mine, "a");
    s.db.run("DROP TABLE owner_questions");
    s.db.close();
    const err = spyOn(process.stderr, "write").mockImplementation(() => true);
    try {
      expect(latelyEntries({ cwd: mine, now: NOW, hidden: [] }).map((e) => e.kind)).toEqual(["projects", "requests"]);
      expect(err.mock.calls.map((c) => String(c[0])).filter((l) => l.includes("the questions line"))).toHaveLength(1);
    } finally {
      err.mockRestore();
    }
  });

  test("no store: nothing", () => {
    expect(lines(project("mine"))).toEqual([]);
  });

  test("a store with 2,000 tasks takes well under a second", () => {
    const mine = project("mine");
    const s = store();
    s.db.transaction(() => {
      for (let i = 0; i < 2000; i++) s.request(i % 2 ? mine : join(home, `p${i % 40}`), `task ${i}`);
    })();
    s.db.close();
    const t = performance.now();
    expect(lines(mine)).toHaveLength(1);
    const ms = performance.now() - t;
    console.log(`lately on 2,000 tasks: ${ms.toFixed(1)} ms`);
    expect(ms).toBeLessThan(500);
  });
});
