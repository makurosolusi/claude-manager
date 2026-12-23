import type { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { HostCallError, HostDownError } from "../src/host/host.client.ts";
import type { HostCall, ManagerRecord } from "../src/host/host.types.ts";
import { sync } from "../src/ingest/ingest.service.ts";
import { markActor } from "../src/server/access.guard.ts";
import { routeSessionsWrite } from "../src/server/sessions.api.ts";
import { makeChatsModule } from "../src/server/workspace.chats.api.ts";
import { CLOSE_AFTER_MS, closeArchivedTick, closingChats, closingPath } from "../src/server/workspace.chats.closing.ts";
import { ACTION_TOAST_MS } from "../src/web/components/workspace.toast.tsx";
import { BASE, makeProject, PORT, RW, TOKEN } from "./claude.fixture.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
let db: Database | undefined;
afterEach(() => { db?.close(); db = undefined; });

const ARCHIVE = "/api/workspace/chats/archive";
const HOUR = 3_600_000;
const logPath = (sid: string) => join(ctx.claude, "projects", "-proj", `${sid}.jsonl`);
const line = (sid: string, cwd: string, at: number) => `${JSON.stringify({
  sessionId: sid, type: "assistant", timestamp: new Date(at).toISOString(), uuid: `u-${sid}-${at}`, cwd, requestId: `r-${sid}-${at}`,
  message: { id: `m-${sid}-${at}`, model: "claude-sonnet-5-5", usage: { input_tokens: 1, output_tokens: 1 }, content: [], stop_reason: "end_turn" },
})}\n`;

/** Every file under the Claude folder with its text: what no archive, Undo or close may change. */
function transcripts(): Record<string, string> {
  const walk = (dir: string): [string, string][] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : [[join(dir, e.name), readFileSync(join(dir, e.name), "utf8")] as [string, string]]));
  return Object.fromEntries(walk(join(ctx.claude, "projects")));
}

/** A project with real transcripts, and a host that holds one named chat per id until it is told to forget it. */
async function setup(ids: string[], synced = true) {
  const p = makeProject(ctx.home);
  db = p.db;
  for (const id of ids) {
    mkdirSync(join(dirname(logPath(id)), id, "subagents"), { recursive: true });
    writeFileSync(logPath(id), line(id, p.cwd, Date.now() - HOUR));
    writeFileSync(join(dirname(logPath(id)), id, "subagents", "agent-a1.jsonl"), line(id, p.cwd, Date.now() - HOUR));
  }
  if (synced) await sync(db);
  const host = { managers: ids.map((id) => ({ id, name: `named ${id}`, status: "waiting", pinned: true, animal: "owl" }) as unknown as ManagerRecord), down: false };
  const call = async (req: HostCall) => {
    if (host.down) throw new HostDownError("host.sock: ENOENT");
    if (req.verb === "list") return { managers: host.managers };
    const { managerId } = req.args as { managerId: string };
    if (req.verb !== "forget" || !host.managers.some((m) => m.id === managerId)) throw new HostCallError(`no manager ${managerId}`, 404);
    host.managers = host.managers.filter((m) => m.id !== managerId);
    return { forgotten: true };
  };
  return { ...p, host, call, mod: makeChatsModule(call) };
}
const request = (method: string, path: string, body: unknown) => new Request(`${BASE}${path}`, { method, body: JSON.stringify(body), headers: { origin: BASE, "x-cm-token": TOKEN, "content-type": "application/json" } });
const post = async (mod: ReturnType<typeof makeChatsModule>, path: string, body: unknown) => { const r = await mod.write(request("POST", path, body), db!, path, RW, PORT); return { status: r.status, body: (await r.json()) as any }; };
/** What the page's Undo (and Restore in the Archived view) sends. */
const undo = (ids: string[]) => routeSessionsWrite(request("PUT", "/api/sessions/archive", { unarchive: ids }), db!, "/api/sessions/archive", RW, PORT);
const archivedAt = (id: string) => db!.query<{ archived_at: string | null }, [string]>("SELECT archived_at FROM sessions WHERE id = ?").get(id)?.archived_at;
const shown = (id: string) => db!.query<{ n: number }, [string]>("SELECT COUNT(*) AS n FROM sessions WHERE id = ? AND (archived_at IS NULL OR archived_at < last_ts)").get(id)!.n === 1;
const later = (ms: number) => new Date(Date.now() + ms);

describe("archive closes an open chat only after the Undo time", () => {
  test("Undo leaves the manager exactly as it was, and nothing closes it afterwards", async () => {
    const s = await setup(["aaaa", "bbbb"]);
    const before = structuredClone(s.host.managers);
    const files = transcripts();
    expect(await post(s.mod, ARCHIVE, { ids: ["aaaa"], open: [{ id: "aaaa", sessionId: "aaaa" }] })).toMatchObject({ status: 200, body: { archived: 1 } });
    expect(archivedAt("aaaa")).toBeString();
    expect(await closeArchivedTick(db!, false, later(ACTION_TOAST_MS), s.call)).toBeNull();
    expect(s.host.managers).toEqual(before); // the page still offers Undo: the session is open

    expect((await undo(["aaaa"])).status).toBe(200);
    expect(archivedAt("aaaa")).toBeNull();
    expect(closingChats()).toEqual([]);
    await closeArchivedTick(db!, false, later(HOUR), s.call);
    expect(s.host.managers).toEqual(before);
    expect(transcripts()).toEqual(files);
  });

  test("once the time is over the session is closed, the chat stays archived and every transcript stays on disk", async () => {
    const s = await setup(["aaaa", "bbbb"]);
    const files = transcripts();
    await post(s.mod, ARCHIVE, { ids: ["aaaa", "bbbb"], open: [{ id: "aaaa", sessionId: "aaaa" }] });
    expect(closingChats().map((c) => c.id)).toEqual(["aaaa"]); // a past chat has nothing to close
    expect(await closeArchivedTick(db!, false, later(CLOSE_AFTER_MS + 1000), s.call)).toBeNull();
    expect(s.host.managers.map((m) => m.id)).toEqual(["bbbb"]);
    expect(closingChats()).toEqual([]);
    expect(shown("aaaa")).toBe(false);
    expect(transcripts()).toEqual(files);
  });

  test("a chat that worked on until it was closed is still archived", async () => {
    const s = await setup(["aaaa"]);
    await post(s.mod, ARCHIVE, { ids: ["aaaa"], open: [{ id: "aaaa", sessionId: "aaaa" }] });
    writeFileSync(logPath("aaaa"), readFileSync(logPath("aaaa"), "utf8") + line("aaaa", s.cwd, Date.now() + 5000));
    await sync(db!);
    expect(shown("aaaa")).toBe(true); // new activity brings an archived session back
    await closeArchivedTick(db!, false, later(CLOSE_AFTER_MS + 1000), s.call);
    expect(shown("aaaa")).toBe(false);
  });

  test("a chat sync has not read yet does not come back by itself", async () => {
    const s = await setup(["aaaa"], false);
    await post(s.mod, ARCHIVE, { ids: ["aaaa"], open: [{ id: "aaaa", sessionId: "aaaa" }] });
    await sync(db!);
    expect(shown("aaaa")).toBe(false);
    await closeArchivedTick(db!, false, later(CLOSE_AFTER_MS + 1000), s.call);
    expect(s.host.managers).toEqual([]);
    expect(shown("aaaa")).toBe(false);
  });

  test("brought back from the command line: the chat stays open", async () => {
    const s = await setup(["aaaa"]);
    await post(s.mod, ARCHIVE, { ids: ["aaaa"], open: [{ id: "aaaa", sessionId: "aaaa" }] });
    db!.run("UPDATE sessions SET archived_at = NULL WHERE id = 'aaaa'"); // another process: it cannot take the chat off the list
    await closeArchivedTick(db!, false, later(CLOSE_AFTER_MS + 1000), s.call);
    expect(s.host.managers.map((m) => m.id)).toEqual(["aaaa"]);
    expect(closingChats()).toEqual([]);
  });

  test("a stopped host keeps the chat for a later tick; one that is gone already is done; a read-only dashboard closes nothing", async () => {
    const s = await setup(["aaaa", "bbbb"]);
    await post(s.mod, ARCHIVE, { ids: ["aaaa", "gone"], open: [{ id: "aaaa", sessionId: "aaaa" }, { id: "gone", sessionId: "gone" }] });
    const at = later(CLOSE_AFTER_MS + 1000);
    await closeArchivedTick(db!, true, at, s.call);
    expect(s.host.managers).toHaveLength(2);
    s.host.down = true;
    expect(await closeArchivedTick(db!, false, at, s.call)).toBeNull();
    expect(closingChats()).toHaveLength(2);
    s.host.down = false;
    expect(await closeArchivedTick(db!, false, at, s.call)).toBeNull();
    expect(s.host.managers.map((m) => m.id)).toEqual(["bbbb"]);
    expect(closingChats()).toEqual([]);
  });

  test("a chat still closing is not deleted; an agent and a bad body are refused; a broken list closes nothing", async () => {
    const s = await setup(["aaaa"]);
    await post(s.mod, ARCHIVE, { ids: ["aaaa"], open: [{ id: "aaaa", sessionId: "aaaa" }] });
    const del = await post(s.mod, "/api/workspace/chats/trash", { ids: ["aaaa"] });
    expect(del.body).toMatchObject({ trashed: [], skipped: [{ id: "aaaa", reason: "it was archived a moment ago and is still closing" }] });
    expect((await post(s.mod, ARCHIVE, { ids: ["aaaa"], open: [{ id: "aaaa", sessionId: "other" }] })).status).toBe(400);
    expect((await post(s.mod, ARCHIVE, { ids: ["aaaa"], open: [{}] })).status).toBe(400);
    const req = request("POST", ARCHIVE, { ids: ["aaaa"] });
    markActor(req, "manager:abc");
    expect((await s.mod.write(req, db!, ARCHIVE, RW, PORT)).status).toBe(403);
    writeFileSync(closingPath(), "{broken");
    expect(await closeArchivedTick(db!, false, later(HOUR), s.call)).toBeNull();
    expect(s.host.managers).toHaveLength(1);
  });
});
