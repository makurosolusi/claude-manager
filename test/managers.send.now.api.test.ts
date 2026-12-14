import { describe, expect, test } from "bun:test";
import { ID, UUID, call, lastCall, req, useManagersApi } from "./managers.api.fixture.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
useManagersApi();

describe("POST messages with now", () => {
  test("`now` reaches the host send verb; without it the args are unchanged", async () => {
    expect((await call(req("POST", `/api/managers/${ID}/messages`, { text: "go", uuid: UUID, now: true }))).status).toBe(202);
    expect(lastCall()).toEqual({ verb: "send", args: { managerId: ID, text: "go", uuid: UUID, by: "loopback", owner: true, now: true } });
    await call(req("POST", `/api/managers/${ID}/messages`, { text: "go", uuid: UUID }));
    expect(lastCall().args).not.toHaveProperty("now");
  });

  test("a non-boolean `now` is a 400", async () => {
    expect((await call(req("POST", `/api/managers/${ID}/messages`, { text: "go", uuid: UUID, now: "yes" }))).status).toBe(400);
  });
});
