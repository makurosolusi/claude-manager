import { describe, expect, test } from "bun:test";
import { markActor } from "../src/server/access.guard.ts";
import { ID, UUID, call, lastCall, req, useManagersApi } from "./managers.api.fixture.ts";
import { useTempHome } from "./test.home.ts";

// Only an owner channel may let a spawn try an exhausted Claude connection: the server says so with `owner` on the host
// `send` and `start` verbs, and an agent caller (a manager through the API or MCP) never gets it.

useTempHome();
useManagersApi();
const agent = (r: Request) => (markActor(r, "manager:m1"), r);

describe("the owner flag on send and start", () => {
  test("the owner's dashboard message carries owner: true; an agent's carries owner: false", async () => {
    expect((await call(req("POST", `/api/managers/${ID}/messages`, { text: "go", uuid: UUID }))).status).toBe(202);
    expect(lastCall()).toMatchObject({ verb: "send", args: { managerId: ID, owner: true } });
    expect((await call(agent(req("POST", `/api/managers/${ID}/messages`, { text: "go", uuid: UUID })))).status).toBe(202);
    expect(lastCall()).toMatchObject({ verb: "send", args: { managerId: ID, owner: false } });
  });

  test("a start from the dashboard is the owner's; from an agent it is not", async () => {
    expect((await call(req("POST", "/api/managers", { cwd: "/tmp", prompt: "hi" }))).status).toBe(201);
    expect(lastCall()).toMatchObject({ verb: "start", args: { owner: true } });
    await call(agent(req("POST", "/api/managers", { cwd: "/tmp", prompt: "hi" })));
    expect(lastCall()).toMatchObject({ verb: "start", args: { owner: false } });
  });
});
