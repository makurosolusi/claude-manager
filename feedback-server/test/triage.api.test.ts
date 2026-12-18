import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { SPAM_BURST_MAX } from "../src/config.ts";
import { ADMIN, makeServer } from "./helpers.ts";
import { seed } from "./items.helpers.ts";

// One server per test, made before it and closed after it: the last test leaves no data dir behind.
let s: ReturnType<typeof makeServer>;
beforeEach(() => { s = makeServer(); });
afterEach(() => s.close());

let n = 0;
/** Submits one report from a fresh address (the per-address limits stay out of the way unless `ip` is given). */
async function submit(f: Record<string, unknown>, ip = `10.0.0.${++n}`) {
  const r = await s.call("POST", "/v1/feedback", { body: { kind: "bug", ...f }, ip });
  expect(r.status).toBe(200);
  return ((await r.json()) as { id: number; duplicate: boolean }).id;
}
const item = async (id: number) => (await (await s.call("GET", `/v1/admin/items/${id}`, { token: ADMIN })).json()) as Record<string, any>;
const audit = async (q = "") => (await (await s.call("GET", `/v1/admin/audit${q}`, { token: ADMIN })).json()) as { entries: Record<string, any>[]; nextBefore: number | null };
const patch = (id: number, body: unknown) => s.call("PATCH", `/v1/admin/items/${id}`, { token: ADMIN, body });
const addRule = async (match: unknown, action: unknown) => (await (await s.call("POST", "/v1/admin/rules", { token: ADMIN, body: { match, action } })).json()) as { id: number };

describe("near-duplicates", () => {
  test("a similar report joins the group of the best match; a different one and another project do not", async () => {
    const a = await submit({ title: "Sync button does nothing on the settings page", project: "p" });
    const b = await submit({ title: "Sync button does nothing on settings page", project: "p" });
    const c = await submit({ title: "Totally unrelated question about billing invoices", project: "p" });
    const d = await submit({ title: "Sync button does nothing on the settings page", project: "other", fingerprint: "otherfp1" });
    expect((await item(a)).groupId).toBe(a);
    expect((await item(b)).groupId).toBe(a);
    expect((await item(c)).groupId).toBeNull();
    expect((await item(d)).groupId).toBeNull();
    // a third joins the same group (the root), not a new one
    const e = await submit({ title: "Sync button does nothing on the settings page now", project: "p" });
    expect((await item(e)).groupId).toBe(a);
    const list = (await (await s.call("GET", `/v1/admin/items?groupId=${a}`, { token: ADMIN })).json()) as { items: { id: number }[] };
    expect(list.items.map((i) => i.id).sort()).toEqual([a, b, e]);
    const log = await audit(`?itemId=${b}`);
    expect(log.entries.find((x) => x.action === "group")).toMatchObject({ actor: "system", detail: { with: a, groupId: a } });
  });
});

describe("merge", () => {
  test("folds counts and occurrences, keeps the newest text, trashes the sources and audits", async () => {
    const a = seed(s.db, { title: "old title", body: "old body", project: "p", count: 2, createdAt: 100 });
    const b = seed(s.db, { title: "newest title", body: "newest body", project: "p", count: 3, createdAt: 300 });
    const c = seed(s.db, { title: "middle", project: "p", count: 1, createdAt: 200 });
    s.db.query("INSERT INTO occurrence (feedback_id, body, cm_version, os, device, created_at) VALUES (?,?,?,?,?,?)").run(b, "b-occ", "1", "x", "phone", 301);
    const r = await s.call("POST", "/v1/admin/items/merge", { token: ADMIN, body: { into: a, ids: [b, c, a] } });
    expect(r.status).toBe(200);
    const out = (await r.json()) as { merged: number; count: number; item: Record<string, any> };
    expect(out).toMatchObject({ merged: 2, count: 6 });
    expect(out.item).toMatchObject({ id: a, title: "newest title", body: "newest body", count: 6, groupId: a });
    expect((await item(b)).status).toBe("trashed");
    expect((await item(b)).groupId).toBe(a);
    // nothing is lost: b's report, c's report, b's own occurrence and the replaced text of a (title and body)
    const occ = (s.db.query("SELECT body FROM occurrence WHERE feedback_id = ? ORDER BY id").all(a) as { body: string }[]).map((o) => o.body);
    expect(occ.length).toBe(4);
    expect(occ).toEqual(expect.arrayContaining(["b-occ", "newest body", "old title\n\nold body"]));
    expect(s.db.query("SELECT merged_into FROM feedback WHERE id = ?").get(b)).toEqual({ merged_into: a });
    const log = await audit(`?itemId=${a}`);
    expect(log.entries[0]).toMatchObject({ actor: "admin", action: "merge", detail: { ids: [b, c], count: 6, titleFrom: b } });
  });
  test("refuses other projects, missing and trashed items, and a bad body", async () => {
    const a = seed(s.db, { project: "p" });
    const o = seed(s.db, { project: "q" });
    const t = seed(s.db, { project: "p", status: "trashed", trashedAt: 1 });
    const call = (body: unknown) => s.call("POST", "/v1/admin/items/merge", { token: ADMIN, body });
    expect((await call({ into: a, ids: [o] })).status).toBe(409);
    expect((await call({ into: a, ids: [t] })).status).toBe(404);
    expect((await call({ into: a, ids: [9999] })).status).toBe(404);
    expect((await call({ into: 9999, ids: [a] })).status).toBe(404);
    expect((await call({ into: a, ids: [a] })).status).toBe(400);
    expect((await call({ into: a, ids: [] })).status).toBe(400);
    expect((await call({ ids: [a] })).status).toBe(400);
    expect((await item(a)).count).toBe(1);
  });
});

describe("category, priority and assignment", () => {
  test("a submit gets a category and priority from the tables", async () => {
    const a = await submit({ title: "App crashes on start", body: "Error: x\n    at run (src/a.ts:1:2)" });
    expect(await item(a)).toMatchObject({ category: "crash", priority: "p1" });
    const b = await submit({ kind: "idea", title: "Add a dark theme picker" });
    expect(await item(b)).toMatchObject({ category: "ui", priority: "p3" });
  });
  test("an item of a project with owners is assigned to the first owner; others stay unassigned", async () => {
    await s.reader("alice", ["p"]);
    await s.reader("bob", ["p"]);
    expect((await s.call("PUT", "/v1/admin/owners/p", { token: ADMIN, body: { tokens: ["bob", "alice"] } })).status).toBe(200);
    const a = await submit({ title: "owned report", project: "p" });
    const b = await submit({ title: "unowned report", project: "z" });
    expect((await item(a)).assignedTo).toBe("alice");
    expect((await item(b)).assignedTo).toBeNull();
  });
  test("the admin can edit category, priority and assignee (null clears) and it is audited", async () => {
    const a = await submit({ title: "plain report" });
    const r = await patch(a, { category: "perf", priority: "p1", assignedTo: "me" });
    expect(await r.json()).toMatchObject({ category: "perf", priority: "p1", assignedTo: "me" });
    expect((await (await patch(a, { assignedTo: null })).json() as any).assignedTo).toBeNull();
    expect((await patch(a, { category: "nope" })).status).toBe(400);
    const edits = (await audit(`?itemId=${a}`)).entries.filter((e) => e.action === "edit");
    expect(edits.length).toBe(2);
    const list = (await (await s.call("GET", "/v1/admin/items?category=perf&priority=p1", { token: ADMIN })).json()) as { items: { id: number }[] };
    expect(list.items.map((i) => i.id)).toEqual([a]);
    expect((await s.call("GET", "/v1/admin/items?priority=p9", { token: ADMIN })).status).toBe(400);
  });
});

describe("spam", () => {
  test("more than 3 links sets spam, audited, and the admin can undo it through PATCH and bulk", async () => {
    const links = "https://a.io https://b.io https://c.io https://d.io";
    const ok = await submit({ title: "three links", body: "https://a.io https://b.io https://c.io" });
    const a = await submit({ title: "buy now", body: links });
    const b = await submit({ title: "buy now too", body: links, fingerprint: "spamfp02" });
    expect((await item(ok)).status).toBe("new");
    expect((await item(a)).status).toBe("spam");
    expect((await audit(`?itemId=${a}`)).entries[0]).toMatchObject({ actor: "system", action: "spam", detail: { reason: "links" } });
    expect(((await (await patch(a, { status: "new" })).json()) as any).status).toBe("new");
    const r = await s.call("POST", "/v1/admin/items/bulk", { token: ADMIN, body: { ids: [b], action: "status", status: "new" } });
    expect(await r.json()).toEqual({ action: "status", affected: 1 });
    expect((await item(b)).status).toBe("new");
    expect((await audit(`?itemId=${b}`)).entries.map((e) => e.action)).toEqual(["spam-undo", "spam"]);
  });
  const statusOf = async (ids: number[]) => Promise.all(ids.map(async (id) => (await item(id)).status));
  test("near-identical reports from one address in a burst set spam; spam is never deleted by the server", async () => {
    const base = Array.from({ length: 30 }, (_, i) => `word${i}`).join(" ");
    const ids: number[] = [];
    for (let i = 0; i < 10; i++) ids.push(await submit({ title: "same report", body: `${base} extra${i}`, fingerprint: `burstfp${i}x` }, "9.9.9.9"));
    const statuses = await statusOf(ids);
    expect(statuses.slice(0, SPAM_BURST_MAX)).toEqual(Array(SPAM_BURST_MAX).fill("new"));
    expect(statuses.slice(SPAM_BURST_MAX)).toEqual(["spam", "spam"]);
    expect((await audit(`?itemId=${ids[SPAM_BURST_MAX]}`)).entries.find((e) => e.action === "spam")).toMatchObject({ detail: { reason: "burst" } });
    expect(s.db.query("SELECT COUNT(*) AS n FROM feedback WHERE status = 'spam'").get()).toEqual({ n: 2 });
  });
  test("a queue flush of 15 different reports from one address is not spam", async () => {
    const topics = ["sync", "login", "export", "theme", "doctor", "update", "token", "budget", "backup", "search", "paste", "scroll", "agent", "log", "keys"];
    const ids: number[] = [];
    for (const t of topics) ids.push(await submit({ title: `${t} problem`, body: `the ${t} feature behaves oddly when I use ${t} twice in a row on my machine`, fingerprint: `flush-${t}-x` }, "8.8.8.8"));
    expect((await statusOf(ids)).every((x) => x === "new")).toBe(true);
  });
  test("spam keeps its group and assignee, so undoing it leaves a complete item", async () => {
    await s.reader("alice", ["p"]);
    await s.call("PUT", "/v1/admin/owners/p", { token: ADMIN, body: { tokens: ["alice"] } });
    const long = "Sync button does nothing on the settings page after I log in again and wait for the spinner to stop";
    const first = await submit({ title: long, project: "p" });
    const spam = await submit({ title: long, project: "p", fingerprint: "dupspamfp1", body: "https://a.io https://b.io https://c.io https://d.io" });
    expect(await item(spam)).toMatchObject({ status: "spam", groupId: first, assignedTo: "alice" });
  });
  test("a browser stack trace with many localhost frames is a p1 crash, not spam", async () => {
    const frames = Array.from({ length: 6 }, (_, i) => `    at fn${i} (http://localhost:3000/static/app.js:${i + 1}:5)`).join("\n");
    const id = await submit({ title: "TypeError in the console", body: `TypeError: x is undefined\n${frames}\nsee http://localhost:3000/a http://127.0.0.1:3000/b http://[::1]:3000/c http://localhost:3000/d` });
    expect(await item(id)).toMatchObject({ status: "new", category: "crash", priority: "p1" });
    const traceWithLinks = await submit({ title: "Trace with docs", body: `Error: x\n    at run (/app/src/a.ts:1:2)\nhttps://a.io https://b.io https://c.io https://d.io`, fingerprint: "traceflinks" });
    expect((await item(traceWithLinks)).status).toBe("new");
  });
});

describe("triage failure and merged restore", () => {
  test("a triage error rolls back its writes and the submit still succeeds as a plain new item", async () => {
    s.db.query("INSERT INTO rule (match_json, action_json, enabled, created_at) VALUES ('not json', '{}', 1, 1)").run();
    const warns: string[] = [];
    const real = console.warn;
    console.warn = (m: string) => { warns.push(m); };
    try {
      const id = await submit({ title: "App crashes on start", body: "https://a.io https://b.io https://c.io https://d.io SECRET-BODY-TEXT" });
      expect(await item(id)).toMatchObject({ status: "new", category: null, priority: null, groupId: null });
      expect(s.db.query("SELECT COUNT(*) AS n FROM audit").get()).toEqual({ n: 0 });
    } finally {
      console.warn = real;
    }
    expect(warns.length).toBe(1);
    expect(warns[0]).toContain("triage failed");
    expect(warns[0]).not.toContain("SECRET-BODY-TEXT");
  });
  test("a merged source cannot be restored (409), by restore, bulk, PATCH, and stays in the trash", async () => {
    const a = seed(s.db, { project: "p", createdAt: 100 });
    const b = seed(s.db, { project: "p", createdAt: 200 });
    const plain = seed(s.db, { project: "p", status: "trashed", trashedAt: 1, trashedFrom: "new" });
    expect((await s.call("POST", "/v1/admin/items/merge", { token: ADMIN, body: { into: a, ids: [b] } })).status).toBe(200);
    const restore = await s.call("POST", "/v1/admin/items/restore", { token: ADMIN, body: { ids: [b] } });
    expect(restore.status).toBe(409);
    expect(await restore.json()).toMatchObject({ code: "merged", ids: [b] });
    expect((await s.call("POST", "/v1/admin/items/bulk", { token: ADMIN, body: { ids: [b], action: "restore" } })).status).toBe(409);
    expect((await s.call("POST", "/v1/admin/items/bulk", { token: ADMIN, body: { ids: [b], action: "status", status: "new" } })).status).toBe(409);
    expect((await patch(b, { status: "new" })).status).toBe(409);
    const legacy = await s.call("PATCH", `/v1/feedback/${b}`, { token: ADMIN, body: { status: "new" } });
    expect(legacy.status).toBe(409);
    expect(await legacy.json()).toMatchObject({ code: "merged", ids: [b] });
    expect((await item(b)).status).toBe("trashed");
    // an ordinary trashed item still restores, even in the same call as nothing merged
    expect(await (await s.call("POST", "/v1/admin/items/restore", { token: ADMIN, body: { ids: [plain] } })).json()).toEqual({ restored: 1 });
  });
});

describe("rules", () => {
  test("create, list with pagination, toggle, delete; bad bodies are 400", async () => {
    const r1 = await addRule({ kind: "bug" }, { priority: "p1" });
    const r2 = await addRule({ textContains: "invoice" }, { label: "billing" });
    const r3 = await addRule({ project: "p" }, { assign: "carol" });
    const page = (await (await s.call("GET", "/v1/admin/rules?limit=2", { token: ADMIN })).json()) as { rules: { id: number; enabled: boolean }[]; nextAfter: number | null };
    expect(page.rules.map((r) => r.id)).toEqual([r1.id, r2.id]);
    expect(page.nextAfter).toBe(r2.id);
    const rest = (await (await s.call("GET", `/v1/admin/rules?limit=2&after=${page.nextAfter}`, { token: ADMIN })).json()) as { rules: { id: number }[]; nextAfter: number | null };
    expect(rest).toEqual({ rules: [expect.objectContaining({ id: r3.id })], nextAfter: null });
    expect(await (await s.call("PATCH", `/v1/admin/rules/${r1.id}`, { token: ADMIN, body: { enabled: false } })).json()).toMatchObject({ id: r1.id, enabled: false });
    expect((await s.call("DELETE", `/v1/admin/rules/${r3.id}`, { token: ADMIN })).status).toBe(200);
    expect((await s.call("DELETE", `/v1/admin/rules/${r3.id}`, { token: ADMIN })).status).toBe(404);
    expect((await s.call("PATCH", "/v1/admin/rules/9999", { token: ADMIN, body: { enabled: true } })).status).toBe(404);
    for (const body of [{ match: {}, action: { priority: "p1" } }, { match: { kind: "bug" }, action: {} }, { match: { kind: "x" }, action: { priority: "p1" } }, { match: { kind: "bug" }, action: { priority: "p9" } }, { match: { nope: 1 }, action: { label: "a" } }, { match: { kind: "bug" }, action: { status: "done" } }, {}]) {
      expect((await s.call("POST", "/v1/admin/rules", { token: ADMIN, body })).status).toBe(400);
    }
    const actions = (await audit()).entries.map((e) => e.action);
    expect(actions).toEqual(expect.arrayContaining(["rule-create", "rule-toggle", "rule-delete"]));
  });
  test("enabled rules apply on submit in creation order, each application is audited, disabled ones do not", async () => {
    await s.reader("dave", ["p"]);
    const first = await addRule({ kind: "bug", textContains: "INVOICE" }, { category: "docs", priority: "p3", label: "billing" });
    const second = await addRule({ category: "docs" }, { priority: "p1", assign: "erin" }); // sees the category the first rule set
    const off = await addRule({ kind: "bug" }, { label: "never" });
    await s.call("PATCH", `/v1/admin/rules/${off.id}`, { token: ADMIN, body: { enabled: false } });
    const spamRule = await addRule({ textContains: "viagra" }, { status: "spam" });
    const a = await submit({ title: "Invoice total is wrong", project: "p" });
    expect(await item(a)).toMatchObject({ category: "docs", priority: "p1", assignedTo: "erin", labels: ["billing"], status: "new" });
    const rules = (await audit(`?itemId=${a}`)).entries.filter((e) => e.action === "rule").reverse();
    expect(rules.map((e) => e.actor)).toEqual([`rule:${first.id}`, `rule:${second.id}`]);
    expect(rules[0]!.detail).toEqual({ action: { category: "docs", priority: "p3", label: "billing" } });
    const b = await submit({ title: "viagra offer" });
    expect((await item(b)).status).toBe("spam");
    expect((await audit(`?itemId=${b}`)).entries[0]).toMatchObject({ actor: `rule:${spamRule.id}`, action: "rule" });
  });
});

describe("stats, suggestions and audit paging", () => {
  test("stats count by status, category, priority and project for 7 and 30 days", async () => {
    const day = 86_400_000;
    const now = Date.now();
    const insert = (p: Record<string, any>) => s.db.query("UPDATE feedback SET category = ?, priority = ? WHERE id = ?").run(p.category, p.priority, seed(s.db, p));
    insert({ status: "new", project: "a", createdAt: now - day, category: "bug", priority: "p2" });
    insert({ status: "new", project: "a", createdAt: now - 10 * day, category: "ui", priority: "p3" });
    insert({ status: "done", project: "b", createdAt: now - 20 * day, category: null, priority: "p1" });
    insert({ status: "done", project: "b", createdAt: now - 45 * day, category: "bug", priority: "p1" });
    const r = await s.call("GET", "/v1/admin/stats", { token: ADMIN });
    const st = (await r.json()) as Record<string, any>;
    expect(st.windows).toEqual([7, 30]);
    expect(st.total).toEqual({ d7: 1, d30: 3 });
    expect(st.byStatus).toEqual([{ key: "new", d7: 1, d30: 2 }, { key: "done", d7: 0, d30: 1 }]);
    expect(st.byCategory).toEqual(expect.arrayContaining([{ key: "bug", d7: 1, d30: 1 }, { key: "ui", d7: 0, d30: 1 }, { key: "none", d7: 0, d30: 1 }]));
    expect(st.byPriority).toEqual(expect.arrayContaining([{ key: "p1", d7: 0, d30: 1 }, { key: "p2", d7: 1, d30: 1 }]));
    expect(st.byProject).toEqual([{ key: "a", d7: 1, d30: 2 }, { key: "b", d7: 0, d30: 1 }]);
  });
  test("suggestions list ready-made clean filters that the clean preview accepts", async () => {
    const day = 86_400_000;
    const old = Date.now() - 20 * day;
    seed(s.db, { status: "spam", updatedAt: old, createdAt: old });
    seed(s.db, { status: "spam", updatedAt: old, createdAt: old });
    seed(s.db, { status: "spam", updatedAt: Date.now(), createdAt: Date.now() });
    seed(s.db, { status: "done", updatedAt: Date.now() - 100 * day, createdAt: 1 });
    const sg = (await (await s.call("GET", "/v1/admin/suggestions", { token: ADMIN })).json()) as { suggestions: { id: string; count: number; filter: unknown }[] };
    expect(sg.suggestions.map((x) => [x.id, x.count])).toEqual([["spam-old", 2], ["done-old", 1]]);
    for (const x of sg.suggestions) {
      const p = (await (await s.call("POST", "/v1/admin/clean", { token: ADMIN, body: { filter: x.filter, dryRun: true } })).json()) as { count: number };
      expect(p.count).toBe(x.count);
    }
  });
  test("audit is paginated newest first and filtered by item", async () => {
    const a = await submit({ title: "audit one", body: "https://a.io https://b.io https://c.io https://d.io" });
    for (let i = 0; i < 5; i++) await patch(a, { category: i % 2 ? "ui" : "perf" });
    const p1 = await audit(`?itemId=${a}&limit=4`);
    expect(p1.entries.length).toBe(4);
    expect(p1.nextBefore).toBe(p1.entries[3]!.id);
    const p2 = await audit(`?itemId=${a}&limit=4&before=${p1.nextBefore}`);
    expect(p2.entries.length).toBe(2);
    expect(p2.nextBefore).toBeNull();
    expect(p2.entries.at(-1)!.action).toBe("spam");
    const other = await submit({ title: "second unrelated item" });
    expect((await audit(`?itemId=${other}`)).entries.every((e) => e.itemId === other)).toBe(true);
    expect((await s.call("GET", "/v1/admin/audit?itemId=abc", { token: ADMIN })).status).toBe(400);
    expect((await s.call("GET", "/v1/admin/audit?limit=0", { token: ADMIN })).status).toBe(400);
  });
});

describe("auth: every new route is admin only", () => {
  const routes: [string, string, unknown?][] = [
    ["POST", "/v1/admin/items/merge", { into: 1, ids: [2] }],
    ["GET", "/v1/admin/rules"],
    ["POST", "/v1/admin/rules", { match: { kind: "bug" }, action: { priority: "p1" } }],
    ["PATCH", "/v1/admin/rules/1", { enabled: false }],
    ["DELETE", "/v1/admin/rules/1"],
    ["GET", "/v1/admin/stats"],
    ["GET", "/v1/admin/audit"],
    ["GET", "/v1/admin/suggestions"],
  ];
  test("401 without a token, 403 for a reader, nothing changes", async () => {
    const reader = await s.reader("rdr", ["*"]);
    for (const [method, path, body] of routes) {
      expect((await s.call(method, path, { body })).status).toBe(401);
      expect((await s.call(method, path, { token: reader, body })).status).toBe(403);
    }
    expect(s.db.query("SELECT COUNT(*) AS n FROM rule").get()).toEqual({ n: 0 });
    expect(s.db.query("SELECT COUNT(*) AS n FROM audit").get()).toEqual({ n: 0 });
  });
});
