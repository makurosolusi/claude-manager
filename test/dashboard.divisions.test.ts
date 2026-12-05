import type { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { run } from "../src/cli.ts";
import { openDb } from "../src/db/db.schema.ts";
import { handleRequest } from "../src/server/dashboard.api.ts";
import type { DivisionsResponse } from "../src/server/divisions.types.ts";
import { setPrivacy } from "../src/server/privacy.state.ts";
import type { WriteSession } from "../src/server/write.guard.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
const PORT = 5757;
const BASE = `http://127.0.0.1:${PORT}`;
const TOKEN = "t".repeat(64); // test-only
const RW: WriteSession = { readOnly: false, token: TOKEN };
let db: Database;

const quiet = async (argv: string[]) => {
  const log = console.log;
  console.log = () => {};
  try {
    return await run(argv);
  } finally {
    console.log = log;
  }
};
const get = async () => (await (await handleRequest(new Request(`${BASE}/api/divisions`), db, PORT, undefined, RW))!.json()) as DivisionsResponse;
async function send(method: string, path: string, body?: unknown, over: { session?: WriteSession; match?: string | null } = {}) {
  const headers: Record<string, string> = { origin: BASE, "x-cm-token": TOKEN, "content-type": "application/json" };
  const match = over.match === undefined ? (await get()).etag : over.match;
  if (match !== null) headers["if-match"] = match;
  return (await handleRequest(new Request(BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }), db, PORT, undefined, over.session ?? RW))!;
}
const msg = async (res: Response) => ((await res.json()) as { error: string }).error;
const ids = async () => (await get()).items.map((d) => d.id);

beforeEach(async () => {
  db = openDb();
  await quiet(["install"]);
});
afterEach(() => db.close());

describe("GET /api/divisions", () => {
  test("lists the implicit Default with every enabled role, the pool, templates and limits", async () => {
    const r = await get();
    expect(r.items).toHaveLength(1);
    expect(r.items[0]).toMatchObject({ id: "default", implicit: true, agent: "manager", manager: "manager" });
    expect(r.items[0]!.roster).toContain("coder");
    expect(r.pool.some((p) => p.name === "Explore" && p.kind === "builtin")).toBe(true);
    expect(r.templates.find((t) => t.id === "security")!.slots).toContain("pentester");
    expect(r.limits).toEqual({ warn: 15, max: 30 });
    expect(r.etag).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe("writes", () => {
  test("create from a template, assign, unassign, edit and delete; the manager file follows", async () => {
    const created = await send("POST", "/api/divisions", { id: "frontend", template: "frontend" });
    expect(created.status).toBe(201);
    const body = (await created.json()) as DivisionsResponse;
    expect(body.items.find((d) => d.id === "frontend")!.roster).toEqual(["architect", "coder", "tester", "reviewer", "writer", "Explore"]);
    expect(existsSync(join(ctx.claude, "agents", "frontend-manager.md"))).toBe(true);

    expect((await send("POST", "/api/divisions/frontend/roster", { assign: ["debugger"], unassign: ["writer"] })).status).toBe(200);
    const roster = (await get()).items.find((d) => d.id === "frontend")!.roster;
    expect(roster).toContain("debugger");
    expect(roster).not.toContain("writer");

    const edited = await send("PATCH", "/api/divisions/frontend", { name: "UI team", purpose: "Screens", icon: "palette", color: "blue" });
    expect(edited.status).toBe(200);
    expect((await get()).items.find((d) => d.id === "frontend")).toMatchObject({ name: "UI team", purpose: "Screens", icon: "palette", color: "blue" });

    expect((await send("DELETE", "/api/divisions/frontend")).status).toBe(200);
    expect(await ids()).toEqual(["default"]);
    expect(existsSync(join(ctx.claude, "agents", "frontend-manager.md"))).toBe(false);
  });

  test("create round-trips a picked roster, icon and colour", async () => {
    const res = await send("POST", "/api/divisions", { id: "frontend", template: "frontend", name: "UI", roster: ["coder", "Explore"], icon: "palette", color: "green" });
    expect(res.status).toBe(201);
    expect((await get()).items.find((d) => d.id === "frontend")).toMatchObject({ name: "UI", roster: ["coder", "Explore"], icon: "palette", color: "green" });
  });

  test("set and remove a project default", async () => {
    await send("POST", "/api/divisions", { id: "docs", template: "docs" });
    const app = join(ctx.home, "work", "app");
    expect((await send("POST", "/api/divisions/docs/projects", { add: app })).status).toBe(200);
    expect((await get()).items.find((d) => d.id === "docs")!.projects).toEqual([app]);
    expect((await send("POST", "/api/divisions/docs/projects", { add: "relative/dir" })).status).toBe(400);
    expect((await send("POST", "/api/divisions/docs/projects", { remove: join(ctx.home, "work", "other") })).status).toBe(404);
    expect((await send("POST", "/api/divisions/docs/projects", { remove: app })).status).toBe(200);
    expect((await get()).items.find((d) => d.id === "docs")!.projects).toEqual([]);
  });

  test("privacy mode shows project defaults as ~ paths, and a write with that name reaches the real folder", async () => {
    await send("POST", "/api/divisions", { id: "docs", template: "docs" });
    const app = join(ctx.home, "work", "app");
    expect((await send("POST", "/api/divisions/docs/projects", { add: app })).status).toBe(200);
    setPrivacy(true);
    try {
      const shown = (await get()).items.find((d) => d.id === "docs")!.projects;
      expect(shown).toEqual([join("~", "work", "app")]);
      expect(JSON.stringify(await get())).not.toContain(ctx.home);
      expect((await send("POST", "/api/divisions/docs/projects", { remove: shown[0] })).status).toBe(200);
    } finally {
      setPrivacy(false);
    }
    expect((await get()).items.find((d) => d.id === "docs")!.projects).toEqual([]);
  });

  test("security template reports missing slots and a missing scope until one is set", async () => {
    const r = (await (await send("POST", "/api/divisions", { id: "sec", template: "security" })).json()) as DivisionsResponse;
    expect(r.missing).toContain("pentester");
    expect(r.items.find((d) => d.id === "sec")!.scope_missing).toBe(false); // no red agent in the roster yet
  });

  test("a scope on a division is stored and shown", async () => {
    await send("POST", "/api/divisions", { id: "sec", template: "security" });
    expect((await send("PATCH", "/api/divisions/sec", { scope: "Only staging.example.com until Friday" })).status).toBe(200);
    expect((await get()).items.find((d) => d.id === "sec")!.scope).toBe("Only staging.example.com until Friday");
  });

  test("Default cannot be deleted or edited; a bad id and an unknown agent are rejected with a message", async () => {
    expect((await send("DELETE", "/api/divisions/default")).status).toBe(409);
    expect((await send("PATCH", "/api/divisions/default", { name: "x" })).status).toBe(404);
    const bad = await send("POST", "/api/divisions", { id: "Bad Id" });
    expect(bad.status).toBe(400);
    expect(await msg(bad)).toContain("invalid division id");
    await send("POST", "/api/divisions", { id: "docs", template: "docs" });
    const unknown = await send("POST", "/api/divisions/docs/roster", { assign: ["nobody"] });
    expect(unknown.status).toBe(404);
    expect(await msg(unknown)).toContain("nobody");
  });

  test("a roster past 30 is refused", async () => {
    await send("POST", "/api/divisions", { id: "docs", template: "docs" });
    const res = await send("POST", "/api/divisions/docs/roster", { assign: Array.from({ length: 31 }, (_, i) => `a${i}`) });
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(await msg(res)).toContain("30");
  });

  test("a missing If-Match is 428 and a stale one 412", async () => {
    expect((await send("POST", "/api/divisions", { id: "docs", template: "docs" }, { match: null })).status).toBe(428);
    expect((await send("POST", "/api/divisions", { id: "docs", template: "docs" }, { match: "stale" })).status).toBe(412);
    expect(await ids()).toEqual(["default"]);
  });

  test("read-only: every write is 403 and nothing changes", async () => {
    const ro = { readOnly: true, token: null };
    for (const [m, p, b] of [["POST", "/api/divisions", { id: "docs", template: "docs" }], ["PATCH", "/api/divisions/docs", { name: "x" }], ["DELETE", "/api/divisions/docs", undefined]] as const) {
      const res = await send(m, p, b, { session: ro });
      expect(res.status).toBe(403);
    }
    expect(await ids()).toEqual(["default"]);
  });
});
