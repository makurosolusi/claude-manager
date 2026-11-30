import type { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { run } from "../src/cli.ts";
import { configPath } from "../src/config/config.store.ts";
import { openDb } from "../src/db/db.schema.ts";
import { policySnapshotPath } from "../src/policy/policy.paths.ts";
import { SECRET_DENY_RULES } from "../src/policy/policy.presets.ts";
import { handleRequest } from "../src/server/dashboard.api.ts";
import type { PolicyPreview, PolicyResponse, PolicyWriteResult } from "../src/server/policy.types.ts";
import type { WriteSession } from "../src/server/write.guard.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
const PORT = 5757;
const BASE = `http://127.0.0.1:${PORT}`;
const TOKEN = "t".repeat(64); // test-only token
const RW: WriteSession = { readOnly: false, token: TOKEN };
const RO: WriteSession = { readOnly: true, token: null };
const BALANCED = { preset: "balanced", scope: "user" };
const READ_ONLY_ERROR = "dashboard is read-only (started with --read-only)";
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
const preview = async (input: unknown = BALANCED) => send("POST", "/api/policy/preview", input, { match: null });
const put = async (input: Record<string, unknown> = BALANCED, over: Over = {}) => {
  const p = (await (await preview(input)).json()) as PolicyPreview;
  return send("PUT", "/api/policy", { ...input, confirm: true }, { match: p.etag, ...over });
};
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
  test("not set up: 200, Balanced preview rows, installed scope, works read-only, no CORS headers", async () => {
    const { res, body } = await get("/api/policy", RO);
    expect(res.status).toBe(200);
    expect([...res.headers.keys()].filter((k) => k.startsWith("access-control-"))).toEqual([]);
    expect(body.status).toBe("not_set_up");
    expect(body.config).toBeNull();
    expect(body.settings_path).toBeNull();
    expect(body.installed_scopes).toEqual(["user"]);
    expect(body.rows.map((r) => r.row)).toContain("coder");
    expect(body.rows.find((r) => r.row === "coder")!.cells.edit).toEqual({ decision: "allow", source: "preset" });
    expect(body.etag).toMatch(/^[0-9a-f]{64}$/);
  });

  test("after PUT: enforced, settings path and hook command; a removed hook group is drift", async () => {
    expect((await put()).status).toBe(200);
    const { body } = await get();
    expect(body.status).toBe("enforced");
    expect(body.reasons).toEqual([]);
    expect(body.settings_path).toBe(settingsFile());
    expect(body.hook_command).toEndWith("hook pre-tool-use");
    const s = JSON.parse(text(settingsFile()));
    delete s.hooks;
    writeFileSync(settingsFile(), JSON.stringify(s));
    const after = (await get()).body;
    expect(after.status).toBe("drift");
    expect(after.reasons[0]).toContain("policy hook missing");
  });

  test("from source: hook_source is source and can_apply follows the dev env var", async () => {
    delete process.env.CLAUDE_MANAGER_DEV_POLICY; // useTempHome restores it after the test
    const off = (await get()).body;
    expect(off.hook_source).toBe("source");
    expect(off.can_apply).toBe(false);
    process.env.CLAUDE_MANAGER_DEV_POLICY = "1";
    const on = (await get()).body;
    expect(on.hook_source).toBe("source");
    expect(on.can_apply).toBe(true);
  });

  test("unknown sub-path is 404, unknown method is 405", async () => {
    expect((await get("/api/policy/nope")).res.status).toBe(404);
    expect((await send("POST", "/api/policy", BALANCED)).status).toBe(405);
  });
});

describe("POST /api/policy/preview", () => {
  test("200 lists the secret deny rules and the hook (no push or rm ask rule), and writes nothing", async () => {
    const before = [text(configPath()), text(settingsFile())];
    const res = await preview();
    expect(res.status).toBe(200);
    const p = (await res.json()) as PolicyPreview;
    expect(p.settings_path).toBe(settingsFile());
    const added = p.changes.filter((c) => c.op === "add").map((c) => c.value);
    for (const rule of SECRET_DENY_RULES) expect(added).toContain(rule);
    expect(p.changes.filter((c) => c.list === "permissions.ask")).toEqual([]);
    expect(added).not.toContain("Bash(git push *)"); // push is the hook's job now
    expect(p.changes.some((c) => c.list === "hooks.PreToolUse")).toBe(true);
    expect([text(configPath()), text(settingsFile())]).toEqual(before);
    expect(existsSync(policySnapshotPath())).toBe(false);
  });

  test("workersAskManager is accepted; a non-boolean or the removed rm field is a 400", async () => {
    expect((await preview({ ...BALANCED, workersAskManager: false })).status).toBe(200);
    const bad = await preview({ ...BALANCED, workersAskManager: "no" });
    expect(bad.status).toBe(400);
    expect(await error(bad)).toContain("workersAskManager: expected true or false");
    expect((await preview({ ...BALANCED, protectRecursiveDelete: false })).status).toBe(400);
  });

  test("handbackGuard: a boolean lands in the snapshot, anything else is a 400", async () => {
    expect(await error(await preview({ ...BALANCED, handbackGuard: "no" }))).toContain("handbackGuard: expected true or false");
    await put({ ...BALANCED, handbackGuard: false });
    expect(JSON.parse(text(policySnapshotPath())).handbackGuard).toBe(false);
  });

  test("workersAskManager survives a PUT that leaves it out", async () => {
    await put({ ...BALANCED, workersAskManager: false });
    expect(JSON.parse(text(configPath())).policy.workersAskManager).toBe(false);
    await put();
    expect(JSON.parse(text(configPath())).policy.workersAskManager).toBe(false);
    expect(JSON.parse(text(policySnapshotPath())).workersAskManager).toBe(false);
  });

  test("400: unknown field, bad preset, bad scope, shell metacharacters, bad override", async () => {
    const cases = [
      [{ ...BALANCED, extra: 1 }, 'unknown field "extra"'],
      [{ ...BALANCED, preset: "yolo" }, 'unknown preset "yolo"'],
      [{ ...BALANCED, scope: "global" }, 'invalid scope "global"'],
      [{ ...BALANCED, testCommands: ["bun test; rm -rf /"] }, "shell metacharacters"],
      [{ ...BALANCED, overrides: { coder: { push: "always" } } }, 'bad decision "always"'],
      [[1], "body must be a JSON object"],
    ] as const;
    for (const [input, msg] of cases) {
      const res = await preview(input);
      expect(res.status).toBe(400);
      expect(await error(res)).toContain(msg);
    }
  });

  test("400 project scope outside a git repo; 409 project scope without a project install", async () => {
    process.chdir(ctx.home);
    expect(await error(await preview({ preset: "balanced", scope: "project" }))).toContain("not inside a git repository");
    const repo = join(ctx.home, "repo");
    mkdirSync(join(repo, ".git"), { recursive: true });
    process.chdir(repo);
    const res = await preview({ preset: "balanced", scope: "project" });
    expect(res.status).toBe(409);
    expect(await error(res)).toContain('Run "claude-manager install --scope project" first');
  });

  test("409 when the settings file is not valid JSON", async () => {
    writeFileSync(settingsFile(), "{ nope");
    const res = await preview();
    expect(res.status).toBe(409);
    expect(await error(res)).toContain(`Fix ${settingsFile()} first`);
  });
});

describe("PUT /api/policy", () => {
  test("200 enables the policy, writes settings and snapshot; result etag matches GET", async () => {
    const res = await put();
    expect(res.status).toBe(200);
    const r = (await res.json()) as PolicyWriteResult;
    expect(r.policy.status).toBe("enforced");
    expect(r.etag).toBe((await get()).body.etag);
    expect(JSON.parse(text(configPath())).policy).toEqual({ enabled: true, preset: "balanced", scope: "user", overrides: {} });
    const s = JSON.parse(text(settingsFile()));
    expect(s.permissions.ask).toBeUndefined();
    expect(s.hooks.PreToolUse).toHaveLength(1);
    expect(JSON.parse(text(policySnapshotPath())).matrix.coder.edit).toBe("allow");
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

  test("400 without confirm, 428 without If-Match, 412 after a hand edit of settings", async () => {
    const noConfirm = await send("PUT", "/api/policy", BALANCED);
    expect(noConfirm.status).toBe(400);
    expect(await error(noConfirm)).toContain('"confirm": true');
    expect((await send("PUT", "/api/policy", { ...BALANCED, confirm: true }, { match: null })).status).toBe(428);
    const { etag } = (await (await preview()).json()) as PolicyPreview;
    writeFileSync(settingsFile(), JSON.stringify({ ...JSON.parse(text(settingsFile())), theme: "dark" }));
    const stale = await send("PUT", "/api/policy", { ...BALANCED, confirm: true }, { match: etag });
    expect(stale.status).toBe(412);
    expect(text(configPath())).not.toContain('"policy"');
  });

  test("project scope at an installed git root writes settings.local.json", async () => {
    const repo = join(ctx.home, "repo");
    mkdirSync(join(repo, ".git"), { recursive: true });
    process.chdir(repo);
    await quiet(["install", "--scope", "project"]);
    const res = await put({ preset: "strict", scope: "project" });
    expect(res.status).toBe(200);
    expect(((await res.json()) as PolicyWriteResult).policy.settings_path).toBe(join(realpathSync(repo), ".claude", "settings.local.json"));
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
      expect((await send("PUT", "/api/policy", { ...BALANCED, confirm: true }, { headers })).status).toBe(status);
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

  test("200 extraPaths: stored, shown on the row and compiled; null goes back to the default; a bad glob is 400", async () => {
    await put();
    const steward = (p: PolicyResponse) => p.rows.find((x) => x.row === "steward")!;
    expect(steward((await get()).body).extraPaths).toMatchObject({ source: "preset", globs: expect.arrayContaining(["~/.claude/CLAUDE.md"]) });
    const res = await send("PATCH", "/api/policy/rows/steward", { extraPaths: ["~/.claude/CLAUDE.md"], shell: "deny" });
    expect(res.status).toBe(200);
    const r = (await res.json()) as PolicyWriteResult;
    expect(steward(r.policy).extraPaths).toEqual({ globs: ["~/.claude/CLAUDE.md"], source: "override" });
    expect(steward(r.policy).cells.shell.decision).toBe("deny");
    expect(JSON.parse(text(policySnapshotPath())).extraPaths.steward).toEqual([{ glob: "~/.claude/CLAUDE.md", re: "^~/\\.claude/CLAUDE\\.md$" }]);
    expect((await send("PATCH", "/api/policy/rows/steward", { extraPaths: null })).status).toBe(200);
    expect(JSON.parse(text(configPath())).policy.extraPaths).toBeUndefined();
    const bad = await send("PATCH", "/api/policy/rows/steward", { extraPaths: ["x/**"] });
    expect(bad.status).toBe(400);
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

  test("409 before set up, 428 without If-Match, 412 on a stale etag", async () => {
    expect((await send("PATCH", "/api/policy/rows/coder", { edit: "ask" })).status).toBe(409);
    await put();
    expect((await send("PATCH", "/api/policy/rows/coder", { edit: "ask" }, { match: null })).status).toBe(428);
    const { etag } = (await get()).body;
    expect((await send("PATCH", "/api/policy/rows/coder", { edit: "deny" })).status).toBe(200);
    expect((await send("PATCH", "/api/policy/rows/coder", { edit: "ask" }, { match: etag })).status).toBe(412);
  });
});

describe("DELETE /api/policy", () => {
  test("200 disables: settings back to the install bytes, snapshot removed, matrix kept; PATCH still works", async () => {
    const installed = text(settingsFile());
    await put();
    await send("PATCH", "/api/policy/rows/coder", { shell: "allow" });
    const res = await send("DELETE", "/api/policy");
    expect(res.status).toBe(200);
    const r = (await res.json()) as PolicyWriteResult;
    expect(r.policy.status).toBe("disabled");
    expect(text(settingsFile())).toBe(installed);
    expect(existsSync(policySnapshotPath())).toBe(false);
    expect(JSON.parse(text(configPath())).policy).toMatchObject({ enabled: false, overrides: { coder: { shell: "allow" } } });
    expect((await send("PATCH", "/api/policy/rows/coder", { edit: "ask" }, { match: r.etag })).status).toBe(200);
  });

  test("409 before set up, 428 without If-Match, 412 on a stale etag", async () => {
    expect((await send("DELETE", "/api/policy")).status).toBe(409);
    await put();
    expect((await send("DELETE", "/api/policy", undefined, { match: null })).status).toBe(428);
    expect((await send("DELETE", "/api/policy", undefined, { match: "0".repeat(64) })).status).toBe(412);
    expect(JSON.parse(text(configPath())).policy.enabled).toBe(true);
  });
});
