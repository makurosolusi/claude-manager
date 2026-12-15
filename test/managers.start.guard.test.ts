import { afterEach, describe, expect, test } from "bun:test";
import { projectKeyOf } from "../src/host/pins.ts";
import type { ManagerRecord } from "../src/host/host.types.ts";
import { existsMessage, liveManagerOf, MANAGER_EXISTS } from "../src/managers/manager.live.ts";
import { duplicateOf } from "../src/server/managers.start.api.ts";
import { archiveSessions } from "../src/db/sessions.archive.repository.ts";
import { HANDLERS, ID, call, calls, h, rec, record, req, useManagersApi } from "./managers.api.fixture.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
useManagersApi();

const CWD = "/tmp/shop"; // test-only project folder (no .git: its own project root)
const live = (over: Partial<ManagerRecord> = {}) => record({ cwd: CWD, projectKey: projectKeyOf(CWD), label: "office · shop", ...over });
const LIST = HANDLERS.list;
afterEach(() => { HANDLERS.list = LIST; });
const starts = () => calls.filter((c) => c.verb === "start");

describe("liveManagerOf", () => {
  test("running, waiting and suspended count; ended and unattended runs do not; the pinned one wins", () => {
    expect(liveManagerOf([live({ status: "exited" })])).toBeUndefined();
    expect(liveManagerOf([live({ status: "working", unattended: true })])).toBeUndefined();
    expect(liveManagerOf([live({ status: "suspended" })])?.id).toBe(ID);
    const pinned = live({ id: "b", pinned: true, lastEventAt: "2026-01-01T00:00:00Z" });
    expect(liveManagerOf([live({ id: "a", lastEventAt: "2026-12-01T00:00:00Z" }), pinned])?.id).toBe("b");
    expect(liveManagerOf([live({ id: "old", lastEventAt: "2026-01-01T00:00:00Z" }), live({ id: "new", lastEventAt: "2026-12-01T00:00:00Z" })])?.id).toBe("new");
  });

  test("duplicateOf: a start without separate continues the pinned manager, so it is never a duplicate", () => {
    expect(duplicateOf([live({ pinned: true })], CWD, undefined)).toBeNull();
    expect(duplicateOf([live({ pinned: true })], CWD, true)).toEqual({ id: ID, label: "office · shop" });
    expect(duplicateOf([live()], "/tmp/other", true)).toBeNull();
  });
});

describe("POST /api/managers refuses a second manager unless confirmNew", () => {
  test("a live manager in the project: 409 naming it, nothing started", async () => {
    HANDLERS.list = rec("list", { managers: [live()] });
    const r = await call(req("POST", "/api/managers", { cwd: CWD, separate: true, workspace: true }));
    expect(r.status).toBe(409);
    expect(r.body).toEqual({ error: existsMessage("office · shop"), code: MANAGER_EXISTS, existing: { id: ID, label: "office · shop" } });
    expect(starts()).toHaveLength(0);
  });

  test("confirmNew: true starts exactly one, and the flag does not reach the host", async () => {
    HANDLERS.list = rec("list", { managers: [live()] });
    const r = await call(req("POST", "/api/managers", { cwd: CWD, separate: true, confirmNew: true }));
    expect(r.status).toBe(201);
    expect(starts()).toHaveLength(1);
    expect(starts()[0]!.args).toEqual({ cwd: CWD, separate: true, owner: true });
  });

  test("a chat paused when idle (suspended, resumable) still counts", async () => {
    HANDLERS.list = rec("list", { managers: [live({ status: "suspended", workspace: true })] });
    expect((await call(req("POST", "/api/managers", { cwd: CWD, separate: true }))).status).toBe(409);
    expect(starts()).toHaveLength(0);
  });

  test("an archived chat does not count: the start goes ahead", async () => {
    h.db.run("INSERT INTO sessions (id, project_cwd, last_ts) VALUES (?, ?, ?)", [ID, CWD, "2026-11-28T10:00:00Z"]);
    archiveSessions(h.db, [ID]);
    HANDLERS.list = rec("list", { managers: [live()] });
    expect((await call(req("POST", "/api/managers", { cwd: CWD, separate: true }))).status).toBe(201);
    expect(starts()).toHaveLength(1);
  });

  test("no live manager: starts at once", async () => {
    HANDLERS.list = rec("list", { managers: [live({ status: "exited" })] });
    expect((await call(req("POST", "/api/managers", { cwd: CWD, separate: true }))).status).toBe(201);
    expect(starts()).toHaveLength(1);
  });

  test("confirmNew must be a boolean", async () => {
    const r = await call(req("POST", "/api/managers", { cwd: CWD, confirmNew: "yes" }));
    expect(r.status).toBe(400);
    expect(starts()).toHaveLength(0);
  });
});
