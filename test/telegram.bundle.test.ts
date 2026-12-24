import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import type { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addNews, listNews } from "../src/host/central.news.ts";
import type { CentralNews } from "../src/host/host.types.ts";
import { machineName } from "../src/host/manager.label.ts";
import { openTasksDb } from "../src/tasks/tasks.db.ts";
import { BUNDLE_GAP_MS, BUNDLE_STALE_MS, BUNDLE_WAIT_MS, bundleDue, bundleText, createBundler, type BundleDeps } from "../src/telegram/telegram.bundle.ts";
import { newsStore } from "../src/telegram/telegram.gate.ts";
import { TG_TEXT_MAX } from "../src/telegram/telegram.text.ts";
import type { OutItem } from "../src/telegram/telegram.types.ts";

const root = mkdtempSync(join(tmpdir(), "cm-bundle-"));
const NOW = 1_800_000_000_000;
let n = 0;
let db: Database;
beforeEach(() => void (db = openTasksDb(join(root, `t${n++}`, "tasks.db"))));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const add = (text: string, at = NOW, projectKey = "k1") =>
  addNews(db, { at, projectKey, project: projectKey, managerId: `m-${projectKey}`, kind: "done", text, state: "waiting", reason: "waiting" });
const states = (now: number) => listNews(db, now, "all").map((r) => r.state);

function setup(over: Partial<BundleDeps> = {}) {
  const sent: OutItem[] = [];
  const t = { now: NOW };
  const bundler = createBundler({
    store: newsStore(db), offer: (i) => (sent.push(i), "queued"), linked: () => true, quiet: () => false, now: () => t.now,
    lang: () => "en", nameOf: (id) => `chat-${id}`, central: () => "c", log: () => undefined, ...over,
  });
  return { bundler, sent, t };
}

describe("the news bundle", () => {
  test("due 15 minutes after the oldest row, then 2 hours after the last send, never in quiet time", () => {
    const rows = [{ at: NOW }];
    expect(bundleDue(rows, null, NOW + BUNDLE_WAIT_MS - 1, false)).toBe(false);
    expect(bundleDue(rows, null, NOW + BUNDLE_WAIT_MS, false)).toBe(true);
    expect(bundleDue(rows, null, NOW + BUNDLE_WAIT_MS, true)).toBe(false);
    expect(bundleDue(rows, NOW, NOW + BUNDLE_GAP_MS - 1, false)).toBe(false);
    expect(bundleDue(rows, NOW, NOW + BUNDLE_GAP_MS, false)).toBe(true);
    expect(bundleDue([], null, NOW, false)).toBe(false);
  });

  test("ten lines grouped by project with the manager's name, the rest counted, in his language", () => {
    const rows = Array.from({ length: 13 }, (_, i) => ({ id: i, at: NOW, projectKey: i % 2 ? "b" : "a", project: i % 2 ? "b" : "a", managerId: i % 2 ? "m2" : "m1", text: `news ${i}\nmore` })) as CentralNews[];
    const text = bundleText(rows, (id) => `chat-${id}`, "en");
    expect(text).toContain("a (chat-m1)\n• news 0\n• news 2");
    expect(text).toContain("b (chat-m2)\n• news 1");
    expect(text.match(/^• /gm)).toHaveLength(10);
    expect(text).toEndWith("+3 more on the Central page");
    expect(bundleText(rows, (id) => id, "id")).toEndWith("+3 lagi di halaman Central");
    expect(bundleText(rows.map((r) => ({ ...r, projectKey: `${r.id}`, project: "p".repeat(500), text: "x".repeat(500) })), () => "n", "en").length).toBeLessThan(TG_TEXT_MAX);
  });

  test("goes once from Central, marks the rows, and keeps the gap across a restart", () => {
    add("one");
    add("two", NOW + 1000, "k2");
    const s = setup();
    s.bundler.tick();
    expect(s.sent).toEqual([]);
    s.t.now = NOW + BUNDLE_WAIT_MS;
    s.bundler.tick();
    s.bundler.tick();
    expect(s.sent).toHaveLength(1);
    expect(s.sent[0]).toMatchObject({ managerId: "c", dedupe: "bundle:2", urgent: false });
    expect(states(s.t.now)).toEqual(["bundled", "bundled"]);
    add("three", s.t.now);
    const again = setup();
    again.t.now = s.t.now + BUNDLE_GAP_MS - 1;
    again.bundler.tick();
    expect(again.sent).toEqual([]);
    again.t.now += 1;
    again.bundler.tick();
    expect(again.sent).toHaveLength(1);
  });

  test("with Central removed while rows wait, the bundle still names its sender", () => {
    add("one");
    const s = setup({ central: () => null });
    s.t.now = NOW + BUNDLE_WAIT_MS;
    s.bundler.tick();
    expect(s.sent[0]!.text).toStartWith(`${machineName()} · claude-manager\nNews from your projects:`);
  });

  test("a refused message leaves the rows waiting; a duplicate marks them", () => {
    add("one");
    let answer: "refused" | "duplicate" = "refused";
    const s = setup({ offer: () => answer });
    s.t.now = NOW + BUNDLE_WAIT_MS;
    s.bundler.tick();
    expect(states(s.t.now)).toEqual(["waiting"]);
    answer = "duplicate";
    s.bundler.tick();
    expect(states(s.t.now)).toEqual(["bundled"]);
  });

  test("a failed mark is retried without sending again", () => {
    add("one");
    const store = newsStore(db);
    let broken = true;
    const s = setup({ store: { ...store, mark: (ids, to) => { if (broken) throw new Error("locked"); store.mark(ids, to); } } });
    s.t.now = NOW + BUNDLE_WAIT_MS;
    s.bundler.tick();
    broken = false;
    s.bundler.tick();
    s.bundler.tick();
    expect(s.sent).toHaveLength(1);
    expect(states(s.t.now)).toEqual(["bundled"]);
  });

  test("a bundle the outbox gives up holds all its rows, never waits again and keeps the gap", () => {
    add("earlier", NOW - BUNDLE_GAP_MS);
    const store = newsStore(db);
    const s = setup();
    s.t.now = NOW - BUNDLE_GAP_MS + BUNDLE_WAIT_MS;
    s.bundler.tick();
    add("one");
    add("two", NOW, "k2");
    add("three");
    s.t.now = NOW + BUNDLE_GAP_MS;
    s.bundler.tick();
    store.giveUp(s.sent[1]!.dedupe!, "failed");
    expect(listNews(db, s.t.now, "all").map((r) => [r.text, r.state, r.reason]).sort()).toEqual([
      ["earlier", "bundled", null], ["one", "held", "failed"], ["three", "held", "failed"], ["two", "held", "failed"],
    ]);
    expect(store.lastBundleAt()).toBe(s.t.now);
    expect(store.waiting()).toEqual([]);
  });

  test("unlinked for 24 hours: held as stale, nothing sent", () => {
    add("old");
    add("new", NOW + BUNDLE_STALE_MS - 1);
    const s = setup({ linked: () => false });
    s.t.now = NOW + BUNDLE_STALE_MS;
    s.bundler.tick();
    expect(s.sent).toEqual([]);
    expect(listNews(db, s.t.now, "all").map((r) => [r.text, r.state, r.reason])).toEqual([["new", "waiting", "waiting"], ["old", "held", "stale"]]);
  });
});
