import { afterEach, describe, expect, test } from "bun:test";
import { HANDLERS, ID, UUID, call, lastCall, rec, req, useManagersApi } from "./managers.api.fixture.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
useManagersApi();
// HANDLERS is shared across test files: put back what these tests replace.
const send = HANDLERS.send;
afterEach(() => { HANDLERS.send = send; delete HANDLERS.queue; });
const base = `/api/managers/${ID}`;

describe("messages while the manager works", () => {
  test("`now` reaches the host send verb and a held message answers queued", async () => {
    HANDLERS.send = rec("send", { accepted: true as const, queued: true as const });
    const r = await call(req("POST", `${base}/messages`, { text: "go", uuid: UUID, now: true }));
    expect([r.status, r.body]).toEqual([202, { accepted: true, queued: true }]);
    expect(lastCall()).toEqual({ verb: "send", args: { managerId: ID, text: "go", uuid: UUID, by: "loopback", now: true } });
  });

  test("a non-boolean `now` is a 400", async () => {
    expect((await call(req("POST", `${base}/messages`, { text: "go", uuid: UUID, now: "yes" }))).status).toBe(400);
  });

  test("queue edit and cancel are passed to the host; a bad op or an empty edit is a 400", async () => {
    HANDLERS.queue = rec("queue", { queue: [] });
    expect((await call(req("POST", `${base}/queue`, { op: "edit", uuid: UUID, text: "better" }))).status).toBe(200);
    expect(lastCall()).toEqual({ verb: "queue", args: { managerId: ID, uuid: UUID, op: "edit", text: "better" } });
    expect((await call(req("POST", `${base}/queue`, { op: "cancel", uuid: UUID }))).status).toBe(200);
    expect(lastCall().args).toEqual({ managerId: ID, uuid: UUID, op: "cancel" });
    expect((await call(req("POST", `${base}/queue`, { op: "drop", uuid: UUID }))).status).toBe(400);
    expect((await call(req("POST", `${base}/queue`, { op: "edit", uuid: UUID }))).status).toBe(400);
  });
});
