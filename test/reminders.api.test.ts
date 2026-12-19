import { describe, expect, test } from "bun:test";
import { join, resolve } from "node:path";
import { API_MODULES } from "../src/server/api.routes.ts";
import { remindersModule as mod } from "../src/server/reminders.api.ts";
import type { WriteSession } from "../src/server/write.guard.ts";
import { listReminders, reminderHistory } from "../src/reminders/reminder.store.ts";
import { privatePath, setPrivacy } from "../src/server/privacy.state.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const PORT = 5758;
const BASE = `http://127.0.0.1:${PORT}`;
const TOKEN = "t".repeat(64); // test-only token
const RW: WriteSession = { readOnly: false, token: TOKEN };
const RO: WriteSession = { readOnly: true, token: null };
const db = undefined as never; // the module never touches the database
const FUTURE = new Date(Date.now() + 86_400_000).toISOString();
const PAST = new Date(Date.now() - 3_600_000).toISOString();
const PROJ = resolve("/tmp/proj"); // D:\tmp\proj on Windows: the API stores an absolute path

const get = async (path: string) => (await mod.read(db, new URL(`${BASE}${path}`)))!;
const send = (method: string, path: string, body?: unknown, session = RW) =>
  mod.write(new Request(`${BASE}${path}`, { method, headers: { origin: BASE, "x-cm-token": TOKEN, "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }), db, path, session, PORT);
const json = async (r: Response | Promise<Response>) => (await (await r).json()) as Record<string, any>;
const add = (body: Record<string, unknown>) => json(send("POST", "/api/reminders", { global: true, ...body }));
const ids = async (q: string) => (await json(get(q))).items.map((r: { id: string }) => r.id);

describe("reminders API", () => {
  test("is routed and knows its write routes", () => {
    expect(API_MODULES.some((m) => m.matches("/api/reminders/history"))).toBe(true);
    expect(mod.isWrite("POST", "/api/reminders")).toBe(true);
    expect(mod.isWrite("POST", "/api/reminders/r1/snooze")).toBe(true);
    expect(mod.isWrite("DELETE", "/api/reminders/r1")).toBe(true);
    expect(mod.isWrite("GET", "/api/reminders")).toBe(false);
    expect(mod.isWrite("POST", "/api/reminders/r1")).toBe(false);
  });

  test("add as the owner, with an ISO time, a human form or next session", async () => {
    const a = await add({ text: "Ship it", at: FUTURE });
    expect(a.reminder).toMatchObject({ id: "r1", author: "owner", scope: "global", due: FUTURE, status: "open" });
    expect((await add({ text: "Later", at: "in 2h" })).reminder.due).toMatch(/^\d{4}-/);
    expect((await add({ text: "Soon", nextSession: true })).reminder.due).toBe("next-session");
    const p = await json(send("POST", "/api/reminders", { text: "Here", at: FUTURE, global: false, project: PROJ }));
    expect(p.reminder).toMatchObject({ scope: "project", project: PROJ });
  });

  test("telegram: false keeps a reminder off Telegram; absent or true means sent; anything else is a 400", async () => {
    expect((await add({ text: "Quiet", at: FUTURE, telegram: false })).reminder.telegram).toBe(false);
    expect((await add({ text: "Loud", at: FUTURE, telegram: true })).reminder.telegram).toBeUndefined();
    expect((await add({ text: "Default", at: FUTURE })).reminder.telegram).toBeUndefined();
    expect((await send("POST", "/api/reminders", { global: true, text: "x", at: FUTURE, telegram: "no" })).status).toBe(400);
  });

  test("400 with a clear message, 404 unknown, 403 read-only", async () => {
    const r = await send("POST", "/api/reminders", { global: true, text: "x", at: "someday" });
    expect(r.status).toBe(400);
    expect(((await r.json()) as { error: string }).error).toContain("accepted forms: in 30m");
    expect((await send("POST", "/api/reminders", { global: true, text: "  ", at: FUTURE })).status).toBe(400);
    expect((await send("POST", "/api/reminders", { global: true, text: "x" })).status).toBe(400);
    expect((await json(send("POST", "/api/reminders", { text: "x", at: FUTURE }))).error).toContain("Global");
    await add({ text: "one", at: FUTURE });
    expect((await send("PATCH", "/api/reminders/r1", {})).status).toBe(400);
    expect((await send("PATCH", "/api/reminders/r1", { status: "gone" })).status).toBe(400);
    expect((await send("PATCH", "/api/reminders/r1", [])).status).toBe(400);
    expect((await send("POST", "/api/reminders/r1/snooze", { at: "never" })).status).toBe(400);
    expect((await send("PATCH", "/api/reminders/r99", { text: "x" })).status).toBe(404);
    expect((await send("DELETE", "/api/reminders/r99")).status).toBe(404);
    expect((await send("POST", "/api/reminders", { global: true, text: "x", at: FUTURE }, RO)).status).toBe(403);
    for (const q of ["status=x", "limit=0", "limit=999", "before=abc"]) expect([q, (await get(`/api/reminders?${q}`)).status]).toEqual([q, 400]);
    expect((await get("/api/reminders/history?id=zzz")).status).toBe(400);
    expect((await get("/api/reminders/nope")).status).toBe(404);
  });

  test("edit, snooze, done, reopen and the status filter", async () => {
    await add({ text: "a", at: PAST });
    await add({ text: "b", at: FUTURE });
    expect((await json(get("/api/reminders"))).due).toBe(1);
    expect((await json(send("PATCH", "/api/reminders/r1", { text: "a2", at: FUTURE }))).reminder).toMatchObject({ text: "a2", due: FUTURE });
    expect((await json(send("POST", "/api/reminders/r2/snooze", { at: "in 3d" }))).reminder.status).toBe("snoozed");
    expect((await json(send("PATCH", "/api/reminders/r1", { status: "done" }))).reminder.status).toBe("done");
    expect(await ids("/api/reminders?status=open")).toEqual(["r2"]); // snoozed counts as open
    expect(await ids("/api/reminders?status=done")).toEqual(["r1"]);
    expect(await ids("/api/reminders?status=all")).toEqual(["r2", "r1"]);
    expect((await json(get("/api/reminders"))).counts).toEqual({ open: 1, done: 1, all: 2 });
    const back = await json(send("PATCH", "/api/reminders/r1", { status: "open" }));
    expect(back.reminder).toMatchObject({ status: "open", due: FUTURE });
  });

  test("reopening a done reminder whose time has passed waits for the next session, history kept", async () => {
    await add({ text: "late", at: PAST });
    await send("PATCH", "/api/reminders/r1", { status: "done" });
    const back = await json(send("PATCH", "/api/reminders/r1", { status: "open" }));
    expect(back.reminder).toMatchObject({ status: "open", due: "next-session" });
    expect(reminderHistory({ id: "r1" }).items.some((h) => h.op === "edit")).toBe(true);
  });

  test("undo of done: reopening with the same time keeps it, even when that time has passed", async () => {
    await add({ text: "late", at: PAST });
    await send("PATCH", "/api/reminders/r1", { status: "done" });
    const back = await json(send("PATCH", "/api/reminders/r1", { status: "open", at: PAST }));
    expect(back.reminder).toMatchObject({ status: "open", due: PAST });
  });

  test("PATCH moves a reminder to a project or to global, and refuses both at once", async () => {
    await add({ text: "where", at: FUTURE });
    expect((await json(send("PATCH", "/api/reminders/r1", { project: PROJ }))).reminder).toMatchObject({ scope: "project", project: PROJ, text: "where", due: FUTURE });
    expect((await json(send("PATCH", "/api/reminders/r1", { global: true }))).reminder.scope).toBe("global");
    expect((await json(send("PATCH", "/api/reminders/r1", { global: true, project: PROJ }))).error).toContain("not both");
    expect((await send("PATCH", "/api/reminders/r1", { global: "yes" })).status).toBe(400);
    expect((await json(send("PATCH", "/api/reminders/r1", {}))).error).toContain("send text, at, status, global or project");
  });

  describe("privacy mode: masked project names resolve to the real folder and are never stored", () => {
    const privately = async (fn: () => Promise<void>) => { setPrivacy(true); try { await fn(); } finally { setPrivacy(false); } };
    const stored = async () => (await listReminders()).items[0]!;

    test("an edit sending the reminder's own masked project keeps the real path", async () => {
      await json(send("POST", "/api/reminders", { text: "here", at: FUTURE, global: false, project: PROJ }));
      await privately(async () => {
        const masked = (await json(get("/api/reminders"))).items[0].project;
        expect(masked).toBe(privatePath(PROJ));
        expect(masked).not.toBe(PROJ);
        expect((await json(send("PATCH", "/api/reminders/r1", { text: "here too", project: masked }))).reminder).toMatchObject({ text: "here too", scope: "project", project: masked });
      });
      expect(await stored()).toMatchObject({ text: "here too", project: PROJ });
    });

    test("add, and a PATCH that moves it, with the names the project picker sends", async () => {
      await privately(async () => {
        const a = privatePath(resolve("/tmp/proj-a"));
        const b = privatePath(resolve("/tmp/proj-b"));
        expect(a.startsWith("[path")).toBe(true);
        await json(send("POST", "/api/reminders", { text: "picked", at: FUTURE, project: a })); // the sheet's picker or the quick add filter
        expect((await stored()).project).toBe(resolve("/tmp/proj-a"));
        await json(send("PATCH", "/api/reminders/r1", { project: b }));
        expect((await stored()).project).toBe(resolve("/tmp/proj-b"));
        const home = await json(send("POST", "/api/reminders", { text: "home", at: FUTURE, project: "~/work/app" }));
        expect(home.reminder.project).toBe(join("~", "work", "app")); // shown masked
        expect((await stored()).project).toBe(join(process.env.HOME!, "work", "app"));
      });
    });

    test("a masked name that leads to no folder is refused, not stored", async () => {
      await add({ text: "x", at: FUTURE });
      await privately(async () => {
        const r = await send("POST", "/api/reminders", { text: "lost", at: FUTURE, project: "[path deadbeef]" });
        expect(r.status).toBe(400);
        expect(((await r.json()) as { error: string }).error).toContain("no single folder");
        expect((await send("PATCH", "/api/reminders/r1", { project: "[path deadbeef]" })).status).toBe(400);
      });
      expect((await listReminders()).items.map((r) => r.text)).toEqual(["x"]);
    });
  });

  test("paging by cursor, newest first", async () => {
    for (const t of ["a", "b", "c"]) await add({ text: t, at: FUTURE });
    const p1 = await json(get("/api/reminders?limit=2"));
    expect(p1.items.map((r: { id: string }) => r.id)).toEqual(["r3", "r2"]);
    expect(p1.next).toBe(2);
    const p2 = await json(get(`/api/reminders?limit=2&before=${p1.next}`));
    expect(p2.items.map((r: { id: string }) => r.id)).toEqual(["r1"]);
    expect(p2.next).toBeUndefined();
  });

  test("delete is soft: gone from lists, kept in the history as rm, by the owner", async () => {
    await add({ text: "tmp", at: FUTURE });
    expect((await json(send("DELETE", "/api/reminders/r1"))).reminder.status).toBe("deleted");
    expect(await ids("/api/reminders?status=all")).toEqual([]);
    expect((await send("DELETE", "/api/reminders/r1")).status).toBe(404);
    const h = await json(get("/api/reminders/history?id=r1"));
    expect(h.items.map((l: { op: string; by: string }) => [l.op, l.by])).toEqual([["rm", "owner"], ["add", "owner"]]);
    expect(h.items[0].before.status).toBe("open");
    expect(h.items[0].after.status).toBe("deleted");
    expect(reminderHistory({ id: "r1" }).items).toHaveLength(2);
  });

  test("history pages with before/next", async () => {
    await add({ text: "x", at: FUTURE });
    await send("PATCH", "/api/reminders/r1", { text: "y" });
    await send("PATCH", "/api/reminders/r1", { text: "z" });
    const p1 = await json(get("/api/reminders/history?limit=2"));
    expect(p1.items.map((l: { op: string }) => l.op)).toEqual(["edit", "edit"]);
    const p2 = await json(get(`/api/reminders/history?limit=2&before=${p1.next}`));
    expect(p2.items.map((l: { op: string }) => l.op)).toEqual(["add"]);
  });
});
