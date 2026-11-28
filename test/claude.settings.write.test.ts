import { describe, expect, test } from "bun:test";
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { patchSettingsFile } from "../src/claude/settings.write.ts";
import { backupFile, etagOf, MAX_FILE_BACKUPS, writeTextAtomic } from "../src/claude/text.file.ts";
import { saveManifest } from "../src/install/install.manifest.ts";
import { makeClaudeSettingsModule } from "../src/server/claude.settings.api.ts";
import type { SettingsView } from "../src/server/claude.types.ts";
import { makeProject, projectQuery, put, write } from "./claude.fixture.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
const managedPath = () => join(ctx.home, "managed", "managed-settings.json");
const mod = () => makeClaudeSettingsModule({ managed: () => [managedPath()] });
const userPath = () => join(ctx.claude, "settings.json");
const etag = (path: string) => etagOf(readFileSync(path, "utf8"));
const backups = () => (existsSync(join(ctx.app, "backups")) ? readdirSync(join(ctx.app, "backups")) : []);

function patch(body: unknown, ifMatch: string | null, cwd: string | null = null, db = makeProject(ctx.home).db) {
  return write(mod(), db, "PATCH", `/api/claude/settings${projectQuery(cwd)}`, body, { headers: ifMatch === null ? {} : { "if-match": ifMatch } });
}

describe("PATCH /api/claude/settings", () => {
  test("writes one key; key order, unknown keys and the indent survive; a backup exists; the old etag is then 412", async () => {
    const { db, cwd } = makeProject(ctx.home);
    const path = put(join(cwd, ".claude", "settings.local.json"), '{\n    "zeta": 1,\n    "spinnerTipsEnabled": true,\n    "custom": { "b": 2, "a": 1 }\n}\n');
    const old = etag(path);
    const res = await patch({ scope: "local", key: "spinnerTipsEnabled", value: false }, old, cwd, db);
    expect(res.status).toBe(200);
    expect(readFileSync(path, "utf8")).toBe('{\n    "zeta": 1,\n    "spinnerTipsEnabled": false,\n    "custom": {\n        "b": 2,\n        "a": 1\n    }\n}\n');
    const v = (await res.json()) as SettingsView;
    expect(v.sources.find((s) => s.path === path)!.etag).toBe(etag(path));
    expect(backups().filter((f) => f.endsWith("-claude-local-settings.json"))).toHaveLength(1);
    expect((await patch({ scope: "local", key: "spinnerTipsEnabled", value: true }, old, cwd, db)).status).toBe(412);
  });

  test("a missing If-Match is 428; a missing file takes etag none and is created", async () => {
    expect((await patch({ scope: "user", key: "model", value: "opus" }, null)).status).toBe(428);
    expect((await patch({ scope: "user", key: "model", value: "opus" }, "none")).status).toBe(200);
    expect(JSON.parse(readFileSync(userPath(), "utf8"))).toEqual({ model: "opus" });
  });

  test("null deletes the key", async () => {
    const path = put(userPath(), { model: "x", language: "en" });
    expect((await patch({ scope: "user", key: "model", value: null }, etag(path))).status).toBe(200);
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ language: "en" });
  });

  test("keys off the allowlist and bad values are 400", async () => {
    const tag = etag(put(userPath(), {}));
    const cases: unknown[] = [
      { scope: "user", key: "env", value: { A: "1" } },
      { scope: "user", key: "apiKeyHelper", value: "/bin/x" },
      { scope: "user", key: "enabledPlugins", value: {} },
      { scope: "user", key: "effortLevel", value: "max" },
      { scope: "user", key: "cleanupPeriodDays", value: 0 },
      { scope: "user", key: "spinnerTipsEnabled", value: "yes" },
      { scope: "user", key: "model", value: "bad model;rm" },
      { scope: "user", key: "language", value: "x".repeat(41) },
      { scope: "nope", key: "model", value: "x" },
      { scope: "local", key: "model", value: "x" }, // local needs ?project=
    ];
    for (const body of cases) expect({ body, status: (await patch(body, tag)).status }).toEqual({ body, status: 400 });
  });

  test("the managed scope and a key managed settings set are 409", async () => {
    put(managedPath(), { model: "org-model" });
    const tag = etag(put(userPath(), {}));
    expect((await patch({ scope: "managed", key: "language", value: "en" }, tag)).status).toBe(409);
    const res = await patch({ scope: "user", key: "model", value: "mine" }, tag);
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toContain("managed");
  });

  test("a key claude-manager owns in that file is 409 with the Roles/Policy hint", async () => {
    const path = put(userPath(), { model: "x" });
    await saveManifest({
      version: 1,
      installs: { u: { scope: "user", agentsDir: "", settingsPath: path, files: {}, settings: { keys: { model: { written: "x" } } }, installedAt: "" } },
    });
    const res = await patch({ scope: "user", key: "model", value: "y" }, etag(path));
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toContain("claude-manager policy revert");
  });

  test("a file that doesn't parse is 409 and is left alone", async () => {
    const path = put(userPath(), '{ "model": "x", }');
    const res = await patch({ scope: "user", key: "model", value: "y" }, etag(path));
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toContain("fix the JSON first");
    expect(readFileSync(path, "utf8")).toBe('{ "model": "x", }');
  });
});

describe("text.file and settings.write mechanics", () => {
  test("a symlinked file is written through to its target, which keeps its mode", async () => {
    const real = put(join(ctx.home, "dotfiles", "settings.json"), { a: 1 });
    chmodSync(real, 0o640);
    mkdirSync(ctx.claude, { recursive: true });
    symlinkSync(real, userPath());
    await patchSettingsFile(userPath(), etag(real), (o) => void (o.model = "m"), { scope: "user" });
    expect(readFileSync(real, "utf8")).toBe('{\n  "a": 1,\n  "model": "m"\n}\n');
    expect(statSync(real).mode & 0o777).toBe(0o640);
    expect(lstatSync(userPath()).isSymbolicLink()).toBe(true);
  });

  test("a no-op mutate writes nothing and keeps the etag", async () => {
    const path = put(userPath(), '{"model":"x"}');
    const out = await patchSettingsFile(path, etag(path), () => {});
    expect(out).toEqual({ etag: etag(path), backup: undefined, changed: false });
    expect(readFileSync(path, "utf8")).toBe('{"model":"x"}');
  });

  test("tab indent is kept", async () => {
    const path = put(userPath(), '{\n\t"a": 1\n}\n');
    await patchSettingsFile(path, etag(path), (o) => void (o.b = 2));
    expect(readFileSync(path, "utf8")).toBe('{\n\t"a": 1,\n\t"b": 2\n}\n');
  });

  test("backups are pruned to the newest 20 per suffix, other suffixes untouched", async () => {
    const path = put(userPath(), { a: 1 });
    const dir = join(ctx.app, "backups");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "0000-old-other.json"), "x");
    for (let i = 0; i < MAX_FILE_BACKUPS + 5; i++) await backupFile(path, "claude-user-settings.json");
    const mine = backups().filter((f) => f.endsWith("-claude-user-settings.json"));
    expect(mine).toHaveLength(MAX_FILE_BACKUPS);
    expect(backups()).toContain("0000-old-other.json");
    expect(await backupFile(join(ctx.home, "missing.json"), "x.json")).toBeUndefined();
  });

  test("writeTextAtomic creates missing dirs and leaves no tmp file", async () => {
    const path = join(ctx.home, "new", "dir", "file.json");
    await writeTextAtomic(path, "{}\n");
    expect(readFileSync(path, "utf8")).toBe("{}\n");
    expect(readdirSync(join(ctx.home, "new", "dir"))).toEqual(["file.json"]);
  });
});
