import { describe, expect, test } from "bun:test";
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { displayPath } from "../src/claude/path.display.ts";
import { PARSE_ERROR_HINT, patchSettingsFile } from "../src/claude/settings.write.ts";
import { backupFile, etagOf, LINK_OUTSIDE_MESSAGE, MAX_FILE_BACKUPS, writeTextAtomic } from "../src/claude/text.file.ts";
import { saveManifest } from "../src/install/install.manifest.ts";
import { makeClaudeSettingsModule } from "../src/server/claude.settings.api.ts";
import type { SettingsView } from "../src/server/claude.types.ts";
import { MAX_BODY_BYTES } from "../src/server/write.guard.ts";
import { get, makeProject, projectQuery, put, write } from "./claude.fixture.ts";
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
    expect(v.sources.find((s) => s.path === displayPath(path))!.etag).toBe(etag(path));
    expect(backups().filter((f) => /-claude-settings-local-[0-9a-f]{8}-settings\.local\.json$/.test(f))).toHaveLength(1);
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
    expect(((await res.json()) as { error: string }).error).toContain("claude-manager policy disable");
  });

  test("a file that doesn't parse is 409 and is left alone", async () => {
    const path = put(userPath(), '{ "model": "x", }');
    const res = await patch({ scope: "user", key: "model", value: "y" }, etag(path));
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toContain(PARSE_ERROR_HINT);
    expect(readFileSync(path, "utf8")).toBe('{ "model": "x", }');
  });

  test("cwd below the git root with a legacy copy: writableEtags names the root file, and writing with it works", async () => {
    const { db, cwd } = makeProject(ctx.home);
    const sub = join(cwd, "pkg");
    db.run("INSERT INTO sessions (id, project_cwd, last_ts) VALUES ('s-sub', ?, ?)", [sub, new Date().toISOString()]);
    put(join(sub, ".claude", "settings.local.json"), { language: "fr" });
    const root = put(join(cwd, ".claude", "settings.local.json"), { model: "m" });
    const view = (await (await get(mod(), db, `/api/claude/settings${projectQuery(sub)}`)).json()) as SettingsView;
    expect(view.sources.find((s) => s.scope === "local")!.readOnly).toBe(true); // the legacy row comes first
    expect(view.writableEtags?.local).toBe(etag(root));
    const ok = await patch({ scope: "local", key: "spinnerTipsEnabled", value: false }, view.writableEtags!.local!, sub, db);
    expect(ok.status).toBe(200);
    expect(JSON.parse(readFileSync(root, "utf8"))).toEqual({ model: "m", spinnerTipsEnabled: false });
  });
});

describe("DELETE /api/claude/hooks body", () => {
  test("the cap counts bytes, not characters", async () => {
    const pad = "é".repeat(MAX_BODY_BYTES / 2 + 10); // under the cap in chars, over it in UTF-8 bytes
    const res = await write(mod(), makeProject(ctx.home).db, "DELETE", "/api/claude/hooks", { confirm: true, pad }, { headers: { "if-match": "none" } });
    expect(res.status).toBe(413);
  });
});

describe("text.file and settings.write mechanics", () => {
  test("a symlink inside claudeDir is written through to its target, which keeps its mode", async () => {
    const real = put(join(ctx.claude, "dotfiles", "settings.json"), { a: 1 });
    chmodSync(real, 0o640);
    symlinkSync(real, userPath());
    const out = await patchSettingsFile(userPath(), etag(real), (o) => void (o.model = "m"), { scope: "user" });
    expect(readFileSync(real, "utf8")).toBe('{\n  "a": 1,\n  "model": "m"\n}\n');
    expect(statSync(real).mode & 0o777).toBe(0o640);
    expect(statSync(out.backup!).mode & 0o777).toBe(0o640); // the backup keeps the source mode
    expect(lstatSync(userPath()).isSymbolicLink()).toBe(true);
  });

  test("a symlinked settings file pointing outside its roots is 409 and the target is unchanged", async () => {
    const { db, cwd } = makeProject(ctx.home);
    const outside = put(join(ctx.home, "outside", "x.json"), { a: 1 });
    mkdirSync(join(cwd, ".claude"), { recursive: true });
    symlinkSync(outside, join(cwd, ".claude", "settings.local.json"));
    const res = await patch({ scope: "local", key: "model", value: "m" }, etag(outside), cwd, db);
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toContain("link to somewhere else");
    expect(JSON.parse(readFileSync(outside, "utf8"))).toEqual({ a: 1 });
    expect(backups()).toEqual([]); // refused before the outside bytes were copied
  });

  test("a no-op mutate writes nothing and keeps the etag", async () => {
    const path = put(userPath(), '{"model":"x"}');
    const out = await patchSettingsFile(path, etag(path), () => {});
    expect(out).toEqual({ etag: etag(path), backup: undefined, changed: false });
    expect(readFileSync(path, "utf8")).toBe('{"model":"x"}');
  });

  test("CRLF line endings are kept", async () => {
    const path = put(userPath(), '{\r\n  "a": 1\r\n}\r\n');
    await patchSettingsFile(path, etag(path), (o) => void (o.b = 2));
    expect(readFileSync(path, "utf8")).toBe('{\r\n  "a": 1,\r\n  "b": 2\r\n}\r\n');
  });

  test("backups are per real file: two files of one scope don't share a suffix", async () => {
    const { db, cwd } = makeProject(ctx.home);
    const other = makeProject(ctx.home, "other");
    for (const [d, c] of [[db, cwd], [other.db, other.cwd]] as const) {
      const p = put(join(c, ".claude", "settings.local.json"), { model: "a" });
      expect((await patch({ scope: "local", key: "model", value: "b" }, etag(p), c, d)).status).toBe(200);
    }
    const local = backups().filter((f) => f.includes("claude-settings-local-") && !f.endsWith(".source"));
    expect(new Set(local.map((f) => f.replace(/^.*?-claude-/, ""))).size).toBe(2);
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

  test("a settings file linked outside is refused (409) before it is read or parsed", async () => {
    const { cwd } = makeProject(ctx.home);
    const broken = "{ broken";
    const outside = put(join(ctx.home, "outside", "s.json"), broken);
    mkdirSync(join(cwd, ".claude"), { recursive: true });
    const link = join(cwd, ".claude", "settings.local.json");
    symlinkSync(outside, link);
    // The etag matches, so before the fix this got as far as parsing and answered the parse hint.
    const err = (await patchSettingsFile(link, etagOf(broken), () => {}).catch((e: unknown) => e)) as Error;
    expect(err.message).toBe(LINK_OUTSIDE_MESSAGE);
    expect(err.message).not.toContain(PARSE_ERROR_HINT);
    expect(readFileSync(outside, "utf8")).toBe(broken);
  });

  test("writeTextAtomic creates missing dirs and leaves no tmp file", async () => {
    const path = join(ctx.home, "new", "dir", "file.json");
    await writeTextAtomic(path, "{}\n");
    expect(readFileSync(path, "utf8")).toBe("{}\n");
    expect(readdirSync(join(ctx.home, "new", "dir"))).toEqual(["file.json"]);
  });
});
