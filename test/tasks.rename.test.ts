import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CliError } from "../src/cli.error.ts";
import { HOST_VERBS, SHUTDOWN_SAFE_VERBS } from "../src/host/host.types.ts";
import { makeTasksModule } from "../src/server/tasks.api.ts";
import { markActor } from "../src/server/access.guard.ts";
import { startTasks } from "../src/tasks/tasks.host.ts";
import { getTask, listHistory, upsertTask } from "../src/tasks/tasks.store.ts";
import type { TasksVerbs } from "../src/tasks/tasks.verbs.types.ts";
import { fakeReg } from "./tasks.fixture.ts";

const dirs: string[] = [];
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

function setup() {
  const d = mkdtempSync(join(tmpdir(), "tasks-rename-"));
  dirs.push(d);
  let clock = 1000;
  const t = startTasks({ reg: fakeReg([]), log: () => undefined, budgetPaused: () => false, dbPath: join(d, "tasks.db"), now: () => clock, everyMs: 3_600_000 });
  t.dispose();
  const db = t.db!;
  const add = (source: "owner" | "manager") => upsertTask(db, { project: "-p", cwd: "/p", title: "Old title of the request", source }, "owner:loopback", clock).task.id;
  const rename = (a: TasksVerbs["tasks.rename"]["args"]) => (t.handlers["tasks.rename"] as (x: unknown, c: unknown) => TasksVerbs["tasks.rename"]["result"])(a, {});
  return { db, add, rename, later: () => { clock += 5000; } };
}

describe("tasks.rename", () => {
  test("keeps updated_at and puts the old title in history", () => {
    const s = setup();
    const id = s.add("owner");
    s.later();
    const { task } = s.rename({ id, title: "Add a sign-out button", label: "Tombol keluar", by: "owner:loopback" });
    expect(task).toMatchObject({ title: "Add a sign-out button", updatedAt: 1000 });
    expect(listHistory(s.db, id).items[0]).toMatchObject({ kind: "field", field: "title", old: "Old title of the request", new: "Add a sign-out button", ref: "rename", by: "owner:loopback" });
    expect(s.db.query<{ label: string }, [number]>("SELECT label FROM tasks WHERE id = ?").get(id)!.label).toBe("Tombol keluar");
  });

  test("refuses another task, a bad title and an unknown actor", () => {
    const s = setup();
    const [own, other] = [s.add("owner"), upsertTask(s.db, { project: "-p", cwd: "/p", title: "Manager's own step", source: "manager" }, "owner:loopback", 1000).task.id];
    const reason = (fn: () => unknown) => { try { fn(); } catch (err) { return (err as CliError).reason; } return "ok"; };
    expect(reason(() => s.rename({ id: other, title: "Add a sign-out button", by: "owner:loopback" }))).toBe("not_found");
    expect(() => s.rename({ id: own, title: "short", by: "owner:loopback" })).toThrow();
    expect(() => s.rename({ id: own, title: "Add a sign-out button", by: "host" })).toThrow("by must name");
    expect(getTask(s.db, own)!.title).toBe("Old title of the request");
  });

  test("is a host verb, refused while the host shuts down like every write", () => {
    expect(HOST_VERBS).toContain("tasks.rename");
    expect(SHUTDOWN_SAFE_VERBS.has("tasks.rename")).toBe(false);
  });

  test("POST /api/tasks/:id/rename sends the owner as actor, behind the write guard", async () => {
    const PORT = 5758;
    const origin = `http://127.0.0.1:${PORT}`; // test-only
    const token = "t".repeat(64); // test-only
    const sent: unknown[] = [];
    const mod = makeTasksModule(async (r) => { sent.push(r); return {}; });
    const path = "/api/tasks/7/rename";
    const post = (body: unknown, readOnly = false) => mod.write(new Request(`${origin}${path}`, { method: "POST", headers: { origin, "x-cm-token": token, "content-type": "application/json" }, body: JSON.stringify(body) }),
      undefined as never, path, { readOnly, token: readOnly ? null : token }, PORT);
    expect(mod.isWrite("POST", path)).toBe(true);
    expect((await post({ title: "Add a sign-out button", by: "owner:evil" })).status).toBe(200);
    expect((await post({ label: "x" })).status).toBe(400);
    expect((await post({ title: "Add a sign-out button" }, true)).status).toBeGreaterThanOrEqual(400);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toEqual({ verb: "tasks.rename", args: { id: 7, title: "Add a sign-out button", label: undefined, by: "owner:loopback" } });
  });

  test("a manager's `app change tasks.rename` reaches the host as that manager, not as the owner", async () => {
    const PORT = 5758;
    const origin = `http://127.0.0.1:${PORT}`; // test-only
    const token = "t".repeat(64); // test-only
    const sent: unknown[] = [];
    const mod = makeTasksModule(async (r) => { sent.push(r); return {}; });
    const path = "/api/tasks/7/rename";
    const req = new Request(`${origin}${path}`, { method: "POST", headers: { host: `127.0.0.1:${PORT}`, origin, "x-cm-token": token, "content-type": "application/json" }, body: JSON.stringify({ title: "Tambah tombol keluar" }) });
    markActor(req, "manager:m1");
    expect((await mod.write(req, undefined as never, path, { readOnly: false, token }, PORT)).status).toBe(200);
    expect(sent[0]).toMatchObject({ verb: "tasks.rename", args: { id: 7, by: "manager:m1" } });
  });
});
