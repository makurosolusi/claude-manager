import { Database } from "bun:sqlite";
import { afterAll, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { centralVerbs, REPORT_WAKES_PER_HOUR, type CentralDeps } from "../src/host/central.ts";
import {
  addNews, lastBundleAt, listNews, markNews, NEWS_KEEP_MS, NEWS_TEXT_MAX, newsHeads, ownerAsked, waitingNews, type NewNews,
} from "../src/host/central.news.ts";
import type { ManagerRecord } from "../src/host/host.types.ts";
import { projectKeyOf } from "../src/host/pins.ts";
import { openTasksDb } from "../src/tasks/tasks.db.ts";
import { capture } from "../src/tasks/tasks.inbox.ts";

// The news store over a real tasks.db in a temp dir, and what `central.report` keeps in it.

const root = mkdtempSync(join(tmpdir(), "central-news-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const T0 = Date.parse("2026-12-24T08:00:00Z"); // test-only clock
const HOUR = 3_600_000;
const TOKEN = "ghp_abcdefghijklmnopqrstuvwxyz0123456789";

let db: Database;
let path: string;
let n = 0;
beforeEach(() => void (db = openTasksDb((path = join(root, `t${n++}`, "tasks.db")))));

const news = (o: Partial<NewNews> = {}): NewNews => ({ at: T0, projectKey: "-shop", project: "shop", managerId: "pm", kind: "done", text: "checkout fixed", state: "waiting", reason: "waiting", ...o });
const texts = (now = T0) => listNews(db, now, "all").map((r) => r.text);

test("a tasks.db made before the news table opens, keeps its rows and keeps its schema version", () => {
  db.run("DROP TABLE central_news");
  db.run("INSERT INTO tasks (project, cwd, scope, title, status, source, created_at, updated_at) VALUES ('p','/p','p','old one','todo','manager',1,1)");
  const version = db.query("PRAGMA user_version").get();
  db.close();
  const again = openTasksDb(path);
  expect(again.query("SELECT title FROM tasks").all()).toEqual([{ title: "old one" }]);
  expect(again.query("PRAGMA user_version").get()).toEqual(version as object);
  expect(addNews(again, news())).toBe(1);
  again.close();
});

test("masks and caps the text; the same dedupe key never makes a second row", () => {
  expect(addNews(db, news({ text: `token ${TOKEN} ${"x ".repeat(NEWS_TEXT_MAX)}`, dedupe: "k1" }))).toBe(1);
  expect(addNews(db, news({ text: "again", dedupe: "k1" }))).toBeNull();
  const [row] = waitingNews(db);
  expect(row!.text).not.toContain(TOKEN);
  expect(row!.text.length).toBe(NEWS_TEXT_MAX);
  expect(texts()).toHaveLength(1);
});

test("lists waiting first, then the newest, scoped to one project when asked, and heads give the first line newest first", () => {
  addNews(db, news({ text: "waits\nwith a body" }));
  addNews(db, news({ at: T0 + 2, state: "direct", reason: "ask", text: "asked" }));
  addNews(db, news({ at: T0 + 1, state: "held", reason: "central", kind: "ask", text: "held one" }));
  addNews(db, news({ projectKey: "-blog", project: "blog", text: "blog news" }));
  expect(listNews(db, T0 + 5, "all").map((r) => r.text)).toEqual(["blog news", "waits\nwith a body", "asked", "held one"]);
  expect(listNews(db, T0 + 5, { projectKey: "-blog" }).map((r) => r.text)).toEqual(["blog news"]);
  expect(listNews(db, T0 + 5, "all", 1)).toHaveLength(1);
  expect(newsHeads(db, "-shop", 2)).toEqual(["ask: held one", "done: asked"]);
  expect(newsHeads(db, "-shop")[2]).toBe("done: waits");
});

test("marking a bundle records when it went; rows are pruned 30 days later, waiting rows never", () => {
  const first = addNews(db, news({ text: "bundled" }))!;
  addNews(db, news({ text: "still waiting" }));
  addNews(db, news({ text: "direct", state: "direct", reason: "order" }));
  expect(lastBundleAt(db)).toBeNull();
  markNews(db, [first], { state: "bundled", at: T0 + HOUR });
  expect(lastBundleAt(db)).toBe(T0 + HOUR);
  expect(waitingNews(db).map((r) => r.text)).toEqual(["still waiting"]);
  expect(texts(T0 + NEWS_KEEP_MS + 1)).toEqual(["still waiting", "bundled"]); // kept from its send, the direct one from its arrival
  expect(texts(T0 + HOUR + NEWS_KEEP_MS + 1)).toEqual(["still waiting"]);
  expect(texts(T0 + 10 * NEWS_KEEP_MS)).toEqual(["still waiting"]);
});

test("ownerAsked reads his newest captured words about Telegram within 3 hours, negation included", () => {
  let u = 0;
  const say = (text: string, at: number, managerId = "pm") => void capture(db, { managerId, project: "p", cwd: "/p", uuid: `u${u++}`, text, channel: "web" }, at);
  expect(ownerAsked(db, "pm", T0)).toBe(false);
  say("send the report to my Telegram please", T0);
  expect(ownerAsked(db, "pm", T0 + HOUR)).toBe(true);
  expect(ownerAsked(db, "other", T0 + HOUR)).toBe(false);
  expect(ownerAsked(db, "pm", T0 + 3 * HOUR + 1)).toBe(false);
  say("jangan kirim ke telegram dulu", T0 + HOUR);
  expect(ownerAsked(db, "pm", T0 + HOUR)).toBe(false);
  say("kirim hasilnya ke telegram, jangan lewat email", T0 + 2 * HOUR);
  expect(ownerAsked(db, "pm", T0 + 2 * HOUR)).toBe(true);
  say("please don’t send it on Telegram", T0 + 2 * HOUR + 1);
  say("and fix the footer too", T0 + 2 * HOUR + 2);
  expect(ownerAsked(db, "pm", T0 + 2 * HOUR + 2)).toBe(false);
});

test("only an asking clause grants; a mere mention neither grants nor cancels", () => {
  let u = 0;
  const say = (text: string) => void capture(db, { managerId: "pm", project: "p", cwd: "/p", uuid: `a${u}`, text, channel: "web" }, T0 + u++);
  const asked = () => ownerAsked(db, "pm", T0 + HOUR);
  say("ini masalah siapa yang bisa mengirim ke telegram apakah setiap manager");
  say("tombol di telegram rusak");
  say("laporan yang dikirim ke telegram sudah terkirim, sending to telegram was sent");
  expect(asked()).toBe(false);
  say("kirim screenshotnya ke telegram");
  expect(asked()).toBe(true);
  say("tombol di telegram rusak");
  expect(asked()).toBe(true);
  say("jangan kirim ke telegram lagi");
  expect(asked()).toBe(false);
  say("send it to my Telegram");
  expect(asked()).toBe(true);
  say("Beri tahu aku lewat Telegram");
  expect(asked()).toBe(true);
});

test.each([
  ["jangan lupa kirim ke telegram", true],
  ["don't forget to send it to Telegram", true],
  ["do not forget to notify me on telegram", true],
  ["kirim telegram", true],
  ["ping me on telegram", true],
  ["send me a telegram", true],
  ["kabari saya lewat telegram kalau selesai", true],
  ["lewat telegram laporkan hasilnya", true],
  ["test kirim ke telegram", true],
  ["coba telegram", true],
  ["post the summary to my Telegram", true],
  ["tambahkan test untuk bot telegram", false],
  ["coba perbaiki halaman telegram", false],
  ["add a test for the telegram bot", false],
  ["try to fix the telegram page", false],
  ["perbaiki laporan di telegram", false],
  ["kasih kabar di telegram", true],
  ["kabar di telegram terlalu ramai", false],
  ["siapa yang bisa mengirim ke telegram", false],
  ["jangan kirim ke telegram", false],
  ["don't send it to Telegram", false],
  ["do not notify me on telegram", false],
])("ownerAsked: %s -> %p", (text, asked) => {
  capture(db, { managerId: "pm", project: "p", cwd: "/p", uuid: "t", text, channel: "web" }, T0);
  expect(ownerAsked(db, "pm", T0 + 1)).toBe(asked);
});

test("a direct item takes over the manager's waiting row of the same text; another manager's stays", () => {
  addNews(db, news({ text: "build green" }));
  addNews(db, news({ text: "build green", managerId: "other" }));
  expect(addNews(db, news({ at: T0 + 5, text: "build green", state: "direct", reason: "order" }))).toBe(1);
  expect(waitingNews(db).map((r) => r.managerId)).toEqual(["other"]);
  expect(listNews(db, T0 + 5, "all")).toHaveLength(2);
});

test("the owner's page takes 100 rows", () => {
  for (let i = 0; i <= 100; i++) addNews(db, news({ text: `n${i}` }));
  expect(listNews(db, T0, "all")).toHaveLength(100);
});

const shopDir = join(root, "shop");
mkdirSync(shopDir, { recursive: true });
const rec = (id: string, cwd: string, o: Partial<ManagerRecord> = {}): ManagerRecord => ({
  id, cwd, projectKey: projectKeyOf(cwd), brainKey: projectKeyOf(cwd), agent: "manager", mode: "chat", pinned: false, status: "waiting", transcriptPath: null,
  createdAt: new Date(T0).toISOString(), lastEventAt: null, pid: 1, exit: null, restarts: [], ...o,
});

function verbs(o: { paused?: boolean; central?: Partial<ManagerRecord>; idle?: boolean; send?: () => Promise<void>; redact?: (s: string) => string } = {}) {
  const list = [rec("c", join(root, "central"), { central: true, ...o.central }), rec("pm", shopDir)];
  const reg: CentralDeps["reg"] = {
    list: () => list, managerIdle: () => o.idle ?? true, send: o.send ?? (async () => undefined), workerControl: () => ({ note: async () => undefined }),
    start: async () => { throw new Error("not used"); }, markCentral: async () => { throw new Error("not used"); },
    recordExit: (id) => list.find((m) => m.id === id)!,
  };
  const logs: string[] = [];
  const v = centralVerbs({ reg, paused: () => o.paused ?? false, db, folders: () => [], now: () => T0, log: (l) => void logs.push(l), notes: () => [], ...(o.redact ? { redact: o.redact } : {}) });
  const report = (kind: string, title: string, body?: string) => v["central.report"]({ managerId: "pm", kind, title, ...(body ? { body } : {}) });
  return { v, report, logs };
}
const states = () => listNews(db, T0, "all").sort((a, b) => a.id - b.id).map((r) => [r.kind, r.state, r.reason]);

test("central.report keeps a row: done waits for the bundle, what Central judges is held, over the cap it waits", async () => {
  const f = verbs();
  await f.report("done", "checkout fixed", `token ${TOKEN}`);
  await f.report("progress", "halfway");
  for (let i = 0; i <= REPORT_WAKES_PER_HOUR; i++) await f.report("ask", `question ${i}`);
  expect(states()).toEqual([
    ["done", "waiting", "waiting"], ["progress", "held", "central"],
    ...Array.from({ length: REPORT_WAKES_PER_HOUR }, () => ["ask", "held", "central"]),
    ["ask", "waiting", "waiting"],
  ]);
  expect(waitingNews(db)[0]).toMatchObject({ project: "shop", projectKey: projectKeyOf(shopDir), managerId: "pm" });
  expect(waitingNews(db)[0]!.text).not.toContain(TOKEN);
});

test("a held wake becomes a waiting row, so the owner still hears", async () => {
  expect((await verbs({ paused: true }).report("blocker", "tests red")).delivered).toBe("held");
  expect(states()).toEqual([["blocker", "waiting", "waiting"]]);
});

test("a wake that throws leaves a waiting row and still fails", async () => {
  const f = verbs({ send: async () => { throw new Error("no place free"); } });
  await expect(f.report("ask", "may I?")).rejects.toThrow("no place free");
  expect(states()).toEqual([["ask", "waiting", "waiting"]]);
  expect(f.logs.join("\n")).toContain("no place free");
});

test.each([
  ["exited", { status: "exited" as const, pid: null }, false, "waiting"],
  ["busy", { status: "working" as const }, false, "held"],
  ["suspended, woken with a turn", { status: "suspended" as const, pid: null }, false, "held"],
])("an ask to a %s Central is kept as %s", async (_name, central, idle, state) => {
  await verbs({ central, idle }).report("ask", "may I?");
  expect(states()[0]![1]).toBe(state);
});

test("the news row of a report is masked by the host's redactor", async () => {
  await verbs({ redact: (s) => s.replaceAll("hunter22", "***") }).report("done", "pass is hunter22");
  expect(waitingNews(db)[0]!.text).toBe("pass is ***");
});

test("the overview reads reports from the store after a restart; news is in the owner's answer only", async () => {
  await verbs().report("done", "checkout fixed");
  const f = verbs();
  expect(f.v["central.overview"]({ managerId: "c" }).projects[0]!.reports).toEqual(["done: checkout fixed"]);
  expect("news" in f.v["central.overview"]({ managerId: "c" })).toBe(false);
  expect(f.v["central.overview"]({}).news!.map((r) => r.text)).toEqual(["checkout fixed"]);
  expect(() => f.v["central.overview"]({ managerId: "pm" })).toThrow("only Central");
});

test("a broken news table never fails a report or the overview; both are logged", async () => {
  const f = verbs();
  db.run("DROP TABLE central_news");
  expect((await f.report("done", "y")).delivered).toBe("note");
  const out = f.v["central.overview"]({});
  expect(out.projects[0]!.reports).toEqual([]);
  expect("news" in out).toBe(false);
  expect(f.logs.filter((l) => l.includes("central_news"))).toHaveLength(3);
});
