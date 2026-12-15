import { Database } from "bun:sqlite";
import { describe, expect, spyOn, test } from "bun:test";
import { storageLockPath } from "../src/attachments/attachments.clean.ts";
import type { Page, StorageGroup, StorageItem } from "../src/attachments/storage.types.ts";
import { CliError } from "../src/cli.error.ts";
import { withFileLock } from "../src/storage/file.lock.ts";
import { imageTooLargeText, MAX_IMAGE_BYTES } from "../src/workspace.limits.ts";
import { markActor } from "../src/server/access.guard.ts";
import type { ApiModule } from "../src/server/api.routes.ts";
import { saveState } from "../src/host/host.state.ts";
import { makeStorageModule, storageModule, type StoragePort } from "../src/server/storage.api.ts";
import { sessionLookup } from "../src/server/storage.sessions.ts";
import { workspaceModule } from "../src/server/workspace.api.ts";
import { blob, image, sid } from "./attachments.fixture.ts";
import { BASE, PORT, RO, RW, TOKEN } from "./claude.fixture.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const API = "/api/storage";
const db = new Database(":memory:");
// test-only: the columns the session lookup reads
db.run("CREATE TABLE sessions (id TEXT PRIMARY KEY, project_cwd TEXT, title TEXT, main_agent TEXT)");
db.run("CREATE TABLE prompts (uuid TEXT PRIMARY KEY, session_id TEXT, agent_id TEXT, ts TEXT, text TEXT)");
const SUMMARY = { live: { files: 0, bytes: 0 } };
const EMPTY: Page<never> = { items: [], next: null };

/** A port whose every call is recorded; `over` replaces single methods. */
function fakes(over: Partial<StoragePort> = {}) {
  const calls: unknown[][] = [];
  const rec = <T>(name: string, out: T) => (...args: unknown[]) => (calls.push([name, ...args.filter((a) => typeof a !== "function")]), out);
  const port: StoragePort = {
    summary: rec("summary", Promise.resolve(SUMMARY)) as never,
    groups: rec("groups", EMPTY) as never,
    items: rec("items", EMPTY) as never,
    preview: rec("preview", { count: 0 }) as never,
    clean: rec("clean", Promise.resolve({ removed: { files: 1, bytes: 9 }, keptReferenced: 0 })) as never,
    delete: rec("delete", { batch: "b1", deleted: 1, freesBytes: 0, otherChats: 0 }) as never,
    restore: rec("restore", 2) as never,
    ...over,
  };
  return { calls, mod: makeStorageModule(port) };
}

const get = async (mod: ApiModule, path: string, headers: Record<string, string> = {}) =>
  (await mod.read(db, new URL(`${BASE}${API}${path}`), new Request(`${BASE}${API}${path}`, { headers })))!;
function post(mod: ApiModule, path: string, body: unknown, o: { agent?: boolean; session?: typeof RW } = {}) {
  const req = new Request(`${BASE}${API}${path}`, { method: "POST", headers: { origin: BASE, "content-type": "application/json", "x-cm-token": TOKEN, "if-match": "*" }, body: JSON.stringify(body) });
  if (o.agent) markActor(req, "manager:abc");
  return mod.write(req, db, `${API}${path}`, o.session ?? RW, PORT);
}
const CLEAN_BODY = { olderThanDays: 30, scope: "all", confirm: true };
const WRITES: [string, unknown][] = [["/delete", { items: [{ uuid: "m1", idx: 0 }] }], ["/restore", { batch: "b1" }], ["/clean", CLEAN_BODY]];

test("an unexpected failure is a 500 that names no file on this computer", async () => {
  const leak = "ENOENT: no such file or directory, stat '/Users/someone/.claude-manager/attachments/blobs/abc'"; // test-only
  const { mod } = fakes({ summary: () => Promise.reject(new Error(leak)), clean: () => Promise.reject(new Error(leak)) });
  const errors = spyOn(console, "error").mockImplementation(() => {});
  try {
    for (const res of [await get(mod, ""), await post(mod, "/clean", CLEAN_BODY)]) {
      expect(res.status).toBe(500);
      const text = await res.text();
      expect(text).not.toContain("/Users");
      expect(text).toContain("the details are in the dashboard log");
    }
    expect(String(errors.mock.calls[0]?.[0])).toContain(leak); // the log keeps the cause
  } finally {
    errors.mockRestore();
  }
});

describe("write gate", () => {
  test("an agent caller gets 403 on delete, restore and clean, and the service is never called", async () => {
    const { calls, mod } = fakes();
    for (const [path, body] of WRITES) expect([path, (await post(mod, path, body, { agent: true })).status]).toEqual([path, 403]);
    expect(calls).toEqual([]);
  });

  test("a read-only dashboard gets 403 on every write", async () => {
    const { calls, mod } = fakes();
    for (const [path, body] of WRITES) expect([path, (await post(mod, path, body, { session: RO })).status]).toEqual([path, 403]);
    expect(calls).toEqual([]);
  });

  test("the owner's writes reach the service with the parsed body; If-Match is ignored", async () => {
    const { calls, mod } = fakes();
    expect(await (await post(mod, "/delete", { items: [{ uuid: "m1", idx: 2 }], dryRun: true })).json()).toMatchObject({ batch: "b1", deleted: 1 });
    expect(await (await post(mod, "/restore", { batch: "20261215T000000Z-img-abcd1234" })).json()).toEqual({ restored: 2 });
    expect(await (await post(mod, "/clean", { olderThanDays: 0, scope: "trash", confirm: true })).json()).toEqual({ removed: { files: 1, bytes: 9 }, keptReferenced: 0 });
    expect(calls).toEqual([["delete", [{ uuid: "m1", idx: 2 }], { dryRun: true }], ["restore", "20261215T000000Z-img-abcd1234"], ["clean", { olderThanDays: 0, scope: "trash" }]]);
  });

  test("a cross-site read is refused", async () => {
    expect((await get(fakes().mod, "", { "sec-fetch-site": "cross-site" })).status).toBe(403);
  });
});

describe("validation", () => {
  test("bad limit, cursor, days, scope or query is 400 before the service runs", async () => {
    const { calls, mod } = fakes();
    for (const q of ["/groups?limit=0", "/groups?limit=101", "/groups?limit=2.5", "/groups?limit=x", "/groups?cursor=abc", "/groups?by=size", "/groups?by=project&project=p",
      "/items?cursor=12:nothex", "/items?chat=not-a-uuid", `/items?chat=${sid(1)}&project=p`, "/items?project=",
      "/clean", "/clean?olderThanDays=-1", "/clean?olderThanDays=3651", "/clean?olderThanDays=1.5", "/clean?olderThanDays=7&scope=everything"]) {
      expect([q, (await get(mod, q)).status]).toEqual([q, 400]);
    }
    expect(calls).toEqual([]);
  });

  test("bad write bodies are 400 before the service runs", async () => {
    const { calls, mod } = fakes();
    const many = Array.from({ length: 101 }, (_, i) => ({ uuid: `m${i}`, idx: 0 }));
    const bad: [string, unknown][] = [
      ["/delete", { items: [] }], ["/delete", { items: many }], ["/delete", {}], ["/delete", { items: [{ uuid: "m1", idx: -1 }] }], ["/delete", { items: [{ uuid: "../x", idx: 0 }] }],
      ["/delete", { items: [{ uuid: "m1", idx: 0 }], dryRun: "yes" }], ["/restore", {}], ["/restore", { batch: "a b" }],
      ["/clean", { olderThanDays: 30, scope: "all" }], ["/clean", { olderThanDays: 3651, scope: "all", confirm: true }], ["/clean", { olderThanDays: 30, scope: "x", confirm: true }],
    ];
    for (const [path, body] of bad) expect([path, body, (await post(mod, path, body)).status]).toEqual([path, body, 400]);
    expect(calls).toEqual([]);
  });

  test("valid reads pass their query through", async () => {
    const { calls, mod } = fakes();
    expect((await get(mod, `/groups?by=chat&project=${encodeURIComponent("~/p")}&cursor=${encodeURIComponent("10:~/p")}&limit=100`)).status).toBe(200);
    expect((await get(mod, `/items?chat=${sid(1)}&cursor=5:${"a".repeat(64)}`)).status).toBe(200);
    expect((await get(mod, "/clean?olderThanDays=0")).status).toBe(200);
    expect(calls).toEqual([["groups", { by: "chat", project: "~/p", cursor: "10:~/p", limit: 100 }], ["items", { chat: sid(1), cursor: `5:${"a".repeat(64)}`, limit: undefined }], ["preview", { olderThanDays: 0, scope: "all" }]]);
  });
});

describe("the real service", () => {
  test("5 images read 2 at a time come back in 3 pages with no duplicates or gaps", async () => {
    const shas = [1, 2, 3, 4, 5].map((n) => image(sid(10 + n), `p${n}`, blob(100 + n)).sha);
    const seen: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const res = await get(storageModule, `/items?limit=2${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`);
      expect(res.status).toBe(200);
      const page = (await res.json()) as Page<StorageItem>;
      seen.push(...page.items.map((i) => i.sha));
      cursor = page.next;
      pages++;
    } while (cursor && pages < 10);
    expect(pages).toBe(3);
    expect(seen).toEqual([...shas].reverse()); // largest first
  });

  test("chats are named from the server's sessions, with the project as the Workspace names it", async () => {
    const s = sid(31);
    db.run("INSERT INTO sessions (id, project_cwd, title, main_agent) VALUES (?, '/work/proj', NULL, 'coder')", [s]);
    db.run("INSERT INTO prompts (uuid, session_id, agent_id, ts, text) VALUES ('q1', ?, NULL, '2026-01-01', 'Fix the   login page')", [s]);
    image(s, "n1", blob(300));
    const page = (await (await get(storageModule, `/groups?by=chat&project=${encodeURIComponent("/work/proj")}`)).json()) as Page<StorageGroup>;
    expect(page.items.map((g) => [g.key, g.root, g.title])).toEqual([[s, "/work/proj", "Fix the login page"]]);
  });

  test("a chat a manager runs carries its manager id, from the host's records (also after /clear moved it to a new session)", async () => {
    const [a, b, c] = [sid(41), sid(42), sid(43)];
    for (const s of [a, b, c]) {
      db.run("INSERT INTO sessions (id, project_cwd, title, main_agent) VALUES (?, '/work/mgr', 'chat', NULL)", [s]);
      image(s, `m${s.slice(-2)}`, blob(200));
    }
    // test-only: the record fields the lookup reads
    saveState({ version: 1, managers: [{ id: a, cwd: "/work/mgr" }, { id: "mgr-2", sessionId: b, cwd: "/work/mgr" }] as never, pins: {} });
    const page = (await (await get(storageModule, `/groups?by=chat&project=${encodeURIComponent("/work/mgr")}`)).json()) as Page<StorageGroup>;
    const ids = new Map(page.items.map((g) => [g.key, g.managerId]));
    expect([ids.get(a), ids.get(b), ids.get(c)]).toEqual([a, "mgr-2", undefined]);
  });

  test("the lookup reads the manager records once per page, whatever its size", () => {
    let reads = 0;
    const lookup = sessionLookup(db, () => { reads++; return new Map(); });
    lookup([sid(41), sid(42), sid(43)]);
    expect(reads).toBe(1);
  });

  test("a clean while another holds the storage lock answers 423", async () => {
    const res = await withFileLock(storageLockPath(), () => post(storageModule, "/clean", CLEAN_BODY));
    expect(res.status).toBe(423);
  });

  test("a locked fake clean answers 423 too", async () => {
    const { mod } = fakes({ clean: () => Promise.reject(new CliError("a storage clean is already running", 1, "locked")) });
    expect((await post(mod, "/clean", CLEAN_BODY)).status).toBe(423);
  });

  test("restoring a batch that is gone is 404", async () => {
    expect((await post(storageModule, "/restore", { batch: "nope" })).status).toBe(404);
  });
});

test("an oversized chat image says its size and the limit in plain words", async () => {
  const bytes = MAX_IMAGE_BYTES + 1;
  const req = new Request(`${BASE}/api/workspace/upload?chat=1&name=cat.png`, { method: "POST", headers: { origin: BASE, "x-cm-token": TOKEN, "content-type": "application/octet-stream", "content-length": String(bytes) }, body: new Uint8Array(8) });
  const res = await workspaceModule.write(req, db, "/api/workspace/upload", RW, PORT);
  expect(res.status).toBe(413);
  expect(((await res.json()) as { error: string }).error).toBe(imageTooLargeText("cat.png", bytes));
});
