import { describe, expect, test } from "bun:test";
import { linkSync, mkdirSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { displayPath } from "../src/claude/path.display.ts";
import { LINKED_OUTSIDE_ERROR, readSources } from "../src/claude/settings.read.ts";
import { hostStatePath } from "../src/host/host.paths.ts";
import { saveState } from "../src/host/host.state.ts";
import { saveManifest } from "../src/install/install.manifest.ts";
import { makeClaudeSettingsModule } from "../src/server/claude.settings.api.ts";
import type { ClaudeProject, EffectiveKey, SettingsView } from "../src/server/claude.types.ts";
import { get, makeProject, projectQuery, put } from "./claude.fixture.ts";
import { useTempHome } from "./test.home.ts";
import { slash } from "./test.platform.ts";

const ctx = useTempHome();
const managedPath = () => join(ctx.home, "managed", "managed-settings.json");
const mod = () => makeClaudeSettingsModule({ managed: () => [managedPath()] });

async function view(cwd: string | null, db = makeProject(ctx.home).db): Promise<SettingsView> {
  const res = await get(mod(), db, `/api/claude/settings${projectQuery(cwd)}`);
  expect(res.status).toBe(200);
  return (await res.json()) as SettingsView;
}
const key = (v: SettingsView, k: string) => v.effective.find((e) => e.key === k) as EffectiveKey;

describe("GET /api/claude/projects", () => {
  test("managers from state.json come first, then recent ingest projects; temp dirs are left out", async () => {
    const { db, cwd } = makeProject(ctx.home);
    const mgr = join(ctx.home, "code", "boss");
    saveState({ version: 1, managers: [{ id: "m1", cwd: mgr } as never], pins: {} });
    db.run("INSERT INTO sessions (id, project_cwd, last_ts) VALUES ('s-tmp', '/tmp', ?)", [new Date().toISOString()]);
    const list = (await (await get(mod(), db, "/api/claude/projects")).json()) as ClaudeProject[];
    expect(list.map((p) => [p.cwd, p.manager])).toEqual([[mgr, true], [cwd, false]]);
    expect({ ...list[1], path_display: slash(list[1]!.path_display) }).toMatchObject({ name: "proj", path_display: "~/code/proj", root: cwd });
  });
});

describe("GET /api/claude/settings", () => {
  test("scalars take the highest scope and list what they override", async () => {
    const { db, cwd } = makeProject(ctx.home);
    put(join(ctx.claude, "settings.json"), { model: "user-model", language: "en" });
    put(join(cwd, ".claude", "settings.json"), { model: "project-model" });
    put(join(cwd, ".claude", "settings.local.json"), { model: "local-model" });
    const v = await view(cwd, db);
    expect(v.sources.map((s) => [s.scope, s.exists])).toEqual([["user", true], ["project", true], ["local", true], ["managed", false]]);
    expect(key(v, "model")).toMatchObject({
      value: "local-model", source: "local", lockedBy: null, editable: { type: "string", max: 100 },
      overridden: [{ scope: "project", value: "project-model" }, { scope: "user", value: "user-model" }],
    });
    expect(key(v, "language")).toMatchObject({ value: "en", source: "user", overridden: [] });
  });

  test("arrays are concatenated and deduped with a source per entry", async () => {
    const { db, cwd } = makeProject(ctx.home);
    put(join(ctx.claude, "settings.json"), { permissions: { allow: ["A", "B"] } });
    put(join(cwd, ".claude", "settings.local.json"), { permissions: { allow: ["B", "C"] } });
    expect(key(await view(cwd, db), "permissions.allow")).toMatchObject({
      source: "local", editable: { type: "list" },
      value: [{ value: "A", source: "user" }, { value: "B", source: "user" }, { value: "C", source: "local" }],
    });
  });

  test("non-merging keys take the highest scope's whole value", async () => {
    const { db, cwd } = makeProject(ctx.home);
    put(join(ctx.claude, "settings.json"), { modelSettings: { a: 1, b: 2 } });
    put(join(cwd, ".claude", "settings.json"), { modelSettings: { a: 3 } });
    expect(key(await view(cwd, db), "modelSettings")).toMatchObject({ value: { a: 3 }, source: "project" });
  });

  test("a key managed settings set is locked", async () => {
    put(join(ctx.claude, "settings.json"), { spinnerTipsEnabled: true });
    put(managedPath(), { spinnerTipsEnabled: false, permissions: { deny: ["X"] } });
    const v = await view(null);
    expect(key(v, "spinnerTipsEnabled")).toMatchObject({ value: false, source: "managed", lockedBy: "managed" });
    expect(key(v, "permissions.deny").lockedBy).toBe("managed");
    expect(v.sources.find((s) => s.scope === "managed")).toMatchObject({ readOnly: true, exists: true });
  });

  test("a key claude-manager recorded for that file is locked by claude-manager", async () => {
    const path = put(join(ctx.claude, "settings.json"), { agent: "manager", model: "x" });
    await saveManifest({
      version: 1,
      installs: { u: { scope: "user", agentsDir: join(ctx.claude, "agents"), settingsPath: path, files: {}, settings: { keys: { agent: { written: "manager" } } }, installedAt: "" } },
    });
    const v = await view(null);
    expect(key(v, "agent").lockedBy).toBe("claude-manager");
    expect(key(v, "model").lockedBy).toBe(null);
  });

  test("broken JSON is an error row and the other files still merge", async () => {
    const { db, cwd } = makeProject(ctx.home);
    put(join(ctx.claude, "settings.json"), { model: "u" });
    put(join(cwd, ".claude", "settings.json"), '{ "model": "p", }');
    const v = await view(cwd, db);
    const row = v.sources.find((s) => s.scope === "project")!;
    expect(row).toMatchObject({ exists: true, raw: null });
    expect(row.error).toContain("strict JSON");
    expect(row.etag).not.toBe("none");
    expect(v.warnings.some((w) => w.includes("strict JSON"))).toBe(true);
    expect(key(v, "model").value).toBe("u");
  });

  test("a file over 1 MiB is an error row and is never parsed", async () => {
    put(join(ctx.claude, "settings.json"), `{"model":"${"x".repeat(1024 * 1024)}"}`);
    const v = await view(null);
    expect(v.sources[0]!.error).toContain("byte limit");
    expect(v.effective.filter((k) => k.source !== null)).toEqual([]);
  });

  test("a non-merging array key takes the highest scope's whole list", async () => {
    const { db, cwd } = makeProject(ctx.home);
    put(join(ctx.claude, "settings.json"), { availableModels: ["opus", "sonnet"] });
    put(join(cwd, ".claude", "settings.local.json"), { availableModels: ["haiku"] });
    expect(key(await view(cwd, db), "availableModels")).toMatchObject({ value: ["haiku"], source: "local", overridden: [{ scope: "user", value: ["opus", "sonnet"] }] });
  });

  test("allowlisted keys nobody sets are rows with source null; managed locks still apply", async () => {
    put(join(ctx.claude, "settings.json"), { model: "m" });
    put(managedPath(), { language: "en" });
    const v = await view(null);
    expect(key(v, "effortLevel")).toEqual({ key: "effortLevel", value: undefined, source: null, overridden: [], editable: { type: "enum", values: ["low", "medium", "high", "xhigh"] }, lockedBy: null } as never);
    expect(v.effective.filter((k) => k.key === "model")).toHaveLength(1);
    expect(key(v, "language")).toMatchObject({ source: "managed", lockedBy: "managed" });
  });

  test("raw and effective values are masked", async () => {
    put(join(ctx.claude, "settings.json"), { env: { FOO_TOKEN: "plain", HOME_REF: "${HOME}" }, apiKeyHelper: "/bin/echo sk-ant-test-only-1234" });
    const res = await get(mod(), makeProject(ctx.home).db, "/api/claude/settings");
    const text = await res.text();
    expect(text).not.toContain("plain");
    expect(text).not.toContain("sk-ant-test");
    expect(text).toContain("${HOME}");
  });

  test("no project: only the user and managed scopes are shown", async () => {
    expect((await view(null)).sources.map((s) => s.scope)).toEqual(["user", "managed"]);
  });

  test("an unknown project is a 404, for settings and hooks alike", async () => {
    const { db } = makeProject(ctx.home);
    for (const path of ["/api/claude/settings", "/api/claude/hooks"]) {
      const res = await get(mod(), db, `${path}${projectQuery(join(ctx.home, "elsewhere"))}`);
      expect(res.status).toBe(404);
    }
  });

  test("the legacy cwd local copy is read and shown read-only", async () => {
    const { db, cwd } = makeProject(ctx.home);
    const sub = join(cwd, "pkg");
    db.run("INSERT INTO sessions (id, project_cwd, last_ts) VALUES ('s-sub', ?, ?)", [sub, new Date().toISOString()]);
    put(join(sub, ".claude", "settings.local.json"), { language: "fr" });
    const v = await view(sub, db);
    expect(v.sources.filter((s) => s.scope === "local").map((s) => [s.path, s.readOnly])).toEqual([
      [displayPath(join(sub, ".claude", "settings.local.json")), true],
      [displayPath(join(cwd, ".claude", "settings.local.json")), false],
    ]);
    expect(v.sources.every((s) => !s.path.startsWith(ctx.home))).toBe(true); // HOME is shown as ~
    const loaded = await readSources(sub); // the raw path stays server side for reads and writes
    expect(loaded.find((s) => s.file.scope === "local" && !s.source.readOnly)!.file.path).toBe(join(cwd, ".claude", "settings.local.json"));
    expect(key(v, "language").value).toBe("fr");
    expect(v.warnings.some((w) => w.includes("older local settings"))).toBe(true);
  });

  test("a settings file symlinked or hard linked outside its roots is an error row and is never read", async () => {
    const { db, cwd } = makeProject(ctx.home);
    const outside = put(join(ctx.home, "outside", "s.json"), { model: "leak-model", language: "leak" });
    mkdirSync(join(cwd, ".claude"), { recursive: true });
    mkdirSync(ctx.claude, { recursive: true });
    symlinkSync(outside, join(cwd, ".claude", "settings.local.json"));
    linkSync(outside, join(ctx.claude, "settings.json"));
    const v = await view(cwd, db);
    for (const scope of ["user", "local"]) {
      expect(v.sources.find((s) => s.scope === scope)).toMatchObject({ error: LINKED_OUTSIDE_ERROR, raw: null });
    }
    expect(JSON.stringify(v)).not.toContain("leak");
  });

  test("HOME is never a project; a broken state.json drops the managers instead of failing", async () => {
    const { db, cwd } = makeProject(ctx.home);
    db.run("INSERT INTO sessions (id, project_cwd, last_ts) VALUES ('s-home', ?, ?)", [ctx.home, new Date().toISOString()]);
    put(hostStatePath(), "{ not json");
    const res = await get(mod(), db, "/api/claude/projects");
    expect(res.status).toBe(200);
    expect(((await res.json()) as ClaudeProject[]).map((p) => p.cwd)).toEqual([cwd]);
    expect((await get(mod(), db, `/api/claude/settings${projectQuery(ctx.home)}`)).status).toBe(404);
  });
});

describe("GET /api/claude/settings: why a row is read-only", () => {
  test("a refused key carries a server reason; editable rows do not; env values stay out", async () => {
    put(join(ctx.claude, "settings.json"), { model: "m", apiKeyHelper: "x", env: { NODE_OPTIONS: "--secret-flag", MY_VAR: "1" }, odd: { tokenValue: 1 } });
    const v = await view(null);
    expect(key(v, "model").why).toBeUndefined();
    expect(key(v, "env.MY_VAR").why).toBeUndefined();
    expect(key(v, "apiKeyHelper").why).toContain("JSON file");
    expect(key(v, "env.NODE_OPTIONS").why).toContain("NODE_OPTIONS");
    expect(key(v, "odd.tokenValue").why).toContain("settings file");
    expect(JSON.stringify(v)).not.toContain("--secret-flag");
  });
});
