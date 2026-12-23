import type { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { markActor } from "../src/server/access.guard.ts";
import { sync } from "../src/ingest/ingest.service.ts";
import { loadSidebar, saveSidebar } from "../src/server/workspace.sidebar.store.ts";
import { makeChatsModule } from "../src/server/workspace.chats.api.ts";
import { runningReasons } from "../src/server/workspace.chats.busy.ts";
import { TRASH_KEEP_DAYS, trashRoot } from "../src/server/workspace.chats.trash.ts";
import type { ManagerRecord } from "../src/host/host.types.ts";
import { get, makeProject, PORT, RO, RW, TOKEN, BASE } from "./claude.fixture.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
let db: Database | undefined;
afterEach(() => { db?.close(); db = undefined; });

const DAY = 86_400_000;
let seq = 0;
const line = (sid: string, cwd: string, at: number) => JSON.stringify({
  sessionId: sid, type: "assistant", timestamp: new Date(at).toISOString(), uuid: `u-${seq}`, cwd, requestId: `req-${seq}`,
  message: { id: `m-${seq++}`, model: "claude-sonnet-5-5", usage: { input_tokens: 1, output_tokens: 1 }, content: [], stop_reason: "end_turn" },
});
const logPath = (sid: string) => join(ctx.claude, "projects", "-proj", `${sid}.jsonl`);

/** A project with one transcript per `[id, daysAgo]`, synced into the database. */
async function setup(chats: [string, number][]) {
  const p = makeProject(ctx.home);
  db = p.db;
  for (const [sid, ago] of chats) {
    mkdirSync(dirname(logPath(sid)), { recursive: true });
    writeFileSync(logPath(sid), `${line(sid, p.cwd, Date.now() - ago * DAY)}\n`);
    mkdirSync(join(ctx.claude, "projects", "-proj", sid, "subagents"), { recursive: true });
    writeFileSync(join(ctx.claude, "projects", "-proj", sid, "subagents", "agent-a1.jsonl"), `${line(sid, p.cwd, Date.now() - ago * DAY)}\n`);
  }
  await sync(db);
  return p;
}
const ids = (d: Database) => d.query<{ id: string }, []>("SELECT id FROM sessions WHERE id NOT LIKE 's-%' ORDER BY id").all().map((r) => r.id);
const manager = (id: string, status: ManagerRecord["status"], extra: Partial<ManagerRecord> = {}) => ({ id, status, ...extra }) as ManagerRecord;

const mod = (managers: ManagerRecord[] = []) => makeChatsModule(async () => ({ managers }));
const post = async (m: ReturnType<typeof mod>, path: string, body: unknown, o: { agent?: boolean; session?: typeof RW } = {}) => {
  const req = new Request(`${BASE}${path}`, { method: "POST", body: JSON.stringify(body), headers: { origin: BASE, "x-cm-token": TOKEN, "content-type": "application/json" } });
  if (o.agent) markActor(req, "manager:abc");
  const res = await m.write(req, db!, path, o.session ?? RW, PORT);
  return { status: res.status, body: (await res.json()) as any };
};
const T = "/api/workspace/chats/trash";

describe("delete to the trash and undo", () => {
  test("a deleted chat leaves the database and moves to the trash; Undo puts the transcript back and sync reads it again", async () => {
    await setup([["aaaa", 1], ["bbbb", 1]]);
    expect(ids(db!)).toEqual(["aaaa", "bbbb"]);
    const del = await post(mod(), T, { ids: ["aaaa"] });
    expect(del.status).toBe(200);
    expect(del.body.trashed).toEqual(["aaaa"]);
    expect(existsSync(logPath("aaaa"))).toBe(false);
    expect(existsSync(join(trashRoot(), del.body.batch, "files", "-proj", "aaaa.jsonl"))).toBe(true);
    expect(existsSync(join(trashRoot(), del.body.batch, "files", "-proj", "aaaa", "subagents", "agent-a1.jsonl"))).toBe(true); // subagents travel with it
    expect(existsSync(logPath("bbbb"))).toBe(true);
    await sync(db!);
    expect(ids(db!)).toEqual(["bbbb"]); // not read back

    const undo = await post(mod(), "/api/workspace/chats/untrash", { batch: del.body.batch });
    expect(undo.body.sessions).toEqual(["aaaa"]);
    expect(existsSync(logPath("aaaa"))).toBe(true);
    expect(readdirSync(trashRoot())).toEqual([]);
    expect(ids(db!)).toEqual(["aaaa", "bbbb"]); // Undo reads them at once, no wait for the sync tick
    expect((await post(mod(), "/api/workspace/chats/untrash", { batch: del.body.batch })).status).toBe(404); // a batch restores once
  });

  test("a restore never overwrites a live transcript Claude Code recreated: the trashed one comes back beside it", async () => {
    await setup([["aaaa", 1]]);
    const del = await post(mod(), T, { ids: ["aaaa"] });
    writeFileSync(logPath("aaaa"), "{}\n");
    const undo = await post(mod(), "/api/workspace/chats/untrash", { batch: del.body.batch });
    expect(undo.status).toBe(200);
    expect(readFileSync(logPath("aaaa"), "utf8")).toBe("{}\n");
    const beside = readdirSync(join(ctx.claude, "projects", "-proj")).filter((n) => n.startsWith("aaaa.restored-"));
    expect(beside).toHaveLength(1);
    expect(readFileSync(join(ctx.claude, "projects", "-proj", beside[0]!), "utf8")).toContain('"sessionId":"aaaa"');
    expect(existsSync(join(trashRoot(), del.body.batch))).toBe(false);
  });

  test("a transcript restored beside a live copy of the same lines does not count its usage twice", async () => {
    await setup([["aaaa", 1]]);
    const original = readFileSync(logPath("aaaa"), "utf8");
    const tokens = () => db!.query<{ n: number; input: number }, []>("SELECT COUNT(*) AS n, SUM(input) AS input FROM requests WHERE session_id = 'aaaa'").get()!;
    const before = tokens();
    const del = await post(mod(), T, { ids: ["aaaa"] });
    writeFileSync(logPath("aaaa"), original); // Claude Code resumed the chat: the live file carries the same request
    await post(mod(), "/api/workspace/chats/untrash", { batch: del.body.batch });
    await sync(db!);
    expect(readdirSync(join(ctx.claude, "projects", "-proj")).some((n) => n.startsWith("aaaa.restored-"))).toBe(true);
    expect(tokens()).toEqual(before);
    expect(before.n).toBe(2); // the main transcript and its subagent
  });

  test("the next delete purges trash batches older than the keep window and leaves recent ones", async () => {
    await setup([["aaaa", 1], ["bbbb", 1], ["cccc", 1]]);
    const old = await post(mod(), T, { ids: ["aaaa"] });
    const fresh = await post(mod(), T, { ids: ["bbbb"] });
    const mf = join(trashRoot(), old.body.batch, "manifest.json");
    const m = JSON.parse(readFileSync(mf, "utf8"));
    writeFileSync(mf, JSON.stringify({ ...m, at: new Date(Date.now() - (TRASH_KEEP_DAYS + 1) * DAY).toISOString() }));
    await post(mod(), T, { ids: ["cccc"] });
    expect(existsSync(join(trashRoot(), old.body.batch))).toBe(false);
    expect(existsSync(join(trashRoot(), fresh.body.batch))).toBe(true);
  });

  test("a restore that failed midway can be retried: a file already back with no trash copy counts as done, a failed database step is redone", async () => {
    await setup([["aaaa", 1], ["bbbb", 1]]);
    const del = await post(mod(), T, { ids: ["aaaa", "bbbb"] });
    const files = join(trashRoot(), del.body.batch, "files", "-proj");
    renameSync(join(files, "aaaa.jsonl"), logPath("aaaa")); // the first try moved this one, then died
    renameSync(join(files, "aaaa"), join(ctx.claude, "projects", "-proj", "aaaa"));
    const retry = await post(mod(), "/api/workspace/chats/untrash", { batch: del.body.batch });
    expect(retry.status).toBe(200);
    expect(existsSync(logPath("bbbb"))).toBe(true);
    expect(ids(db!)).toEqual(["aaaa", "bbbb"]);
    // database step failed after the moves: files in place, trash copies gone, tombstones still there
    const del2 = await post(mod(), T, { ids: ["aaaa"] });
    renameSync(join(trashRoot(), del2.body.batch, "files", "-proj", "aaaa.jsonl"), logPath("aaaa"));
    renameSync(join(trashRoot(), del2.body.batch, "files", "-proj", "aaaa"), join(ctx.claude, "projects", "-proj", "aaaa"));
    expect((await post(mod(), "/api/workspace/chats/untrash", { batch: del2.body.batch })).status).toBe(200);
    expect(db!.query("SELECT id FROM forgotten_sessions").all()).toEqual([]);
    expect(ids(db!)).toEqual(["aaaa", "bbbb"]);
  });

  test("a chat active in the last two minutes is skipped with the reason (it may be open in a terminal)", async () => {
    const p = await setup([["aaaa", 1]]);
    db!.run("UPDATE sessions SET last_ts = ? WHERE id = 'aaaa'", [new Date().toISOString()]);
    const del = await post(mod(), T, { ids: ["aaaa"] });
    expect(del.status).toBe(200);
    expect(del.body.trashed).toEqual([]);
    expect(del.body.skipped[0].reason).toContain("terminal");
    expect(existsSync(logPath("aaaa"))).toBe(true);
    expect(p.cwd).toBeTruthy();
  });

  test("dryRun runs the same checks but deletes nothing: it names what would go and what would be skipped", async () => {
    await setup([["aaaa", 1]]);
    db!.run("UPDATE sessions SET last_ts = ? WHERE id = 'aaaa'", [new Date().toISOString()]);
    expect((await post(mod(), T, { ids: ["aaaa"], dryRun: true })).body).toMatchObject({ dryRun: true, ids: [], skipped: [{ id: "aaaa" }] });
    db!.run("UPDATE sessions SET last_ts = ? WHERE id = 'aaaa'", [new Date(Date.now() - DAY).toISOString()]);
    expect((await post(mod(), T, { ids: ["aaaa"], dryRun: true })).body).toMatchObject({ dryRun: true, ids: ["aaaa"], skipped: [] });
    expect(ids(db!)).toEqual(["aaaa"]);
    expect(existsSync(logPath("aaaa"))).toBe(true);
  });

  test("a chat with no transcript to keep is skipped, not forgotten", async () => {
    const p = await setup([["aaaa", 1]]);
    db!.run("INSERT INTO sessions (id, project_cwd, last_ts) VALUES ('ghost', ?, ?)", [p.cwd, new Date(Date.now() - 86_400_000).toISOString()]);
    const del = await post(mod(), T, { ids: ["ghost", "../x"] });
    expect(del.body.trashed).toEqual([]);
    expect(del.body.skipped.map((s: any) => s.id)).toEqual(["ghost", "../x"]);
    expect(db!.query("SELECT id FROM sessions WHERE id = 'ghost'").all()).toHaveLength(1);
  });

  test("a chat with a running turn is skipped with the reason and stays; the others still go; an idle manager does not block", async () => {
    await setup([["aaaa", 1], ["bbbb", 1], ["cccc", 1]]);
    const busy = await post(mod([manager("aaaa", "working")]), T, { ids: ["aaaa", "bbbb"] });
    expect(busy.status).toBe(200);
    expect(busy.body.trashed).toEqual(["bbbb"]);
    expect(busy.body.skipped).toEqual([{ id: "aaaa", reason: "it is working" }]);
    expect(existsSync(logPath("aaaa"))).toBe(true);
    const waiting = await post(mod([manager("x", "needs_you", { sessionId: "cccc" })]), T, { ids: ["cccc"] });
    expect(waiting.body.skipped).toEqual([{ id: "cccc", reason: "it is waiting for you" }]); // a /clear-replaced session is found by its live id too
    expect((await post(mod([manager("aaaa", "suspended")]), T, { ids: ["aaaa"] })).status).toBe(200);
    expect(runningReasons([manager("c", "exited")], ["c"]).size).toBe(0);
  });

  test("tolerant: an empty list and an empty archive are a no-op answer; a repeated delete (double click) counts the ids as already deleted", async () => {
    const p = await setup([["aaaa", 1]]);
    expect(await post(mod(), T, { ids: [] })).toEqual({ status: 200, body: { batch: "", trashed: [], skipped: [], more: false } });
    expect((await post(mod(), T, { root: p.cwd, archived: true })).body).toMatchObject({ trashed: [], skipped: [] });
    const [first, second] = await Promise.all([post(mod(), T, { ids: ["aaaa"] }), post(mod(), T, { ids: ["aaaa"] })]);
    expect([first.status, second.status]).toEqual([200, 200]);
    expect([...first.body.trashed, ...second.body.trashed]).toEqual(["aaaa"]);
    expect([...first.body.skipped, ...second.body.skipped]).toEqual([{ id: "aaaa", reason: "already deleted, or not on this computer" }]);
  });

  test("a chat whose transcript sync has not read yet is still deleted (no 409 'only archived sessions'), and Undo brings it back", async () => {
    const p = await setup([["aaaa", 1]]);
    writeFileSync(logPath("fresh"), `${line("fresh", p.cwd, Date.now() - DAY)}\n`); // on disk, not in the database yet
    utimesSync(logPath("fresh"), new Date(Date.now() - DAY), new Date(Date.now() - DAY)); // written a day ago
    const del = await post(mod(), T, { ids: ["fresh"] });
    expect(del.status).toBe(200);
    expect(del.body.trashed).toEqual(["fresh"]);
    expect(existsSync(logPath("fresh"))).toBe(false);
    expect(db!.query("SELECT id FROM forgotten_sessions WHERE id = 'fresh'").all()).toHaveLength(1);
    expect((await post(mod(), "/api/workspace/chats/untrash", { batch: del.body.batch })).status).toBe(200);
    expect(existsSync(logPath("fresh"))).toBe(true);
  });

  test("an unsynced chat whose transcript was written a moment ago is skipped (it may run in a terminal); dryRun names chats with no transcript yet", async () => {
    const p = await setup([["aaaa", 1]]);
    writeFileSync(logPath("live1"), `${line("live1", p.cwd, Date.now())}\n`); // no sessions row, written now
    const del = await post(mod(), T, { ids: ["live1"] });
    expect(del.body).toMatchObject({ trashed: [], skipped: [{ id: "live1", reason: "it was active a moment ago and may be open in a terminal" }] });
    expect(existsSync(logPath("live1"))).toBe(true);
    expect((await post(mod(), T, { ids: ["aaaa", "nomsg"], dryRun: true })).body).toEqual({ dryRun: true, ids: ["aaaa", "nomsg"], skipped: [], empty: ["nomsg"] });
  });

  test("only the owner deletes: an agent and a read-only page are refused", async () => {
    await setup([["aaaa", 1]]);
    const agent = await post(mod(), T, { ids: ["aaaa"] }, { agent: true });
    expect(agent.status).toBe(403);
    expect(agent.body.error).toContain("Only the owner");
    expect((await post(mod(), T, { ids: ["aaaa"] }, { session: RO })).status).toBe(403);
    expect(existsSync(logPath("aaaa"))).toBe(true);
  });
});

describe("clean up", () => {
  const cleanup = async (root: string, managers: ManagerRecord[] = []) =>
    (await (await get(mod(managers), db!, `/api/workspace/chats/cleanup?root=${encodeURIComponent(root)}`)).json()) as any;

  test("counts chats idle for 7 and 30 days, spares live and pinned ones, and archive-stale archives exactly those", async () => {
    const p = await setup([["new1", 1], ["old10", 10], ["old40", 40], ["live40", 40], ["pin40", 40]]);
    saveSidebar({ ...loadSidebar().doc, pinnedChats: ["pin40"] }, "none");
    const live = [manager("live40", "suspended")];
    const before = await cleanup(p.cwd, live);
    expect(before.sample[7].map((s: { id: string }) => s.id)).toEqual(["old10", "old40"]); // named, newest first
    expect(before.sample[7][0].title).toBeString();
    expect(before).toMatchObject({ stale: { 7: 2, 30: 1 }, archived: 0 }); // new1 too fresh; live40, pin40 spared; s-proj has no cwd age issue
    const done = await post(mod(live), "/api/workspace/chats/archive-stale", { root: p.cwd, days: 30 });
    expect(done.body.ids).toEqual(["old40"]);
    expect(await cleanup(p.cwd, live)).toMatchObject({ stale: { 7: 1, 30: 0 }, sample: { 30: [] }, archived: 1 });
    expect((await post(mod(), "/api/workspace/chats/archive-stale", { root: p.cwd, days: 0 })).status).toBe(400);
  });

  test("empty archive moves every archived chat to one trash batch, and Undo restores them together", async () => {
    const p = await setup([["a1", 3], ["a2", 3], ["keep", 3]]);
    await post(mod(), "/api/workspace/chats/archive-stale", { root: p.cwd, days: 1 });
    db!.run("UPDATE sessions SET archived_at = NULL WHERE id = 'keep'");
    const empty = await post(mod(), T, { root: p.cwd, archived: true });
    expect([...empty.body.trashed].sort()).toEqual(["a1", "a2"]);
    expect(existsSync(logPath("keep"))).toBe(true);
    await post(mod(), "/api/workspace/chats/untrash", { batch: empty.body.batch });
    await sync(db!);
    expect(ids(db!)).toEqual(["a1", "a2", "keep"]);
    const archived = db!.query<{ id: string }, []>("SELECT id FROM sessions WHERE archived_at IS NOT NULL AND id NOT LIKE 's-%' ORDER BY id").all();
    expect(archived.map((r) => r.id)).toEqual(["a1", "a2"]); // Undo keeps the archive mark; keep stays active
  });
});
