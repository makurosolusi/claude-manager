import type { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { run } from "../src/cli.ts";
import { configPath } from "../src/config/config.store.ts";
import { openDb } from "../src/db/db.schema.ts";
import { hookGroup, messageLockHook } from "../src/policy/policy.hook.ts";
import { policySnapshotPath } from "../src/policy/policy.paths.ts";
import { handleRequest } from "../src/server/dashboard.api.ts";
import type { PolicyResponse, PolicyWriteResult } from "../src/server/policy.types.ts";
import type { WriteSession } from "../src/server/write.guard.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
const PORT = 5757;
const BASE = `http://127.0.0.1:${PORT}`;
const TOKEN = "t".repeat(64); // test-only token
const RW: WriteSession = { readOnly: false, token: TOKEN };
const RO: WriteSession = { readOnly: true, token: null };
const ASK = { protect: "ask" };
let db: Database;
let cwd: string;

const quiet = async (argv: string[]) => {
  const log = console.log;
  console.log = () => {};
  try {
    return await run(argv);
  } finally {
    console.log = log;
  }
};
const settingsFile = () => join(ctx.claude, "settings.json");
const text = (p: string) => (existsSync(p) ? readFileSync(p, "utf8") : "none");
const call = (req: Request, session = RW) => handleRequest(req, db, PORT, undefined, session) as Promise<Response>;
const get = async <T = PolicyResponse>(path = "/api/policy", session = RW) => {
  const res = await call(new Request(BASE + path), session);
  return { res, body: (await res.json()) as T };
};
type Over = { headers?: Record<string, string>; session?: WriteSession; match?: string | null };
async function send(method: string, path: string, body?: unknown, over: Over = {}) {
  const headers: Record<string, string> = { origin: BASE, "x-cm-token": TOKEN, "content-type": "application/json", ...over.headers };
  const match = over.match === undefined ? (await get()).body.etag : over.match;
  if (match !== null) headers["if-match"] = match;
  const init = { method, headers, body: body === undefined ? undefined : JSON.stringify(body) };
  return call(new Request(BASE + path, init), over.session ?? RW);
}
const put = (input: unknown = ASK, over: Over = {}) => send("PUT", "/api/policy", input, over);
const error = async (res: Response) => ((await res.json()) as { error: string }).error;

beforeEach(async () => {
  cwd = process.cwd();
  db = openDb();
  await quiet(["install"]);
});
afterEach(() => {
  process.chdir(cwd);
  db.close();
});

describe("GET /api/policy", () => {
  test("after install: off, every cell left alone, installed scope, works read-only, no CORS headers", async () => {
    const { res, body } = await get("/api/policy", RO);
    expect(res.status).toBe(200);
    expect([...res.headers.keys()].filter((k) => k.startsWith("access-control-"))).toEqual([]);
    expect(body.protect).toBe("off");
    expect(body.config).toEqual({ enabled: true, protect: "off", scope: "user", overrides: {}, presets: { active: { id: "skip", mode: "bypassPermissions", told: "fresh" }, custom: [] } });
    expect(body.rows.map((r) => r.row)).toContain("coder");
    for (const r of body.rows) for (const c of Object.values(r.cells)) expect(c).toEqual({ decision: "default", source: "preset" });
    expect(body.etag).toMatch(/^[0-9a-f]{64}$/);
  });

  test("from source: can_apply follows the dev env var", async () => {
    delete process.env.CLAUDE_MANAGER_DEV_POLICY; // useTempHome restores it after the test
    expect((await get()).body.can_apply).toBe(false);
    process.env.CLAUDE_MANAGER_DEV_POLICY = "1";
    expect((await get()).body.can_apply).toBe(true);
  });

  test("unknown sub-path is 404, unknown method is 405", async () => {
    expect((await get("/api/policy/nope")).res.status).toBe(404);
    expect((await send("POST", "/api/policy", ASK)).status).toBe(405);
  });
});

describe("PUT /api/policy input", () => {
  test("a PUT that leaves the mode out keeps it", async () => {
    await put({ protect: "manager" });
    await put({ overrides: { coder: { web: "deny" } } });
    expect(JSON.parse(text(policySnapshotPath()))).toMatchObject({ protect: "manager", matrix: { coder: { web: "deny" } } });
  });

  test("400: unknown or 2.x field, bad mode, shell metacharacters, bad override", async () => {
    const cases = [
      [{ ...ASK, extra: 1 }, 'unknown field "extra"'],
      [{ ...ASK, preset: "balanced" }, 'unknown field "preset"'],
      [{ ...ASK, workersAskManager: true }, 'unknown field "workersAskManager"'],
      [{ protect: "yolo" }, 'unknown protection "yolo"'],
      [{ ...ASK, testCommands: ["bun test; rm -rf /"] }, "shell metacharacters"],
      [{ ...ASK, overrides: { coder: { push: "always" } } }, 'bad decision "always"'],
      [[1], "body must be a JSON object"],
    ] as const;
    for (const [input, msg] of cases) {
      const res = await put(input);
      expect(res.status).toBe(400);
      expect(await error(res)).toContain(msg);
    }
  });

  test("409 when the settings file is not valid JSON", async () => {
    writeFileSync(settingsFile(), "{ nope");
    const res = await put();
    expect(res.status).toBe(409);
    expect(await error(res)).toContain(`Fix ${settingsFile()} first`);
  });
});

describe("PUT /api/policy", () => {
  test("200 enables the policy, writes settings and snapshot; result etag matches GET", async () => {
    const res = await put();
    expect(res.status).toBe(200);
    const r = (await res.json()) as PolicyWriteResult;
    expect(r.policy.protect).toBe("ask");
    expect(r.etag).toBe((await get()).body.etag);
    expect(JSON.parse(text(configPath())).policy).toEqual({ enabled: true, protect: "ask", scope: "user", overrides: {}, presets: { active: { id: "skip", mode: "bypassPermissions", told: "fresh" }, custom: [] } });
    const s = JSON.parse(text(settingsFile()));
    expect(s.permissions).toEqual({ defaultMode: "bypassPermissions" }); // the fresh install's "skip" preset
    // The policy group and the match-all message-lock group, each once.
    expect(s.hooks.PreToolUse).toEqual([hookGroup(), messageLockHook().group]);
    expect(JSON.parse(text(policySnapshotPath()))).toMatchObject({ protect: "ask", matrix: { coder: {} } });
  });

  test("no-op: the same PUT again adds and removes nothing and keeps the settings bytes", async () => {
    await put();
    const before = [text(configPath()), text(settingsFile()), text(policySnapshotPath())];
    const res = await put();
    expect(res.status).toBe(200);
    const { changes } = (await res.json()) as PolicyWriteResult;
    expect(changes.filter((c) => c.op === "add" || c.op === "remove")).toEqual([]);
    expect([text(configPath()), text(settingsFile()), text(policySnapshotPath())]).toEqual(before);
  });

  test("Undo: the etag a save returned puts the previous mode and cells back, byte for byte", async () => {
    const before = [text(configPath()), text(settingsFile())];
    const { etag } = (await (await put({ protect: "manager", overrides: { coder: { web: "deny" } } })).json()) as PolicyWriteResult;
    expect((await put({ protect: "off", overrides: {} }, { match: etag })).status).toBe(200);
    expect([JSON.parse(text(configPath())), text(settingsFile())]).toEqual([JSON.parse(before[0]!), before[1]]);
  });

  test("428 without If-Match, 412 after a hand edit of settings", async () => {
    expect((await put(ASK, { match: null })).status).toBe(428);
    const { etag } = (await get()).body;
    writeFileSync(settingsFile(), JSON.stringify({ ...JSON.parse(text(settingsFile())), theme: "dark" }));
    const stale = await put(ASK, { match: etag });
    expect(stale.status).toBe(412);
    expect(JSON.parse(text(configPath())).policy.protect).toBe("off");
  });

  test("CSRF set: no token, foreign Origin, cross-site fetch → 403; text/plain → 415; nothing written", async () => {
    const before = text(settingsFile());
    const bad = [
      [{ "x-cm-token": "" }, 403],
      [{ origin: "https://evil.example" }, 403],
      [{ "sec-fetch-site": "cross-site" }, 403],
      [{ "content-type": "text/plain" }, 415],
    ] as const;
    for (const [headers, status] of bad) {
      expect((await put(ASK, { headers })).status).toBe(status);
    }
    expect(text(settingsFile())).toBe(before);
  });
});

describe("PATCH /api/policy/rows/:row", () => {
  test("200 sets an override and re-applies: snapshot changes, settings bytes don't", async () => {
    await put();
    const settings = text(settingsFile());
    const res = await send("PATCH", "/api/policy/rows/coder", { shell: "allow", git: "allow" });
    expect(res.status).toBe(200);
    const r = (await res.json()) as PolicyWriteResult;
    expect(r.policy.rows.find((x) => x.row === "coder")!.cells.shell).toEqual({ decision: "allow", source: "override" });
    expect(r.changes.filter((c) => c.op === "add" || c.op === "remove")).toEqual([]);
    expect(text(settingsFile())).toBe(settings);
    expect(JSON.parse(text(policySnapshotPath())).matrix.coder.shell).toBe("allow");
    expect(JSON.parse(text(configPath())).policy.overrides).toEqual({ coder: { shell: "allow", git: "allow" } });
  });

  test("200 owner push allow: stored as an override and compiled into the snapshot", async () => {
    await put();
    const res = await send("PATCH", "/api/policy/rows/coder", { push: "allow" });
    expect(res.status).toBe(200);
    const r = (await res.json()) as PolicyWriteResult;
    expect(r.policy.rows.find((x) => x.row === "coder")!.cells.push).toEqual({ decision: "allow", source: "override" });
    expect(JSON.parse(text(policySnapshotPath())).matrix.coder.push).toBe("allow");
  });

  test("400 bad capability / bad decision / empty body; 404 unknown row", async () => {
    await put();
    const cases = [
      [{ fly: "allow" }, 'unknown capability "fly"'],
      [{ edit: "maybe" }, 'bad decision "maybe"'],
      [{}, "capability → decision"],
    ] as const;
    for (const [body, msg] of cases) {
      const res = await send("PATCH", "/api/policy/rows/coder", body);
      expect(res.status).toBe(400);
      expect(await error(res)).toContain(msg);
    }
    const missing = await send("PATCH", "/api/policy/rows/ghost", { edit: "ask" });
    expect(missing.status).toBe(404);
  });

  test("428 without If-Match, 412 on a stale etag", async () => {
    await put();
    expect((await send("PATCH", "/api/policy/rows/coder", { edit: "ask" }, { match: null })).status).toBe(428);
    const { etag } = (await get()).body;
    expect((await send("PATCH", "/api/policy/rows/coder", { edit: "deny" })).status).toBe(200);
    expect((await send("PATCH", "/api/policy/rows/coder", { edit: "ask" }, { match: etag })).status).toBe(412);
  });
});
