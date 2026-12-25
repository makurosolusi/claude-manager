import { afterEach, beforeAll, afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { requestsPage } from "../src/board/requests.host.ts";
import { applyConfig } from "../src/config/config.apply.ts";
import { hiddenBuild } from "../src/projects/projects.hidden.ts";
import { makeTasksModule } from "../src/server/tasks.api.ts";
import { matchesSearch, SEARCH_MAX, searchWords } from "../src/tasks/search.match.ts";
import { openTasksDb } from "../src/tasks/tasks.db.ts";
import { capture, fileRows } from "../src/tasks/tasks.inbox.ts";
import { listTasks } from "../src/tasks/tasks.store.ts";
import { useCardSearch } from "../src/web/components/search.results.tsx";
import { readPageOne, requestsState, resetRequests, searchKey, takePage } from "../src/web/lib/requests.store.ts";
import { useTempHome } from "./test.home.ts";
import { installTinyDom, markupOf, press, tinyBox } from "./tiny.dom.helpers.ts";

const home = useTempHome();
const CHAT = "aaaaaaaa-0000-4000-8000-000000000001"; // test-only
const NOW = Date.parse("2026-12-20T12:00:00Z"); // test-only
const DAY = 86_400_000;

function setup() {
  const db = openTasksDb(join(home.app, "tasks", "tasks.db"));
  let n = 0;
  const say = (text: string, at: number, project = "-p", cwd = "/p") => capture(db, { managerId: CHAT, project, cwd, uuid: `s${++n}`, text, channel: "web" }, at).id!;
  const ask = (title: string, at: number, text = title, project = "-p", cwd = "/p") =>
    fileRows({ db, now: () => at }, { ids: [say(text, at, project, cwd)], action: "task", title, force: true, by: "manager:test" }).task!;
  const page = (a: Record<string, unknown>, hidden: string[] = []) => requestsPage(db, () => null, { project: "-p", tz: "UTC", ...a }, NOW, hidden);
  return { db, ask, say, page };
}
const keys = (p: ReturnType<typeof requestsPage>) => [...p.days.flatMap((d) => d.rows), ...(p.openEarlier ?? [])].map((r) => r.key);

describe("the search rule", () => {
  test("every word, any order and case, and the number in three spellings", () => {
    const hit = (q: string) => matchesSearch(searchWords(q), 1553, "Add a Search box", "find it");
    expect(["box search", "SEARCH add", "T-1553", "t1553", "1553", "  "].map(hit)).toEqual([true, true, true, true, true, true]);
    expect(["search missing", "T-1554"].map(hit)).toEqual([false, false]);
    expect(searchWords("a".repeat(SEARCH_MAX + 50))[0]).toHaveLength(SEARCH_MAX);
  });

  test("the task list reads title, body and number, and takes wildcards as text", () => {
    const s = setup();
    const a = s.ask("make the export 100% right", NOW);
    const b = s.ask("fix the header", NOW + 1);
    s.db.run("UPDATE tasks SET body = 'the logo overlaps' WHERE id = ?", [b.id]);
    const ids = (q: string) => listTasks(s.db, { q }).items.map((t) => t.id);
    expect(ids("right export")).toEqual([a.id]);
    expect(ids("overlaps header")).toEqual([b.id]);
    expect([ids(`T-${a.id}`), ids(`t${a.id}`)]).toEqual([[a.id], [a.id]]);
    expect(ids("100%")).toEqual([a.id]);
    expect([ids("%"), ids("_")]).toEqual([[a.id], []]);
  });
});

describe("letters outside ASCII", () => {
  test("the task list takes any case, as the page does", () => {
    const s = setup();
    const a = s.ask("Über den Export reden", NOW);
    const b = s.ask("Привет from the header", NOW + 1);
    const c = s.ask("show the ÜBERSICHT [a*?] page", NOW + 2);
    const ids = (q: string) => listTasks(s.db, { q }).items.map((t) => t.id);
    expect([ids("über"), ids("ÜBER")]).toEqual([[c.id, a.id], [c.id, a.id]]);
    expect([ids("привет"), ids("ПРИВЕТ header")]).toEqual([[b.id], [b.id]]);
    expect([ids("übersicht [a*?]"), ids("ü*"), ids("ü?")]).toEqual([[c.id], [], []]);
  });
});

describe("a word naming a task number", () => {
  test("matches the number from its start, a bare one also inside texts", () => {
    const hit = (q: string, id: number, title = "fix it") => matchesSearch(searchWords(q), id, title);
    expect([hit("nomor 5", 58, "nomor 49"), hit("nomor 5", 65, "nomor 49"), hit("nomor 5", 65, "nomor 5")]).toEqual([true, false, true]);
    expect([1, 10, 21].map((id) => hit("T-1", id))).toEqual([true, true, false]);
    expect([hit("#2", 21), hit("t2", 12)]).toEqual([true, false]);
  });

  test("the list asks the database the same way", () => {
    const s = setup();
    for (let i = 1; i <= 21; i++) s.ask(`plain numbered work ${"x".repeat(i)}`, NOW + i);
    const ids = (q: string) => listTasks(s.db, { q, limit: 100 }).items.map((t) => t.id).sort((a, b) => a - b);
    expect(ids("T-1")).toEqual([1, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19]);
    expect(ids("#2")).toEqual([2, 20, 21]);
  });
});

describe("tasks.requests with q", () => {
  test("finds old and closed requests by his own words and counts only the matches", () => {
    const s = setup();
    const old = s.ask("add export button", NOW - 90 * DAY, "please give me a spreadsheet download");
    s.db.run("UPDATE tasks SET status = 'done' WHERE id = ?", [old.id]);
    for (let i = 0; i < 40; i++) s.ask(`other work ${i}`, NOW - i * 60_000);
    const open = s.say("spreadsheet colours too", NOW - 80 * DAY);
    const p = s.page({ q: "spreadsheet" });
    expect(keys(p)).toEqual([`M:${open}`, `T:${old.id}`]);
    expect(p).toMatchObject({ matched: 2, next: null, closed: { done: 1, cancelled: 0 } });
    expect(keys(s.page({ q: `t${old.id} spreadsheet` }))).toEqual([`T:${old.id}`]);
    expect(s.page({}).matched).toBeUndefined();
  });

  test("a hidden project stays hidden", async () => {
    const s = setup();
    s.ask("change banner colour", NOW);
    s.ask("keep secret banner", NOW, "keep secret banner", "-hidden", "/hidden");
    await applyConfig(hiddenBuild(["/hidden"]));
    const p = requestsPage(s.db, () => null, { all: true, tz: "UTC", q: "banner" }, NOW, ["/hidden"]);
    expect(p.matched).toBe(1);
    expect(keys(p)).toHaveLength(1);
  });

  test("the API passes q on, cut to its cap", async () => {
    const seen: unknown[] = [];
    const api = makeTasksModule(async (req) => (seen.push(req.args), { days: [], next: null }));
    const url = new URL(`http://x/api/tasks/requests?all=1&tz=UTC&q=${"a".repeat(SEARCH_MAX + 9)}`);
    await api.read!(null as never, url, new Request(url, { headers: { "X-CM-Token": "t" } }), { token: "t" } as never);
    expect(seen).toMatchObject([{ all: true, q: "a".repeat(SEARCH_MAX) }]);
  });
});

describe("the page's copy of a search", () => {
  const realFetch = globalThis.fetch;
  afterEach(() => { resetRequests(); globalThis.fetch = realFetch; });
  const row = (id: number, title: string) => ({ key: `T:${id}`, id, title, label: null, state: "next", askedAt: NOW });

  test("it never replaces the plain list, and an older host's unfiltered page is filtered here", async () => {
    takePage("/p", { days: [{ day: "2026-12-20", rows: [row(1, "header")] as never, talks: [] }], next: null });
    globalThis.fetch = (async (url: string) => url === "/api/session" ? Response.json({ token: "tok" }) : Response.json({
      days: [{ day: "2026-12-20", rows: [row(1, "header"), row(2, "footer")], talks: [] }], next: null, closed: { done: 9, cancelled: 0 },
    })) as unknown as typeof fetch;
    const key = searchKey("/p", "footer");
    await readPageOne(key);
    expect(requestsState(key).days[0]!.rows.map((r) => r.key)).toEqual(["T:2"]);
    expect(requestsState(key).closed).toBeUndefined();
    expect(requestsState("/p").days[0]!.rows.map((r) => r.key)).toEqual(["T:1"]);
    expect(searchKey("/p", "   ")).toBe("/p");
  });
});

describe("the card's search button", () => {
  let restore = () => {};
  beforeAll(() => { restore = installTinyDom(); });
  afterAll(() => restore());

  test("the box is only there while open", async () => {
    const box = tinyBox();
    const element = Object.getPrototypeOf(box) as { focus?: () => void };
    element.focus = () => {};
    const Card = () => {
      const search = useCardSearch("Search tasks");
      return createElement("div", null, search.button, search.field);
    };
    const root = createRoot(box);
    flushSync(() => root.render(createElement(Card)));
    expect(markupOf(box)).not.toContain("<INPUT");
    flushSync(() => press(box, "Search tasks"));
    expect(markupOf(box)).toContain("<INPUT");
    expect(markupOf(box)).toContain('aria-pressed="true"');
    flushSync(() => press(box, "Search tasks"));
    expect(markupOf(box)).not.toContain("<INPUT");
    flushSync(() => root.unmount());
    // React still has work queued that reads `window`.
    await new Promise((r) => setTimeout(r, 0));
    delete element.focus;
  });
});
