import { afterEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SIMILAR_CANDIDATES, SIMILAR_THRESHOLD, SIMILAR_WORD_CAP, SPAM_MAX_LINKS } from "../src/config.ts";
import { openDb } from "../src/db.ts";
import { migrateToV6 } from "../src/db.migrate.v6.ts";
import { addFeedback, type Sender } from "../src/items.store.ts";
import { classify, hasStackTrace } from "../src/triage.classify.ts";
import { findSimilar, jaccard, wordSet } from "../src/triage.similar.ts";
import { countLinks } from "../src/triage.spam.ts";
import { parseNewFeedback } from "../src/validate.ts";
import { seed } from "./items.helpers.ts";

const dirs: string[] = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "fb-triage-")); dirs.push(d); return d; };
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

describe("category and priority tables", () => {
  const cases: [string, string, string, string | null, string][] = [
    ["bug", "App crashes on start", "", "crash", "p1"],
    ["bug", "Error", "Error: boom\n    at run (src/main.ts:10:5)\n    at src/index.ts:3:1", "crash", "p1"],
    ["bug", "Python failed", "Traceback (most recent call last):\n  File x", "crash", "p1"],
    ["bug", "Dashboard is slow", "takes too long to open", "perf", "p2"],
    ["bug", "Button overflows", "the layout is wrong in dark mode", "ui", "p2"],
    ["idea", "Typo in the README", "", "docs", "p3"],
    ["idea", "Add export", "it would be great to export", "idea", "p3"],
    ["bug", "Login fails", "wrong password message", "bug", "p2"],
    ["bug", "Something odd", "", "bug", "p2"],
    ["question", "How do I start?", "", null, "p3"],
  ];
  for (const [kind, title, body, category, priority] of cases) {
    test(`${kind}: ${title}`, () => {
      const g = classify(kind, title, body);
      expect(g.category).toBe(category as never);
      expect(g.priority).toBe(priority as never);
    });
  }
  test("a plain sentence with 'at' is not a stack trace", () => {
    expect(hasStackTrace("at home the app is slow: 3 times")).toBe(false);
    expect(hasStackTrace("  at Object.run (/app/src/x.js:12:3)")).toBe(true);
    expect(hasStackTrace("Error\n\tat com.acme.Main.run(Main.java:42)\n")).toBe(true);
  });
  test("a 64 KiB body classifies in under 20 ms (one long line, many lines, many spaces)", () => {
    const bodies = ["word ".repeat(13_000), "at x\n".repeat(13_000), `at ${" ".repeat(65_000)}x`, `at a${".b".repeat(30_000)}`];
    for (const body of bodies) {
      const t0 = performance.now();
      classify("bug", "title", body);
      expect(performance.now() - t0).toBeLessThan(20);
    }
  });
  test("the word crash always makes p1", () => {
    expect(classify("idea", "make it never crash", "").priority).toBe("p1");
  });
});

describe("similarity", () => {
  test("jaccard on word sets, lowercase", () => {
    expect(jaccard(wordSet("Open the Settings page"), wordSet("open the settings PAGE"))).toBe(1);
    expect(jaccard(wordSet("a b c d"), wordSet("a b c e"))).toBeCloseTo(3 / 5);
    expect(jaccard(wordSet(""), wordSet("a"))).toBe(0);
  });
  test("a word set is capped", () => {
    const text = Array.from({ length: SIMILAR_WORD_CAP * 3 }, (_, i) => `w${i}`).join(" ");
    expect(wordSet(text).size).toBe(SIMILAR_WORD_CAP);
  });
  test("the threshold is 0.6: at it joins, below it does not", () => {
    expect(SIMILAR_THRESHOLD).toBe(0.6);
    const db = openDb(tmp());
    seed(db, { title: "one two three four", body: "", project: "p" });
    // 3 shared of 5 distinct words = 0.6
    expect(findSimilar(db, "p", "one two three five", "")?.score).toBeCloseTo(0.6);
    // 2 shared of 6 = 0.33
    expect(findSimilar(db, "p", "one two six seven", "")).toBeNull();
    // another project never matches
    expect(findSimilar(db, "q", "one two three four", "")).toBeNull();
    db.close();
  });
  test("only open items are compared", () => {
    const db = openDb(tmp());
    seed(db, { title: "same words here", body: "", project: "p", status: "done" });
    seed(db, { title: "same words here", body: "", project: "p", status: "spam" });
    expect(findSimilar(db, "p", "same words here", "")).toBeNull();
    db.close();
  });
  test("a submit with 500 open items in the project stays under 50 ms", () => {
    const db = openDb(tmp());
    const words = (i: number) => Array.from({ length: 60 }, (_, j) => `word${(i * 7 + j) % 400}`).join(" ");
    db.transaction(() => { for (let i = 0; i < SIMILAR_CANDIDATES; i++) seed(db, { title: `report ${i}`, body: words(i), project: "p" }); })();
    const f = parseNewFeedback({ kind: "bug", title: "report 3", body: words(3), project: "p", clientId: "c1" });
    if (!f.ok) throw new Error(f.error);
    const who: Sender = { scope: "ip:x", machine: "", senderHash: "", ipHash: "iphash" };
    addFeedback(db, { ...f.value, clientId: "warm", fingerprint: "warmwarm" }, who); // warm the statements
    const t0 = performance.now();
    const r = addFeedback(db, f.value, who);
    const ms = performance.now() - t0;
    expect(ms).toBeLessThan(50);
    expect((db.query("SELECT group_id FROM feedback WHERE id = ?").get(r.id) as { group_id: number }).group_id).toBeGreaterThan(0);
    db.close();
  });
});

describe("links", () => {
  test("counts http(s) and www links", () => {
    expect(countLinks("see https://a.io and http://b.io/x?y=1, www.c.io.")).toBe(3);
    expect(countLinks("no links, only a.b words")).toBe(0);
    // distinct hosts only, and never the reporter's own machine
    expect(countLinks("http://a.io/1 http://a.io/2 http://A.io/3 http://a.io/4 http://a.io/5")).toBe(1);
    expect(countLinks("http://localhost:3000/a http://127.0.0.1:1/b http://[::1]:8/c http://localhost/d")).toBe(0);
    expect(SPAM_MAX_LINKS).toBe(3);
  });
});

describe("migration to v6", () => {
  const cols = (db: Database) => (db.query("PRAGMA table_info(feedback)").all() as { name: string }[]).map((c) => c.name);
  test("from v5 data keeps the rows, adds columns and tables; running it twice changes nothing", () => {
    const dir = tmp();
    const first = openDb(dir);
    seed(first, { title: "keep me", project: "p", status: "claimed", labels: ["x"] });
    seed(first, { title: "and me", status: "trashed", trashedAt: 5, trashedFrom: "new" });
    const before = first.query("SELECT id, title, status, labels, project, trashed_at, trashed_from FROM feedback ORDER BY id").all();
    first.close();
    // Put the database back to v5: no triage columns or tables, user_version 5.
    const raw = new Database(join(dir, "feedback.db"));
    raw.exec("DROP INDEX feedback_group; DROP INDEX feedback_category; DROP INDEX feedback_assigned; DROP INDEX audit_item; DROP INDEX feedback_project_status; DROP INDEX feedback_ip_recent;");
    raw.exec("ALTER TABLE feedback DROP COLUMN group_id; ALTER TABLE feedback DROP COLUMN category; ALTER TABLE feedback DROP COLUMN priority; ALTER TABLE feedback DROP COLUMN assigned_to; ALTER TABLE feedback DROP COLUMN merged_into; DROP TABLE rule; DROP TABLE audit; PRAGMA user_version = 5;");
    expect(cols(raw)).not.toContain("group_id");
    raw.close();

    const db = openDb(dir);
    expect((db.query("PRAGMA user_version").get() as { user_version: number }).user_version).toBe(7);
    expect(cols(db)).toEqual(expect.arrayContaining(["group_id", "category", "priority", "assigned_to"]));
    expect(db.query("SELECT id, title, status, labels, project, trashed_at, trashed_from FROM feedback ORDER BY id").all()).toEqual(before);
    expect(db.query("SELECT COUNT(*) AS n FROM rule").get()).toEqual({ n: 0 });
    expect(db.query("SELECT COUNT(*) AS n FROM audit").get()).toEqual({ n: 0 });
    const shape = () => db.query("SELECT name FROM sqlite_master ORDER BY name").all();
    const once = shape();
    migrateToV6(db); // the second run
    expect(shape()).toEqual(once);
    expect(db.query("SELECT id, title, status, labels, project, trashed_at, trashed_from FROM feedback ORDER BY id").all()).toEqual(before);
    db.close();
    const third = openDb(dir);
    expect((third.query("PRAGMA user_version").get() as { user_version: number }).user_version).toBe(7);
    third.close();
  });
});
