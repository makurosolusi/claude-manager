import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { claudeStateFile } from "../src/app.paths.ts";
import { makePluginService } from "../src/claude/plugins.cli.ts";
import type { ApiModule } from "../src/server/api.routes.ts";
import { claudeExtModule } from "../src/server/claude.ext.api.ts";
import { claudeMemoryModule } from "../src/server/claude.memory.api.ts";
import { makeClaudePluginsModule } from "../src/server/claude.plugins.api.ts";
import { makeClaudeSettingsModule } from "../src/server/claude.settings.api.ts";
import type { MdEntry } from "../src/server/claude.types.ts";
import { get, makeProject, projectQuery, put, RO, RW, write } from "./claude.fixture.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();

// Planted secrets, test-only. Every response is checked for each of them.
const SK = "sk-ant-api03-PLANTEDsecret0001";
const GH = "ghp_PLANTEDsecret00000000000002";
const BEARER_VALUE = "PLANTEDbearer0003";
const FOO = "PLANTEDfooTokenValue4";
const EMAIL = "planted-owner@example.test";
const ENV_VALUE = "PLANTEDenvWriteOnly0006";
const SECRETS = [SK, GH, BEARER_VALUE, FOO, EMAIL, ENV_VALUE];

const calls: string[][] = [];
const plugins = makeClaudePluginsModule(makePluginService({
  runner: async (argv) => {
    calls.push(argv);
    const installed = [{ id: "p@m", version: "1", scope: "user", enabled: true, installPath: "/x", mcpServers: { s: { command: "x", env: { FOO_TOKEN: FOO } } }, errors: [`bad key ${SK}`] }];
    return { code: 0, timedOut: false, stdout: JSON.stringify({ installed, available: [] }) };
  },
  which: () => "/usr/local/bin/claude",
  now: () => Date.now(),
  pluginsDir: () => join(ctx.claude, "plugins"),
  home: () => ctx.home,
}));
const settings = makeClaudeSettingsModule({ managed: () => [] });
const MODULES: Record<string, ApiModule> = { settings, ext: claudeExtModule, plugins, memory: claudeMemoryModule };

/** Every write route of the four /api/claude modules, with a body that would pass validation. */
const WRITES: { mod: string; method: string; path: string; body: unknown }[] = [
  { mod: "settings", method: "PATCH", path: "/api/claude/settings", body: { scope: "user", key: "spinnerTipsEnabled", value: false } },
  { mod: "settings", method: "DELETE", path: "/api/claude/hooks", body: { scope: "user", event: "Stop", group: 0, index: 0, confirm: true } },
  { mod: "ext", method: "PUT", path: "/api/claude/skills/override", body: { scope: "user", name: "planted", value: "off" } },
  { mod: "ext", method: "PUT", path: "/api/claude/mcp/project-server", body: { name: "srv", enabled: false } },
  { mod: "plugins", method: "POST", path: "/api/claude/plugins/action", body: { action: "enable", id: "p@m", scope: "user" } },
  { mod: "memory", method: "PUT", path: "/api/claude/memory", body: { id: "0123456789abcdef", text: "x" } },
  // v0.9.0 (PLAN/18 §9)
  { mod: "settings", method: "PATCH", path: "/api/claude/settings/env", body: { scope: "user", name: "PLANTED_VAR", value: "x" } },
  { mod: "plugins", method: "POST", path: "/api/claude/plugins/action", body: { action: "update", id: "p@m", scope: "user" } },
  { mod: "plugins", method: "POST", path: "/api/claude/plugins/marketplace", body: { name: "m", action: "update" } },
  { mod: "memory", method: "PUT", path: "/api/claude/file", body: { id: "0123456789abcdef", text: "x" } },
  { mod: "ext", method: "POST", path: "/api/claude/skills/new", body: { kind: "skill", scope: "user", name: "planted-new" } },
];

function plant(home: string) {
  const { db, cwd } = makeProject(home);
  const user = put(join(ctx.claude, "settings.json"), {
    env: { FOO_TOKEN: FOO, PLAIN: FOO },
    apiKeyHelper: `/bin/echo ${SK}`,
    hooks: { Stop: [{ hooks: [{ type: "command", command: `curl -H "Authorization: Bearer ${BEARER_VALUE}" https://x.test` }] }] },
  });
  put(join(cwd, ".claude", "settings.local.json"), { env: { FOO_TOKEN: FOO }, model: "opus" });
  put(join(cwd, ".mcp.json"), {
    mcpServers: {
      srv: { command: "npx", args: ["server", "--token", GH], env: { FOO_TOKEN: FOO } },
      web: { type: "http", url: "https://mcp.example.test/x", headers: { Authorization: `Bearer ${BEARER_VALUE}` } },
    },
  });
  put(claudeStateFile(), {
    oauthAccount: { emailAddress: EMAIL, accountUuid: FOO },
    mcpServers: { u: { command: "x", env: { FOO_TOKEN: FOO } } },
    projects: { [cwd]: { mcpServers: { l: { type: "sse", url: `https://u:${BEARER_VALUE}@x.test` } }, history: [EMAIL] } },
  });
  put(join(ctx.claude, "CLAUDE.md"), `# Me\nkey ${SK}\n`);
  put(join(cwd, "CLAUDE.md"), `# Project\nuse ${GH}\n`);
  put(join(ctx.claude, "skills", "planted", "SKILL.md"), `---\nname: planted\ndescription: uses ${GH}\n---\nAuthorization: Bearer ${BEARER_VALUE}\n`);
  put(join(ctx.claude, "commands", "deploy-x.md"), `run with ${SK}\n`);
  return { db, cwd, user };
}

describe("write guard on every /api/claude write route", () => {
  test("each route is a write route of its module", () => {
    for (const w of WRITES) expect({ ...w, isWrite: MODULES[w.mod]!.isWrite(w.method, w.path) }).toMatchObject({ isWrite: true });
  });

  for (const w of WRITES) {
    test(`${w.method} ${w.path}: 403 without the token, with a foreign Origin and in read-only mode; nothing changes`, async () => {
      calls.length = 0; // later tests in this file run the CLI for real; only this test's calls count
      const { db, cwd, user } = plant(ctx.home);
      const before = readFileSync(user, "utf8");
      const path = `${w.path}${projectQuery(cwd)}`;
      const headers = { "if-match": "none" };
      const mod = MODULES[w.mod]!;
      const noToken = await write(mod, db, w.method, path, w.body, { headers: { ...headers, "x-cm-token": "" } });
      const foreign = await write(mod, db, w.method, path, w.body, { headers: { ...headers, origin: "http://evil.test" } });
      const readOnly = await write(mod, db, w.method, path, w.body, { headers, session: RO });
      expect([noToken.status, foreign.status, readOnly.status]).toEqual([403, 403, 403]);
      expect(readFileSync(user, "utf8")).toBe(before);
      expect(calls.filter((a) => a[2] !== "list")).toEqual([]);
    });
  }
});

describe("no response carries a planted secret", () => {
  test("every read route, every file view, and the write answers", async () => {
    const { db, cwd } = plant(ctx.home);
    const q = projectQuery(cwd);
    const bodies: string[] = [];
    const read = async (mod: ApiModule, path: string) => {
      const res = await get(mod, db, path);
      const text = await res.text();
      bodies.push(`${path} ${res.status} ${text}`);
      return { status: res.status, text };
    };
    const reads: [ApiModule, string][] = [
      [settings, "/api/claude/projects"], [settings, "/api/claude/settings"], [settings, `/api/claude/settings${q}`], [settings, `/api/claude/hooks${q}`],
      [claudeExtModule, `/api/claude/skills${q}`], [claudeExtModule, `/api/claude/commands${q}`], [claudeExtModule, `/api/claude/mcp${q}`],
      [plugins, "/api/claude/plugins?refresh=1"], [claudeMemoryModule, `/api/claude/memory${q}`],
    ];
    for (const [mod, path] of reads) expect({ path, status: (await read(mod, path)).status }).toEqual({ path, status: 200 });
    const ids = new Set<string>();
    for (const list of ["memory", "skills", "commands"]) {
      const mod = list === "memory" ? claudeMemoryModule : claudeExtModule;
      for (const e of JSON.parse((await read(mod, `/api/claude/${list}${q}`)).text) as MdEntry[]) ids.add(e.id);
    }
    let viewed = 0;
    for (const id of ids) {
      const { status, text } = await read(claudeMemoryModule, `/api/claude/file${q}&id=${id}`);
      expect(status).toBe(200);
      const view = JSON.parse(text) as { etag: string };
      // Every planted file holds a secret; "none" is a canonical CLAUDE.md that doesn't exist yet (listed so it can be created).
      if (view.etag === "none") continue;
      expect(view).toMatchObject({ masked: true, editable: false });
      viewed++;
    }
    expect(viewed).toBe(4); // user and project CLAUDE.md, the skill, the command
    const patched = await write(settings, db, "PATCH", `/api/claude/settings${q}`, { scope: "local", key: "model", value: "sonnet" }, {
      headers: { "if-match": new Bun.CryptoHasher("sha256").update(readFileSync(join(cwd, ".claude", "settings.local.json"), "utf8")).digest("hex") },
    });
    expect(patched.status).toBe(200);
    bodies.push(await patched.text());
    const acted = await write(plugins, db, "POST", "/api/claude/plugins/action", { action: "enable", id: "p@m", scope: "user" });
    bodies.push(await acted.text());
    // A write-only env value: neither its answer nor the settings view afterwards carries it.
    const env = await write(settings, db, "PATCH", `/api/claude/settings/env${q}`, { scope: "local", name: "NEW_VAR", value: ENV_VALUE }, {
      headers: { "if-match": new Bun.CryptoHasher("sha256").update(readFileSync(join(cwd, ".claude", "settings.local.json"), "utf8")).digest("hex") },
    });
    expect(env.status).toBe(200);
    bodies.push(await env.text(), (await read(settings, `/api/claude/settings${q}`)).text);
    expect(readFileSync(join(cwd, ".claude", "settings.local.json"), "utf8")).toContain(ENV_VALUE);
    for (const body of bodies) for (const s of SECRETS) expect({ leaked: s, where: body.slice(0, 80), found: body.includes(s) }).toMatchObject({ found: false });
  });

  test("the write routes answer the same way through the guard (sanity: the test token works)", async () => {
    const { db } = plant(ctx.home);
    const res = await write(settings, db, "PATCH", "/api/claude/settings", { scope: "user", key: "spinnerTipsEnabled", value: false }, { headers: { "if-match": "stale" }, session: RW });
    expect(res.status).toBe(412); // past the guard: the 403s above are the guard's, not a broken fixture
  });
});
