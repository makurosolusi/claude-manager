import { describe, expect, test } from "bun:test";
import { makeTasksModule, type TasksHostCaller } from "../src/server/tasks.api.ts";
import type { WriteSession } from "../src/server/write.guard.ts";
import { useTempHome } from "./test.home.ts";

// Browser run of the Workspace Tasks tab (feature/task-system ef2c70c2): the owner's Priority change and Comment (and a create)
// answer 400 `by must be "owner:<device id|loopback>"`, because the API sends by = "loopback" while the host verb (src/tasks/tasks.owner.ts)
// only takes "owner:<...>". tasks.api.test.ts asserts the wrong value, so both ends pass alone.
useTempHome();
const PORT = 5759;
const BASE = `http://127.0.0.1:${PORT}`;
const TOKEN = "t".repeat(64); // test-only
const RW: WriteSession = { readOnly: false, token: TOKEN };
const OWNER_BY = /^owner:[^\s]{1,80}$/; // the host's rule (BY_RE in tasks.owner.ts)

describe("tasks API → host contract", () => {
  test("every owner write names the actor the way the host verbs accept it", async () => {
    const sent: { verb: string; args: Record<string, unknown> }[] = [];
    const call: TasksHostCaller = async (req) => (sent.push(req as never), { ok: true });
    const mod = makeTasksModule(call);
    const headers = { origin: BASE, "x-cm-token": TOKEN, "content-type": "application/json" };
    const post = (path: string, body: unknown) => mod.write(new Request(`${BASE}${path}`, { method: "POST", headers, body: JSON.stringify(body) }), undefined as never, path, RW, PORT);
    await post("/api/tasks", { cwd: "/p", managerId: "aaaaaaaa-0000-4000-8000-000000000001", title: "t" });
    await post("/api/tasks/9/priority", { priority: 0 });
    await post("/api/tasks/9/comments", { text: "hello" });
    expect(sent.length).toBe(3);
    for (const s of sent) expect(String(s.args.by)).toMatch(OWNER_BY);
  });
});
