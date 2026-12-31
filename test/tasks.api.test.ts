import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openTasksDb } from "../src/tasks/tasks.db.ts";
import { listTasks, upsertTask } from "../src/tasks/tasks.store.ts";
import type { TaskPage } from "../src/tasks/tasks.types.ts";
import type { TasksListArgs } from "../src/tasks/tasks.verbs.types.ts";
import { HostCallError, HostDownError } from "../src/host/host.client.ts";
import { hostDownOk } from "../src/server/api.routes.ts";
import { makeTasksModule, type TasksHostCaller } from "../src/server/tasks.api.ts";
import { markActor } from "../src/server/access.guard.ts";
import { privatePath, setPrivacy }from "../src/server/privacy.state.ts";
import { projectKeyOf } from "../src/host/pins.ts";
import { afterEach } from "bun:test";
import { Database } from "bun:sqlite";
import { briefText, type TaskBrief } from "../src/tasks/tasks.brief.ts";
import type { WriteSession } from "../src/server/write.guard.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const PORT = 5759;
const BASE = `http://127.0.0.1:${PORT}`;
const TOKEN = "t".repeat(64); // test-only token
const RW: WriteSession = { readOnly: false, token: TOKEN };
const RO: WriteSession = { readOnly: true, token: null };
const MID = "aaaaaaaa-0000-4000-8000-000000000001"; // test-only
const db = undefined as never; // the module never touches the database

type Sent = { verb: string; args: Record<string, unknown> };
function fakeHost(reply: (req: Sent) => unknown = () => ({ ok: true })) {
  const sent: Sent[] = [];
  const call: TasksHostCaller = async (req) => {
    sent.push(req as Sent);
    const out = reply(req as Sent);
    if (out instanceof Error) throw out;
    return out;
  };
  return { sent, mod: makeTasksModule(call) };
}
type Mod = ReturnType<typeof fakeHost>["mod"];

const headers = { origin: BASE, "x-cm-token": TOKEN, "content-type": "application/json" };
const post = (mod: Mod, path: string, body: unknown, session: WriteSession = RW, h: Record<string, string> = headers) =>
  mod.write(new Request(`${BASE}${path}`, { method: "POST", headers: h, body: JSON.stringify(body) }), db, path, session, PORT);
const get = (mod: Mod, path: string, session: WriteSession = RW, h: Record<string, string> = { "x-cm-token": TOKEN }) =>
  mod.read(db, new URL(`${BASE}${path}`), new Request(`${BASE}${path}`, { headers: h }), session)!;

describe("GET /api/tasks", () => {
  test("list maps the query to tasks.list, defaults the page size and splits status", async () => {
    const { sent, mod } = fakeHost(() => ({ items: [], next: null, counts: {} }));
    const res = await get(mod, `/api/tasks?project=p&manager=${MID}&agent=coder&status=review,blocked&q=x&cursor=10:3`);
    expect(res.status).toBe(200);
    expect(sent[0]).toEqual({ verb: "tasks.list", args: { limit: 50, project: "p", managerId: MID, agent: "coder", status: ["review", "blocked"], q: "x", cursor: "10:3" } });
  });
  test("docs=only|hide passes to the host", async () => {
    const { sent, mod } = fakeHost(() => ({ items: [], next: null, counts: {} }));
    await get(mod, "/api/tasks?docs=only");
    await get(mod, "/api/tasks?docs=hide");
    expect(sent.map((s) => s.args.docs)).toEqual(["only", "hide"]);
  });
  test("requests=hide leaves out his request itself; another value is a 400", async () => {
    const store = openTasksDb(join(mkdtempSync(join(tmpdir(), "cm-api-")), "tasks.db"));
    const add = (title: string, parentId?: number) => upsertTask(store, { project: "p", cwd: "/p", title, source: "owner", parentId }, "test", 1).task;
    const ask = add("Make the login");
    const piece = add("Add the form", ask.id);
    const { sent, mod } = fakeHost((r) => listTasks(store, r.args as TasksListArgs));
    const res = await get(mod, "/api/tasks?requests=hide");
    expect(res.status).toBe(200);
    expect((await res.json() as TaskPage).items.map((i) => i.id)).toEqual([piece.id]);
    expect((await get(mod, "/api/tasks?requests=all")).status).toBe(400);
    expect(sent).toHaveLength(1);
    store.close();
  });
  test("limit, status, cursor and manager are validated before the host", async () => {
    const { sent, mod } = fakeHost();
    for (const q of ["limit=0", "limit=201", "limit=x", "status=bogus", "cursor=abc", "manager=..%2Fx", "docs=all"]) expect([q, (await get(mod, `/api/tasks?${q}`)).status]).toEqual([q, 400]);
    expect(sent).toEqual([]);
  });
  test("get passes the id and historyBefore; an unknown subpath is 404", async () => {
    const { sent, mod } = fakeHost();
    await get(mod, "/api/tasks/42?historyBefore=7");
    expect(sent[0]).toEqual({ verb: "tasks.get", args: { id: 42, historyBefore: 7 } });
    expect((await get(mod, "/api/tasks/abc")).status).toBe(404);
  });
  test("analytics takes since and project", async () => {
    const { sent, mod } = fakeHost();
    await get(mod, "/api/tasks/analytics?since=1000&project=p");
    expect(sent[0]).toEqual({ verb: "tasks.analytics", args: { since: 1000, project: "p" } });
    expect((await get(mod, "/api/tasks/analytics?since=x")).status).toBe(400);
  });
  test("inbox and analytics take visible=1", async () => {
    const { sent, mod } = fakeHost();
    await get(mod, "/api/tasks/inbox?visible=1");
    await get(mod, "/api/tasks/analytics?since=1&visible=1");
    await get(mod, "/api/tasks/inbox");
    expect(sent.map((s) => s.args.visible)).toEqual([true, true, undefined]);
  });
  test("a task number that is not all digits is a 400, never its leading digits", async () => {
    const { sent, mod } = fakeHost();
    for (const action of ["priority", "status", "comments", "decide", "rename"]) {
      expect((await post(mod, `/api/tasks/12a/${action}`, { priority: 1, status: "done", from: "review", text: "x", title: "Add a sign-out button" })).status).toBe(400);
    }
    expect(sent).toEqual([]);
  });
  test("requests takes all=1 only without a project; visible=1 limits the list", async () => {
    const { sent, mod } = fakeHost(() => ({ items: [], next: null, counts: {} }));
    await get(mod, "/api/tasks/requests?all=1&tz=UTC");
    await get(mod, "/api/tasks/requests?all=1&project=p&tz=UTC");
    await get(mod, "/api/tasks?visible=1");
    expect(sent.map((s) => [s.args.all, s.args.project, s.args.visible])).toEqual([[true, undefined, undefined], [undefined, "p", undefined], [undefined, undefined, true]]);
    expect((await get(mod, "/api/tasks/requests?tz=UTC")).status).toBe(400);
    expect((await get(mod, "/api/tasks/requests?all=0&tz=UTC")).status).toBe(400);
    expect(sent).toHaveLength(3);
  });
  test("all=1 masks paths in privacy mode", async () => {
    const root = "/Volumes/work/acme-secret/app";
    const row = { key: "T:1", place: { root, name: "app" } };
    const { mod } = fakeHost(() => ({ days: [{ day: "2026-12-25", rows: [row], talks: [] }], next: null }));
    const read = async () => (await get(mod, "/api/tasks/requests?all=1&tz=UTC")).text();
    expect(await read()).toContain(root);
    setPrivacy(true);
    const masked = await read();
    expect(masked).toContain('"name":"app"');
    expect(masked).not.toContain("acme-secret");
    setPrivacy(false);
  });
  test("timeline and timeline/projects pass their args on; a masked project is the same key as for requests", async () => {
    const { sent, mod } = fakeHost(() => ({}));
    await get(mod, "/api/tasks/timeline?project=p&kind=tasks&from=1000&to=2000&cursor=0:7&state=done");
    await get(mod, "/api/tasks/timeline/projects?kind=requests&from=0&to=2000");
    expect(sent).toEqual([
      { verb: "tasks.timeline", args: { project: "p", kind: "tasks", from: 1000, to: 2000, cursor: "0:7", state: "done" } },
      { verb: "tasks.timeline.projects", args: { kind: "requests", from: 0, to: 2000 } },
    ]);
    const masked = encodeURIComponent("~/proj");
    await get(mod, `/api/tasks/requests?project=${masked}&tz=UTC`);
    await get(mod, `/api/tasks/timeline?project=${masked}&kind=tasks&from=1&to=2`);
    expect(sent[3]!.args.project).toBe(sent[2]!.args.project);
    expect(sent[3]!.args.project).toBe(projectKeyOf(`${process.env.HOME}/proj`));
  });
  test("timeline queries are refused before the host: project, kind, from and to", async () => {
    const { sent, mod } = fakeHost();
    const range = "kind=tasks&from=1&to=2";
    const bad = ["", "kind=all&from=1&to=2", "from=1&to=2", "kind=tasks&to=2", "kind=tasks&from=1", "kind=tasks&from=1.5&to=2", "kind=tasks&from=x&to=2", "kind=tasks&from=2&to=2", "kind=tasks&from=3&to=2", "kind=tasks&from=1&to=99999999999999999999"];
    for (const q of bad) {
      for (const path of [`/api/tasks/timeline?project=p&${q}`, `/api/tasks/timeline/projects?${q}`]) expect([path, (await get(mod, path)).status]).toEqual([path, 400]);
    }
    expect((await get(mod, `/api/tasks/timeline?project=p&${range}&state=all`)).status).toBe(400);
    const noProject = await get(mod, `/api/tasks/timeline?${range}`);
    expect([noProject.status, await noProject.json()]).toEqual([400, { error: "project: required" }]);
    expect(sent).toEqual([]);
  });
  test("both timeline answers mask the folder in privacy mode", async () => {
    const root = "/Volumes/work/acme-secret/app";
    const place = { root, name: "app" };
    const { mod } = fakeHost((r) => (r.verb === "tasks.timeline" ? { place, rows: [], next: null, knownFrom: null } : { projects: [{ place, asked: 1, finished: 0, open: 1 }] }));
    for (const path of ["/api/tasks/timeline?project=p&kind=tasks&from=1&to=2", "/api/tasks/timeline/projects?kind=tasks&from=1&to=2"]) {
      expect(await (await get(mod, path)).text()).toContain(root);
      setPrivacy(true);
      const masked = await (await get(mod, path)).text();
      setPrivacy(false);
      expect(masked).toContain('"name":"app"');
      expect(masked).not.toContain("acme-secret");
    }
  });
  test("privacy mode: a root outside home comes back as a name that reads that project again", async () => {
    const place = { root: "/srv/x", name: "x" };
    const project = { place, asked: 1, finished: 0, open: 1 };
    const { sent, mod } = fakeHost((r) => (r.verb === "tasks.timeline.projects" ? { projects: [project, { ...project, place: { root: "/srv/y", name: "y" } }] }
      : r.verb === "tasks.requests" ? { days: [{ day: "2026-12-25", rows: [{ key: "T:1", place }], talks: [] }], next: null, openEarlier: [{ key: "T:2", place }] }
      : { place, rows: [], next: null, knownFrom: null }));
    setPrivacy(true);
    try {
      const { projects } = await (await get(mod, "/api/tasks/timeline/projects?kind=tasks&from=1&to=2")).json() as { projects: { place: typeof place }[] };
      const [x, y] = projects.map((p) => p.place);
      expect(x).toEqual({ root: privatePath("/srv/x"), name: "x" });
      expect(x!.root).toMatch(/^\[path [0-9a-f]{8}\]$/);
      expect(y!.root).not.toBe(x!.root);
      const timeline = await (await get(mod, `/api/tasks/timeline?project=${encodeURIComponent(x!.root)}&kind=tasks&from=1&to=2`)).json() as { place: typeof place };
      expect(sent.at(-1)!.args.project).toBe(projectKeyOf("/srv/x"));
      expect(timeline.place.root).toBe(x!.root);
      const all = await (await get(mod, "/api/tasks/requests?all=1&tz=UTC")).json() as { days: { rows: { place: typeof place }[] }[]; openEarlier: { place: typeof place }[] };
      expect([all.days[0]!.rows[0]!.place.root, all.openEarlier[0]!.place.root]).toEqual([x!.root, x!.root]);
    } finally { setPrivacy(false); }
  });
  test("403 without a token or on a read-only dashboard, and the host is never asked", async () => {
    const { sent, mod } = fakeHost();
    const timeline = ["/api/tasks/timeline?project=p&kind=tasks&from=1&to=2", "/api/tasks/timeline/projects?kind=tasks&from=1&to=2"];
    for (const path of ["/api/tasks", "/api/tasks/requests?all=1&tz=UTC", "/api/tasks?visible=1", ...timeline]) {
      expect((await get(mod, path, RW, {})).status).toBe(403);
      expect((await get(mod, path, RO)).status).toBe(403);
    }
    expect(sent).toEqual([]);
  });
  test("host 404 passes through; host down is 503, and 200 + hostDown through the API wrapper", async () => {
    expect((await get(fakeHost(() => new HostCallError("no such task", 404)).mod, "/api/tasks/1")).status).toBe(404);
    const { mod } = fakeHost(() => new HostDownError("claude-manager host is not running"));
    expect((await get(mod, "/api/tasks")).status).toBe(503);
    const down = await get(hostDownOk(mod), "/api/tasks");
    expect(down.status).toBe(200);
    expect((await down.json()).hostDown).toBe(true);
  });
});

describe("POST /api/tasks", () => {
  test("create sends tasks.create with by = owner:loopback", async () => {
    const { sent, mod } = fakeHost(() => ({ task: { id: 5 } }));
    const res = await post(mod, "/api/tasks", { cwd: "/p", managerId: MID, title: "Fix it", body: "b", priority: 1, parentId: 2 });
    expect(res.status).toBe(200);
    expect(sent[0]).toEqual({ verb: "tasks.create", args: { cwd: "/p", managerId: MID, title: "Fix it", body: "b", priority: 1, parentId: 2, by: "owner:loopback" } });
  });
  test("priority and comments go to their verbs", async () => {
    const { sent, mod } = fakeHost();
    await post(mod, "/api/tasks/9/priority", { priority: 0 });
    await post(mod, "/api/tasks/9/status", { status: "cancelled", from: "todo" });
    await post(mod, "/api/tasks/9/comments", { text: "hello" });
    expect(sent).toEqual([
      { verb: "tasks.priority", args: { id: 9, priority: 0, by: "owner:loopback" } },
      { verb: "tasks.status", args: { id: 9, status: "cancelled", from: "todo", by: "owner:loopback" } },
      { verb: "tasks.comment", args: { id: 9, text: "hello", by: "owner:loopback" } },
    ]);
  });
  test("bad shapes are 400 and never reach the host", async () => {
    const { sent, mod } = fakeHost();
    const cases: [string, unknown][] = [
      ["/api/tasks", { cwd: "/p", managerId: MID }], ["/api/tasks", { cwd: "/p", managerId: "../x", title: "t" }],
      ["/api/tasks", { cwd: "/p", managerId: MID, title: "t", priority: 7 }], ["/api/tasks", { cwd: "/p", managerId: MID, title: "t", parentId: "1" }],
      ["/api/tasks/9/priority", {}], ["/api/tasks/9/priority", { priority: 4 }], ["/api/tasks/9/comments", { text: "" }],
      ["/api/tasks/9/status", {}], ["/api/tasks/9/status", { status: "finished", from: "todo" }], ["/api/tasks/9/status", { status: "done" }], ["/api/tasks/9/status", { status: "done", from: "x" }],
    ];
    for (const [p, b] of cases) expect([p, JSON.stringify(b), (await post(mod, p, b)).status]).toEqual([p, JSON.stringify(b), 400]);
    expect(sent).toEqual([]);
  });
  test("writes need the token and a writable dashboard; host errors map", async () => {
    const { sent, mod } = fakeHost();
    const ok = { cwd: "/p", managerId: MID, title: "t" };
    expect((await post(mod, "/api/tasks", ok, RW, { origin: BASE, "content-type": "application/json" })).status).toBe(403);
    expect((await post(mod, "/api/tasks", ok, RO)).status).toBe(403);
    expect(sent).toEqual([]);
    expect((await post(fakeHost(() => new HostCallError("no such manager", 404)).mod, "/api/tasks", ok)).status).toBe(404);
    expect((await post(fakeHost(() => new HostDownError("down")).mod, "/api/tasks", ok)).status).toBe(503);
  });
  test("routing: only POST on the three write paths is a write", () => {
    const { mod } = fakeHost();
    expect(mod.isWrite("POST", "/api/tasks")).toBe(true);
    expect(mod.isWrite("POST", "/api/tasks/3/comments")).toBe(true);
    expect(mod.isWrite("POST", "/api/tasks/3/status")).toBe(true);
    expect(mod.isWrite("GET", "/api/tasks")).toBe(false);
    expect(mod.isWrite("POST", "/api/tasks/3")).toBe(false);
    expect(mod.matches("/api/tasks/analytics")).toBe(true);
    expect(mod.matches("/api/taskset")).toBe(false);
  });
});

describe("POST /api/tasks/:id/assign", () => {
  const path = "/api/tasks/9/assign";
  test("sends tasks.assign as the owner; bad shapes are 400", async () => {
    const { sent, mod } = fakeHost();
    expect(mod.isWrite("POST", path)).toBe(true);
    await post(mod, path, { managerId: MID, from: null });
    await post(mod, path, { managerId: null, from: MID, back: "backlog" });
    expect(sent).toEqual([
      { verb: "tasks.assign", args: { id: 9, managerId: MID, from: null, by: "owner:loopback" } },
      { verb: "tasks.assign", args: { id: 9, managerId: null, from: MID, by: "owner:loopback", back: "backlog" } },
    ]);
    const bad = [{}, { managerId: MID }, { managerId: "../x", from: null }, { managerId: null, from: MID, back: "done" }];
    for (const b of bad) expect([b, (await post(mod, path, b)).status]).toEqual([b, 400]);
    expect(sent).toHaveLength(2);
  });
  test("refused when read-only and for a manager or worker, and the host is never asked", async () => {
    const { sent, mod } = fakeHost();
    const body = { managerId: MID, from: null };
    expect((await post(mod, path, body, RO)).status).toBe(403);
    const req = new Request(`${BASE}${path}`, { method: "POST", headers, body: JSON.stringify(body) });
    markActor(req, "manager:aaaaaaaa");
    expect((await mod.write(req, db, path, RW, PORT)).status).toBe(403);
    expect(sent).toEqual([]);
  });
});

describe("inbox and documents", () => {
  test("GET /inbox maps the query to tasks.inbox; bad limits and manager ids are 400", async () => {
    const { sent, mod } = fakeHost(() => ({ items: [] }));
    expect((await get(mod, `/api/tasks/inbox?manager=${MID}&project=p&limit=20`)).status).toBe(200);
    expect(sent[0]).toEqual({ verb: "tasks.inbox", args: { managerId: MID, project: "p", limit: 20 } });
    for (const q of ["limit=0", "limit=51", "limit=x", "manager=..%2Fx"]) expect([q, (await get(mod, `/api/tasks/inbox?${q}`)).status]).toEqual([q, 400]);
    expect((await get(mod, "/api/tasks/inbox", RW, {})).status).toBe(403);
    expect(sent).toHaveLength(1);
  });
  test("file, doc, promote and close send their host verbs as the owner", async () => {
    const { sent, mod } = fakeHost(() => ({ ok: true }));
    await post(mod, "/api/tasks/inbox/file", { ids: [1, 2], action: "merge", into: 7 });
    await post(mod, "/api/tasks/inbox/file", { ids: [3], action: "task", title: "Fix the login redirect", priority: 1, force: true });
    await post(mod, "/api/tasks/docs", { cwd: "/p", kind: "research", title: "Which queue?" });
    await post(mod, "/api/tasks/5/promote", {});
    await post(mod, "/api/tasks/5/close", { reason: "not needed" });
    expect(sent).toEqual([
      { verb: "tasks.file", args: { ids: [1, 2], action: "merge", into: 7, by: "owner:loopback" } },
      { verb: "tasks.file", args: { ids: [3], action: "task", title: "Fix the login redirect", priority: 1, force: true, by: "owner:loopback" } },
      { verb: "tasks.doc.new", args: { cwd: "/p", kind: "research", title: "Which queue?" } },
      { verb: "tasks.doc.promote", args: { id: 5 } },
      { verb: "tasks.doc.close", args: { id: 5, reason: "not needed" } },
    ] as never);
  });
  test("file passes wishes and answer on; a wrong shape is a 400", async () => {
    const { sent, mod } = fakeHost(() => ({ ok: true }));
    await post(mod, "/api/tasks/inbox/file", { ids: [1], action: "task", wishes: ["Dark mode", "Export"] });
    await post(mod, "/api/tasks/inbox/file", { ids: [2], action: "question", answer: "Yes." });
    expect(sent.map((s) => s.args)).toEqual([
      { ids: [1], action: "task", wishes: ["Dark mode", "Export"], by: "owner:loopback" },
      { ids: [2], action: "question", answer: "Yes.", by: "owner:loopback" },
    ] as never);
    for (const bad of [{ wishes: "a" }, { wishes: [1] }, { answer: 5 }, { stillWrong: "yes" }, { minutes: "15" }, { minutes: 0 }]) expect((await post(mod, "/api/tasks/inbox/file", { ids: [3], action: "question", ...bad })).status).toBe(400);
    expect(sent).toHaveLength(2);
    await post(mod, "/api/tasks/inbox/file", { ids: [4], action: "merge", into: 7, stillWrong: false, minutes: 45 });
    expect(sent[2]!.args).toMatchObject({ stillWrong: false, minutes: 45 });
  });
  test("bad shapes are 400 and never reach the host", async () => {
    const { sent, mod } = fakeHost();
    const cases: [string, unknown][] = [
      ["/api/tasks/inbox/file", {}], ["/api/tasks/inbox/file", { ids: [], action: "task" }], ["/api/tasks/inbox/file", { ids: ["1"], action: "task" }],
      ["/api/tasks/inbox/file", { ids: Array.from({ length: 11 }, (_, i) => i + 1), action: "drop" }], ["/api/tasks/inbox/file", { ids: [1], action: "burn" }],
      ["/api/tasks/inbox/file", { ids: [1], action: "merge" }], ["/api/tasks/inbox/file", { ids: [1], action: "task", priority: 9 }],
      ["/api/tasks/inbox/file", { ids: [1], action: "task", force: "yes" }], ["/api/tasks/docs", { kind: "plan", title: "t" }],
      ["/api/tasks/docs", { cwd: "/p", kind: "note", title: "t" }], ["/api/tasks/docs", { cwd: "/p", kind: "plan" }],
      ["/api/tasks/5/close", {}], ["/api/tasks/abc/promote", {}],
    ];
    for (const [p, b] of cases) expect([p, JSON.stringify(b), (await post(mod, p, b)).status]).toEqual([p, JSON.stringify(b), 400]);
    expect(sent).toEqual([]);
  });
  test("owner guard: no token, a foreign origin or a read-only dashboard is 403 and the host is not called", async () => {
    const { sent, mod } = fakeHost();
    const paths = ["/api/tasks/inbox/file", "/api/tasks/docs", "/api/tasks/5/promote", "/api/tasks/5/close"];
    const body = { ids: [1], action: "drop", cwd: "/p", kind: "plan", title: "t", reason: "r" };
    for (const p of paths) {
      expect([p, (await post(mod, p, body, RW, { origin: BASE, "content-type": "application/json" })).status]).toEqual([p, 403]);
      expect([p, (await post(mod, p, body, RW, { ...headers, origin: "http://evil.example" })).status]).toEqual([p, 403]);
      expect([p, (await post(mod, p, body, RO)).status]).toEqual([p, 403]);
    }
    expect(sent).toEqual([]);
    expect((await post(fakeHost(() => new HostCallError("exists", 409)).mod, "/api/tasks/docs", { cwd: "/p", kind: "plan", title: "t" })).status).toBe(409);
  });
  test("routing: the new write paths are writes, nothing else is", () => {
    const { mod } = fakeHost();
    for (const p of ["/api/tasks/inbox/file", "/api/tasks/docs", "/api/tasks/3/promote", "/api/tasks/3/close"]) expect([p, mod.isWrite("POST", p)]).toEqual([p, true]);
    for (const p of ["/api/tasks/inbox", "/api/tasks/3/archive", "/api/tasks/docs/x"]) expect([p, mod.isWrite("POST", p)]).toEqual([p, false]);
    expect(mod.isWrite("GET", "/api/tasks/docs")).toBe(false);
  });
});

describe("GET /api/tasks/:id/brief (tasks.show)", () => {
  afterEach(() => setPrivacy(false));
  const row = (id: number, kind: string, over = {}) => ({ id, taskId: 12, at: Date.UTC(2026, 11, 2, 10, id), by: "host", kind, field: null, old: null, new: null, why: null, ref: null, ...over });
  const detail = {
    task: { id: 12, title: "Pay the server", status: "blocked", why: "waits for the bank", cwd: "/Volumes/work/acme-secret", body: "Before Friday" },
    subtasks: [{ id: 13, title: "Ask the bank", status: "done" }, { id: 14, title: "Pay", status: "todo" }],
    history: [row(30, "status", { old: "todo", new: "blocked", why: "waits for the bank" }), ...Array.from({ length: 20 }, (_, i) => row(29 - i, "comment", { new: `note ${29 - i}`, by: "manager:ab12cd34" }))],
    historyNext: null, runs: [], evidence: [], bounces: 0,
  };
  test("T-12, t-12 and 12 are one task; another word is refused before the host", async () => {
    const { sent, mod } = fakeHost(() => detail);
    for (const id of ["T-12", "t-12", "12"]) expect((await get(mod, `/api/tasks/${id}/brief`)).status).toBe(200);
    expect(sent.map((s) => [s.verb, s.args.id])).toEqual(Array(3).fill(["tasks.get", 12]));
    expect((await get(mod, "/api/tasks/pay/brief")).status).toBe(400);
    expect(sent).toHaveLength(3);
  });
  test("title, state, why, steps and the last changes, short", async () => {
    const b = (await (await get(fakeHost(() => detail).mod, "/api/tasks/T-12/brief")).json()) as TaskBrief;
    expect(b).toMatchObject({ id: "T-12", title: "Pay the server", state: "blocked", why: "waits for the bank", project: "/Volumes/work/acme-secret", steps: [{ id: "T-13", state: "done" }, { id: "T-14", state: "todo" }] });
    expect(b.history).toHaveLength(10);
    expect(b.history[0]).toEqual({ at: "2026-12-02T10:30:00.000Z", by: "host", what: "status: todo → blocked (waits for the bank)" });
    expect(briefText(b)).toContain("Steps (1 of 2 done):\n  T-13 [done] Ask the bank");
  });
  test("masked in privacy mode like the Tasks page", async () => {
    setPrivacy(true);
    expect(await (await get(fakeHost(() => detail).mod, "/api/tasks/T-12/brief")).text()).not.toContain("acme-secret");
  });
});

describe("project ids and privacy", () => {
  afterEach(() => setPrivacy(false));
  test("a root path or a privacy-masked root id becomes the project key the DB stores; a key passes as it is", async () => {
    const home = process.env.HOME!;
    const { sent, mod } = fakeHost(() => ({ items: [], next: null, counts: {} }));
    await get(mod, `/api/tasks?project=${encodeURIComponent(`${home}/proj`)}`);
    await get(mod, `/api/tasks?project=${encodeURIComponent("~/proj")}`);
    await get(mod, "/api/tasks?project=-already-a-key");
    await get(mod, `/api/tasks/analytics?since=1&project=${encodeURIComponent("~/proj")}`);
    const key = projectKeyOf(`${home}/proj`);
    expect(sent.map((s) => s.args.project)).toEqual([key, key, "-already-a-key", key]);
  });

  test("create takes a privacy-masked cwd and sends the real folder", async () => {
    setPrivacy(true);
    const { sent, mod } = fakeHost(() => ({ task: { id: 1 } }));
    const shown = privatePath(`${process.env.HOME}/proj`);
    expect(shown).toBe("~/proj");
    expect((await post(mod, "/api/tasks", { cwd: shown, title: "t" })).status).toBe(200);
    expect(sent[0]!.args.cwd).toBe(`${process.env.HOME}/proj`);
    expect((await post(mod, "/api/tasks", { cwd: "[path:nobody]", title: "t" })).status).toBe(400);
  });

  test("in privacy mode no absolute path leaves the API (cwd, branch, evidence files)", async () => {
    setPrivacy(true);
    const secret = "/Volumes/work/acme-secret";
    const detail = { task: { id: 1, cwd: secret, branch: "feature/x" }, evidence: [{ rid: "r-1", files: [`${secret}/a.ts`] }] };
    const { mod } = fakeHost(() => detail);
    const text = await (await get(mod, "/api/tasks/1")).text();
    expect(text).not.toContain(secret);
    setPrivacy(false);
    expect(await (await get(mod, "/api/tasks/1")).text()).toContain(secret);
  });
});

describe("task cost on the list", () => {
  test("sums the runs' priced requests; an unpriced, missing or unknown run gives null, never 0", async () => {
    const usage = new Database(":memory:");
    usage.run("CREATE TABLE requests (agent_id TEXT, cost_usd REAL)");
    for (const [a, c] of [["a1", 0.5], ["a1", 0.25], ["a2", 1], ["a3", null]] as const) usage.run("INSERT INTO requests VALUES (?, ?)", [a, c]);
    const row = (id: number, runs: number, agentIds: string[]) => ({ id, runs, agentIds });
    const items = [row(1, 2, ["a1", "a2"]), row(2, 1, ["a3"]), row(3, 1, ["zz"]), row(4, 2, ["a1"]), row(5, 0, []), row(6, 2, ["a2", "a2"])];
    const { mod } = fakeHost(() => ({ items, next: null, counts: {} }));
    const res = await mod.read(usage, new URL(`${BASE}/api/tasks`), new Request(`${BASE}/api/tasks`, { headers: { "x-cm-token": TOKEN } }), RW)!;
    const out = (await res.json()) as { items: { id: number; costUsd: number | null; agentIds?: string[] }[] };
    expect(out.items.map((t) => [t.id, t.costUsd])).toEqual([[1, 1.75], [2, null], [3, null], [4, null], [5, null], [6, 1]]);
    expect(out.items.some((t) => "agentIds" in t)).toBe(false);
  });
});
