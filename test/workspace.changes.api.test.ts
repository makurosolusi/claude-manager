import { describe, expect, test } from "bun:test";
import { realpathSync } from "node:fs";
import { HostCallError, HostDownError } from "../src/host/host.client.ts";
import type { HostCall } from "../src/host/host.types.ts";
import type { ChangesList, UndoResult } from "../src/host/shadow.types.ts";
import { hostDownOk } from "../src/server/api.routes.ts";
import { makeChangesModule } from "../src/server/workspace.changes.api.ts";
import type { HostCaller } from "../src/server/workspace.http.ts";
import { BASE, makeProject, PORT, RW, TOKEN } from "./claude.fixture.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
const LIST: ChangesList = { available: true, entries: [], next: null };

function host(reply: (req: HostCall) => unknown) {
  const calls: HostCall[] = [];
  const call: HostCaller = async (req) => {
    calls.push(req);
    const out = reply(req);
    if (out instanceof Error) throw out;
    return out;
  };
  return { calls, call };
}
const q = (cwd: string, extra: Record<string, string> = {}) => `?${new URLSearchParams({ root: cwd, ...extra })}`;
const read = async (mod: ReturnType<typeof makeChangesModule>, db: never, path: string) => {
  const url = new URL(`${BASE}${path}`);
  return (await mod.read(db, url, new Request(url, { headers: { "x-cm-token": TOKEN } }), RW, PORT)) as Response;
};
const undo = (mod: ReturnType<typeof makeChangesModule>, db: never, cwd: string, body: unknown) => {
  const url = new URL(`${BASE}/api/workspace/changes/undo${q(cwd)}`);
  return mod.write(new Request(url, { method: "POST", headers: { origin: BASE, "x-cm-token": TOKEN, "content-type": "application/json" }, body: JSON.stringify(body) }), db, url.pathname, RW, PORT);
};

describe("GET /changes and /changes/diff", () => {
  test("list passes limit and before to the host with the real root; diff needs entry and path", async () => {
    const { db, cwd } = makeProject(ctx.home);
    const h = host(() => LIST);
    const mod = makeChangesModule(h.call);
    const res = await read(mod, db as never, `/api/workspace/changes${q(cwd, { limit: "5", before: "2026-01-01T00:00:00Z" })}`);
    expect(await res.json()).toEqual(LIST);
    expect(h.calls[0]).toEqual({ verb: "changes.list", args: { cwd: realpathSync(cwd), limit: 5, before: "2026-01-01T00:00:00Z" } });
    expect((await read(mod, db as never, `/api/workspace/changes/diff${q(cwd, { entry: "e1" })}`)).status).toBe(400);
    await read(mod, db as never, `/api/workspace/changes/diff${q(cwd, { entry: "e1", path: "a.ts" })}`);
    expect(h.calls[1]).toMatchObject({ verb: "changes.diff", args: { entryId: "e1", path: "a.ts" } });
  });

  test("needs the token; a host error keeps its status and code; a down host is 200 hostDown through hostDownOk", async () => {
    const { db, cwd } = makeProject(ctx.home);
    const url = new URL(`${BASE}/api/workspace/changes${q(cwd)}`);
    const denied = await makeChangesModule(host(() => LIST).call).read(db as never, url, new Request(url), RW, PORT);
    expect((denied as Response).status).toBe(403);
    const open = await read(makeChangesModule(host(() => new HostCallError("entry still open", 409, "open")).call), db as never, `/api/workspace/changes/diff${q(cwd, { entry: "e", path: "p" })}`);
    expect([open.status, await open.json()]).toEqual([409, { error: "entry still open", code: "open" }]);
    const down = hostDownOk(makeChangesModule(host(() => new HostDownError("not running")).call));
    const res = (await down.read(db as never, url, new Request(url, { headers: { "x-cm-token": TOKEN } }), RW, PORT)) as Response;
    expect([res.status, await res.json()]).toMatchObject([200, { hostDown: true }]);
  });
});

describe("POST /changes/undo", () => {
  test("conflicts without force become 409 changed-since with the list; nothing else is mapped", async () => {
    const { db, cwd } = makeProject(ctx.home);
    const h = host(() => ({ undone: [], conflicts: ["a.ts", "b.ts"], entry: null }) satisfies UndoResult);
    const res = await undo(makeChangesModule(h.call), db as never, cwd, { entryId: "e1" });
    expect([res.status, await res.json()]).toEqual([409, { error: "changed since", code: "changed-since", conflicts: ["a.ts", "b.ts"] }]);
    expect(h.calls[0]).toEqual({ verb: "changes.undo", args: { cwd: realpathSync(cwd), entryId: "e1", by: "loopback" } });
  });

  test("a clean undo returns the result; path and force are forwarded", async () => {
    const { db, cwd } = makeProject(ctx.home);
    const result: UndoResult = { undone: ["a.ts"], conflicts: [], entry: null };
    const h = host(() => result);
    const res = await undo(makeChangesModule(h.call), db as never, cwd, { entryId: "e1", path: "a.ts", force: true });
    expect([res.status, await res.json()]).toEqual([200, result]);
    expect(h.calls[0]).toMatchObject({ args: { path: "a.ts", force: true } });
  });

  test("host 409 codes (open, untracked, git-missing) and 404 pass through; a down host is 503; bad bodies are 400", async () => {
    const { db, cwd } = makeProject(ctx.home);
    for (const [status, code] of [[409, "open"], [409, "untracked"], [409, "git-missing"], [404, undefined]] as const) {
      const res = await undo(makeChangesModule(host(() => new HostCallError("nope", status, code)).call), db as never, cwd, { entryId: "e" });
      expect([res.status, ((await res.json()) as { code?: string }).code]).toEqual([status, code]);
    }
    expect((await undo(makeChangesModule(host(() => new HostDownError("off")).call), db as never, cwd, { entryId: "e" })).status).toBe(503);
    const mod = makeChangesModule(host(() => LIST).call);
    expect((await undo(mod, db as never, cwd, {})).status).toBe(400);
    expect((await undo(mod, db as never, cwd, { entryId: "e", force: "yes" })).status).toBe(400);
  });
});
