import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { etagOf } from "../src/claude/text.file.ts";
import { saveManifest } from "../src/install/install.manifest.ts";
import { liveBinPath } from "../src/install/live.binary.ts";
import { type HooksView, makeClaudeSettingsModule } from "../src/server/claude.settings.api.ts";
import { get, makeProject, projectQuery, put, write } from "./claude.fixture.ts";import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
const managedPath = () => join(ctx.home, "managed", "managed-settings.json");
const mod = () => makeClaudeSettingsModule({ managed: () => [managedPath()] });
const userPath = () => join(ctx.claude, "settings.json");
const etag = (path: string) => etagOf(readFileSync(path, "utf8"));

// test-only hook groups
const POLICY_GROUP = { matcher: "^(Bash)$", hooks: [{ type: "command", command: "/opt/cm/bun", args: ["src/cli.ts", "hook", "pre-tool-use"], timeout: 5 }] };
const LIVE_GROUP = { hooks: [{ type: "command", command: liveBinPath(), args: ["hook", "sleep"] }] };
const OTHER = { matcher: "Write", hooks: [{ type: "command", command: "prettier --write" }, { type: "http", url: "https://hooks.example.test/x?token=abc123" }] };
const LONE = { hooks: [{ type: "command", command: "say done" }] };

async function setup() {
  const { db, cwd } = makeProject(ctx.home);
  const path = put(userPath(), { model: "x", hooks: { PreToolUse: [POLICY_GROUP, OTHER], Stop: [LIVE_GROUP, LONE] } });
  put(join(cwd, ".claude", "settings.json"), { hooks: { SessionStart: [{ hooks: [{ type: "command", command: "echo hi" }] }] } });
  put(managedPath(), { hooks: { Stop: [{ hooks: [{ type: "command", command: "org-audit" }] }] } });
  await saveManifest({
    version: 1,
    installs: {},
    policy: { settingsPath: path, entries: [], hook: { group: POLICY_GROUP }, keys: {}, compiledPath: "", appliedAt: "" },
  });
  return { db, cwd, path };
}

const del = (db: ReturnType<typeof makeProject>["db"], body: unknown, ifMatch: string, cwd: string | null = null) =>
  write(mod(), db, "DELETE", `/api/claude/hooks${projectQuery(cwd)}`, body, { headers: { "if-match": ifMatch } });

describe("GET /api/claude/hooks", () => {
  test("lists every entry with its source, ours flag and masked summary", async () => {
    const { db, cwd, path } = await setup();
    const view = (await (await get(mod(), db, `/api/claude/hooks${projectQuery(cwd)}`)).json()) as HooksView;
    expect(view.hooks.map((h) => [h.scope, h.event, h.group, h.index, h.type, h.ours, h.removable])).toEqual([
      ["user", "PreToolUse", 0, 0, "command", true, false],
      ["user", "PreToolUse", 1, 0, "command", false, true],
      ["user", "PreToolUse", 1, 1, "http", false, true],
      ["user", "Stop", 0, 0, "command", true, false], // runs the live claude-manager binary
      ["user", "Stop", 1, 0, "command", false, true],
      ["project", "SessionStart", 0, 0, "command", false, true],
      ["managed", "Stop", 0, 0, "command", false, false],
    ]);
    expect(view.hooks[1]).toMatchObject({ matcher: "Write", summary: "prettier --write" });
    expect(view.hooks[2]!.summary).not.toContain("abc123");
    expect(view.etags).toEqual({ user: etag(path), project: etag(join(cwd, ".claude", "settings.json")), local: "none" });
  });
});

describe("hook detail and home paths", () => {
  test("detail is the full masked command capped at 4 KB, and no row shows the absolute home", async () => {
    const { db } = makeProject(ctx.home);
    const long = { hooks: [{ type: "command", command: `${ctx.home}/bin/run.sh`, args: ["--token=abc123xyz", "x".repeat(5000)] }] };
    put(userPath(), { hooks: { Stop: [long] } });
    const view = (await (await get(mod(), db, "/api/claude/hooks")).json()) as HooksView;
    const row = view.hooks[0]!;
    expect(row.detail.startsWith("~/bin/run.sh")).toBe(true);
    expect(row.detail.length).toBeLessThanOrEqual(4096);
    expect(row.detail.length).toBeGreaterThan(row.summary.length);
    expect(row.detail).not.toContain("abc123xyz");
    expect(JSON.stringify(view.hooks)).not.toContain(ctx.home);
  });
});

describe("DELETE /api/claude/hooks", () => {
  test("claude-manager's hook (manifest group or binary) is 409 and the file is unchanged", async () => {
    const { db, path } = await setup();
    const before = readFileSync(path, "utf8");
    for (const [event, group] of [["PreToolUse", 0], ["Stop", 0]] as const) {
      const res = await del(db, { scope: "user", event, group, index: 0, confirm: true }, etag(path));
      expect(res.status).toBe(409);
      expect(((await res.json()) as { error: string }).error).toContain("set by claude-manager");
    }
    expect(readFileSync(path, "utf8")).toBe(before);
  });

  test("a dev-mode hook (src/cli.ts hook …, or a command ending in hook sleep) is 409 with no manifest", async () => {
    const { db } = makeProject(ctx.home);
    const dev = { hooks: [{ type: "command", command: "bun /work/cm/src/cli.ts hook pre-tool-use --x" }] };
    const sleep = { hooks: [{ type: "command", command: "/opt/bun", args: ["run", "start", "hook", "sleep"] }] };
    const path = put(userPath(), { hooks: { PreToolUse: [POLICY_GROUP, dev], Stop: [sleep] } });
    const before = readFileSync(path, "utf8");
    for (const [event, group] of [["PreToolUse", 0], ["PreToolUse", 1], ["Stop", 0]] as const) {
      expect((await del(db, { scope: "user", event, group, index: 0, confirm: true }, etag(path))).status).toBe(409);
    }
    expect(readFileSync(path, "utf8")).toBe(before);
  });

  test("confirm is required", async () => {
    const { db, path } = await setup();
    expect((await del(db, { scope: "user", event: "Stop", group: 1, index: 0 }, etag(path))).status).toBe(400);
    expect((await del(db, { scope: "user", event: "Stop", group: 1, index: 0, confirm: "yes" }, etag(path))).status).toBe(400);
  });

  test("removes one entry, keeps the rest of the group", async () => {
    const { db, path } = await setup();
    const res = await del(db, { scope: "user", event: "PreToolUse", group: 1, index: 0, confirm: true }, etag(path));
    expect(res.status).toBe(200);
    const after = JSON.parse(readFileSync(path, "utf8"));
    expect(after.hooks.PreToolUse).toEqual([POLICY_GROUP, { matcher: "Write", hooks: [OTHER.hooks[1]] }]);
    expect(((await res.json()) as HooksView).etags.user).toBe(etag(path));
  });

  test("empty group, event list and hooks object are pruned", async () => {
    const { db, cwd } = await setup();
    const proj = join(cwd, ".claude", "settings.json");
    const res = await del(db, { scope: "project", event: "SessionStart", group: 0, index: 0, confirm: true }, etag(proj), cwd);
    expect(res.status).toBe(200);
    expect(JSON.parse(readFileSync(proj, "utf8"))).toEqual({});
    const path = userPath();
    expect((await del(db, { scope: "user", event: "Stop", group: 1, index: 0, confirm: true }, etag(path))).status).toBe(200);
    expect(JSON.parse(readFileSync(path, "utf8")).hooks.Stop).toEqual([LIVE_GROUP]);
  });

  test("managed scope 409, unknown entry 404, stale etag 412, missing If-Match 428, bad input 400", async () => {
    const { db, path } = await setup();
    const tag = etag(path);
    expect((await del(db, { scope: "managed", event: "Stop", group: 0, index: 0, confirm: true }, tag)).status).toBe(409);
    expect((await del(db, { scope: "user", event: "Stop", group: 9, index: 0, confirm: true }, tag)).status).toBe(404);
    expect((await del(db, { scope: "user", event: "Stop", group: 1, index: 0, confirm: true }, "stale")).status).toBe(412);
    const noMatch = await write(mod(), db, "DELETE", "/api/claude/hooks", { scope: "user", event: "Stop", group: 1, index: 0, confirm: true });
    expect(noMatch.status).toBe(428);
    expect((await del(db, { scope: "user", event: "../x", group: 1, index: 0, confirm: true }, tag)).status).toBe(400);
    expect((await del(db, { scope: "user", event: "Stop", group: -1, index: 0, confirm: true }, tag)).status).toBe(400);
  });
});
