import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { MAX_ENV_VALUE_BYTES, REDIRECT_WARNING, SHARED_SECRET_MESSAGE } from "../src/claude/env.write.ts";
import { etagOf } from "../src/claude/text.file.ts";
import { saveManifest } from "../src/install/install.manifest.ts";
import { makeClaudeSettingsModule } from "../src/server/claude.settings.api.ts";
import type { SettingsView } from "../src/server/claude.types.ts";
import { get, makeProject, projectQuery, put, write } from "./claude.fixture.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
const managedPath = () => join(ctx.home, "managed", "managed-settings.json");
const mod = () => makeClaudeSettingsModule({ managed: () => [managedPath()] });
const userPath = () => join(ctx.claude, "settings.json");
const etag = (path: string) => (existsSync(path) ? etagOf(readFileSync(path, "utf8")) : "none");
const json = (path: string) => JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
// Test-only planted values: neither may appear in any response body.
const PLANTED = "PLANTEDenvValue-7f3a9c";
const PLANTED_KEY = "sk-ant-api03-PLANTEDenvSecret00001";

/** Every response body this file sees, so the afterAll hook can scan them all. */
const bodies: string[] = [];
async function patch(body: unknown, ifMatch: string | null, cwd: string | null = null, db = makeProject(ctx.home).db) {
  const res = await write(mod(), db, "PATCH", `/api/claude/settings/env${projectQuery(cwd)}`, body, { headers: ifMatch === null ? {} : { "if-match": ifMatch } });
  const text = await res.clone().text();
  bodies.push(text);
  return res;
}

describe("PATCH /api/claude/settings/env", () => {
  test("set, replace and delete; other keys stay; the answer names the change, never the value; a backup is kept", async () => {
    const path = put(userPath(), { model: "opus", env: { KEEP: "1" } });
    let res = await patch({ scope: "user", name: "MY_VAR", value: PLANTED }, etag(path));
    expect(res.status).toBe(200);
    const answer = (await res.json()) as Record<string, unknown>;
    expect(answer).toMatchObject({ scope: "user", name: "MY_VAR", changed: true, etag: etag(path) });
    expect(Object.keys(answer).sort()).toEqual(["changed", "etag", "name", "scope"]);
    expect(json(path)).toEqual({ model: "opus", env: { KEEP: "1", MY_VAR: PLANTED } });
    res = await patch({ scope: "user", name: "MY_VAR", value: `${PLANTED}-2` }, etag(path));
    expect(res.status).toBe(200);
    expect((json(path).env as Record<string, string>).MY_VAR).toBe(`${PLANTED}-2`);
    expect((await patch({ scope: "user", name: "MY_VAR", value: null }, etag(path))).status).toBe(200);
    expect((await patch({ scope: "user", name: "KEEP", value: null }, etag(path))).status).toBe(200);
    expect(json(path)).toEqual({ model: "opus" }); // an emptied env is dropped
    expect(readdirSync(join(ctx.app, "backups")).some((f) => f.includes("claude-settings-user-"))).toBe(true);
  });

  test("a missing file is created with etag none", async () => {
    expect((await patch({ scope: "user", name: "A", value: "x" }, "none")).status).toBe(200);
    expect(json(userPath())).toEqual({ env: { A: "x" } });
  });

  test("If-Match: missing is 428, stale is 412, and nothing is written", async () => {
    const path = put(userPath(), { env: {} });
    const before = readFileSync(path, "utf8");
    expect((await patch({ scope: "user", name: "A", value: "x" }, null)).status).toBe(428);
    expect((await patch({ scope: "user", name: "A", value: "x" }, "stale")).status).toBe(412);
    expect(readFileSync(path, "utf8")).toBe(before);
  });

  test("the denylist is 409 and leaves the file alone", async () => {
    const path = put(userPath(), {});
    const names = ["PATH", "HOME", "SHELL", "NODE_OPTIONS", "BASH_ENV", "ENV", "ZDOTDIR", "LD_PRELOAD", "DYLD_INSERT_LIBRARIES",
      "CLAUDE_CONFIG_DIR", "CLAUDE_CODE_PLUGIN_CACHE_DIR", "CLAUDE_MANAGER_HOME", "node_options",
      "CLAUDE_CODE_SHELL_PREFIX", "claude_env_file", "GIT_SSH_COMMAND", "GIT_CONFIG_COUNT", "GIT_CONFIG_KEY_0", "git_exec_path", "GIT_DIR", "GIT_WORK_TREE", "GIT_PAGER",
      "NODE_TLS_REJECT_UNAUTHORIZED", "BUN_OPTIONS", "PYTHONPATH", "PYTHONSTARTUP", "PERL5OPT", "PERL5LIB", "RUBYOPT", "RUBYLIB",
      "JAVA_TOOL_OPTIONS", "_JAVA_OPTIONS", "npm_config_registry", "NPM_CONFIG_PREFIX", "XDG_CONFIG_HOME", "lessopen",
      "NODE_PATH", "ssh_askpass", "SUDO_ASKPASS", "PYTHONHOME", "TMPDIR",
      "EDITOR", "visual", "GOFLAGS", "RUSTC_WRAPPER", "CARGO_BUILD_RUSTC_WRAPPER", "PROMPT_COMMAND", "SSLKEYLOGFILE"];
    for (const name of names) expect({ name, status: (await patch({ scope: "user", name, value: "x" }, etag(path))).status }).toEqual({ name, status: 409 });
    expect(json(path)).toEqual({});
  });

  test("a managed or claude-manager-owned env key is 409", async () => {
    put(managedPath(), { env: { ORG_VAR: "x" } });
    const path = put(userPath(), { env: { MINE: "a" } });
    expect((await patch({ scope: "user", name: "ORG_VAR", value: "y" }, etag(path))).status).toBe(409);
    await saveManifest({
      version: 1,
      installs: { u: { scope: "user", agentsDir: "", settingsPath: path, files: {}, settings: { keys: { "env.MINE": { written: "a" } } }, installedAt: "" } },
    });
    const res = await patch({ scope: "user", name: "MINE", value: "b" }, etag(path));
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toContain("claude-manager");
  });

  test("a secret-looking value or name at project scope is 409; the same value at local scope is fine", async () => {
    const { db, cwd } = makeProject(ctx.home);
    const shared = join(cwd, ".claude", "settings.json");
    for (const body of [{ name: "SOME_VAR", value: PLANTED_KEY }, { name: "API_TOKEN", value: PLANTED }]) {
      const res = await patch({ scope: "project", ...body }, "none", cwd, db);
      expect(res.status).toBe(409);
      expect(((await res.json()) as { error: string }).error).toBe(SHARED_SECRET_MESSAGE);
    }
    expect(existsSync(shared)).toBe(false);
    expect((await patch({ scope: "project", name: "PLAIN", value: "abc" }, "none", cwd, db)).status).toBe(200);
    expect((await patch({ scope: "local", name: "SOME_VAR", value: PLANTED_KEY }, "none", cwd, db)).status).toBe(200);
  });

  test("*_BASE_URL and *_PROXY need confirm (400 with the warning); removing one doesn't", async () => {
    const path = put(userPath(), {});
    for (const name of ["ANTHROPIC_BASE_URL", "HTTPS_PROXY", "https_proxy"]) {
      const res = await patch({ scope: "user", name, value: "http://127.0.0.1:9" }, etag(path));
      expect(res.status).toBe(400);
      expect(((await res.json()) as { error: string }).error).toContain(REDIRECT_WARNING);
    }
    expect((await patch({ scope: "user", name: "ANTHROPIC_BASE_URL", value: "http://127.0.0.1:9", confirm: true }, etag(path))).status).toBe(200);
    expect((await patch({ scope: "user", name: "ANTHROPIC_BASE_URL", value: null }, etag(path))).status).toBe(200);
  });

  test("CA, SSL, *_ENDPOINT, telemetry and package-registry names need confirm; NO_PROXY and PAGER are plain", async () => {
    const path = put(userPath(), {});
    const confirmNames = ["NODE_EXTRA_CA_CERTS", "SSL_CERT_FILE", "SSL_CERT_DIR", "OTEL_EXPORTER_OTLP_ENDPOINT", "my_endpoint", "CLAUDE_CODE_ENABLE_TELEMETRY", "otel_log_user_prompts", "ALL_PROXY",
      "PIP_INDEX_URL", "uv_index_url", "BUN_CONFIG_REGISTRY", "YARN_NPM_REGISTRY_SERVER"];
    for (const name of confirmNames) {
      const res = await patch({ scope: "user", name, value: "x" }, etag(path));
      expect({ name, status: res.status }).toEqual({ name, status: 400 });
      expect(((await res.json()) as { error: string }).error).toContain(REDIRECT_WARNING);
      expect({ name, status: (await patch({ scope: "user", name, value: "x", confirm: true }, etag(path))).status }).toEqual({ name, status: 200 });
    }
    for (const name of ["NO_PROXY", "no_proxy", "PAGER", "ENDPOINT_NAME"]) {
      expect({ name, status: (await patch({ scope: "user", name, value: "x" }, etag(path))).status }).toEqual({ name, status: 200 });
    }
  });

  test("bad names, non-string values, a value over 4 KiB or with a NUL, and a bad scope are 400", async () => {
    const tag = etag(put(userPath(), {}));
    const cases: unknown[] = [
      { scope: "user", name: "1ABC", value: "x" }, { scope: "user", name: "A-B", value: "x" }, { scope: "user", name: "A".repeat(129), value: "x" },
      { scope: "user", name: "A", value: 1 }, { scope: "user", name: "A", value: "x".repeat(MAX_ENV_VALUE_BYTES + 1) },
      { scope: "user", name: "A", value: `a\0b${PLANTED}` }, { scope: "nope", name: "A", value: "x" }, { scope: "local", name: "A", value: "x" },
    ];
    for (const body of cases) expect((await patch(body, tag)).status).toBe(400);
    expect((await patch({ scope: "managed", name: "A", value: "x" }, tag)).status).toBe(409);
  });

  test("env not an object is 409; PATCH /settings refuses env keys (they have their own route)", async () => {
    const path = put(userPath(), { env: "oops" });
    expect((await patch({ scope: "user", name: "A", value: "x" }, etag(path))).status).toBe(409);
    const res = await write(mod(), makeProject(ctx.home).db, "PATCH", "/api/claude/settings", { scope: "user", key: "env.A", value: null }, { headers: { "if-match": etag(path) } });
    expect(res.status).toBe(400);
  });

  test("env rows are editable as env; denied names are not; GET never carries the planted value", async () => {
    put(userPath(), { env: { MY_VAR: PLANTED, PATH: "/x", OTHER: PLANTED_KEY } });
    const res = await get(mod(), makeProject(ctx.home).db, "/api/claude/settings");
    const text = await res.text();
    bodies.push(text);
    const view = JSON.parse(text) as SettingsView;
    expect(view.effective.find((k) => k.key === "env.MY_VAR")!.editable).toEqual({ type: "env" });
    expect(view.effective.find((k) => k.key === "env.PATH")!.editable).toBeNull();
  });
});

// Scan after the last test so it holds whatever the order was; a per-test reset would leave the scan only one test's bodies.
afterAll(() => {
  for (const body of bodies) for (const s of [PLANTED, PLANTED_KEY]) expect({ s, found: body.includes(s) }).toEqual({ s, found: false });
  expect(bodies.length).toBeGreaterThan(20);
});
