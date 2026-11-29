import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { openDb } from "../src/db/db.schema.ts";
import { hostStatePath } from "../src/host/host.paths.ts";
import { saveManifest } from "../src/install/install.manifest.ts";
import type { ApiModule } from "../src/server/api.routes.ts";
import { claudeExtModule, makeClaudeExtModule } from "../src/server/claude.ext.api.ts";
import type { McpServer, McpView, MdEntry } from "../src/server/claude.types.ts";
import { MAX_STATE_BYTES } from "../src/claude/mcp.read.ts";
import type { WriteSession } from "../src/server/write.guard.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
const PORT = 5759;
const BASE = `http://127.0.0.1:${PORT}`;
const TOKEN = "t".repeat(64); // test-only token
const RW: WriteSession = { readOnly: false, token: TOKEN };
const SECRET_KEY = "sk-ant-api03-TESTSECRETVALUE1234567890"; // test-only
const SECRET_ENV = "plain-env-value-that-must-not-leak"; // test-only
const ACCOUNT = "owner@example.test"; // test-only

const put = (p: string, f: (k: string) => string) => {
  const full = f(ctx.home);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, p);
};

/** A git repo `proj` with cwd `proj/sub`, registered as a manager cwd so `?project=` accepts it. */
function project() {
  const root = join(ctx.home, "proj");
  const cwd = join(root, "sub");
  mkdirSync(join(root, ".git"), { recursive: true });
  mkdirSync(cwd, { recursive: true });
  const state = hostStatePath();
  mkdirSync(dirname(state), { recursive: true });
  writeFileSync(state, JSON.stringify({ version: 1, managers: [{ id: "m1", cwd }], pins: {} }));
  return { root, cwd, q: `?project=${encodeURIComponent(cwd)}` };
}

const get = async (path: string) => (await claudeExtModule.read(openDb(), new URL(`${BASE}${path}`)))!;
function send(path: string, body: unknown, over: { etag?: string | null; token?: string; session?: WriteSession; mod?: ApiModule } = {}) {
  const headers: Record<string, string> = { origin: BASE, "x-cm-token": over.token ?? TOKEN, "content-type": "application/json" };
  if (over.etag !== null) headers["if-match"] = over.etag ?? "none";
  const req = new Request(`${BASE}${path}`, { method: "PUT", headers, body: JSON.stringify(body) });
  const [pathname] = path.split("?");
  return (over.mod ?? claudeExtModule).write(req, openDb(), pathname!, over.session ?? RW, PORT);
}
const skillsOf = async (q: string) => (await (await get(`/api/claude/skills${q}`)).json()) as MdEntry[];
const mcpOf = async (q: string) => (await (await get(`/api/claude/mcp${q}`)).json()) as { servers: McpServer[]; etag: string };

describe("skills and commands", () => {
  test("lists user, parent-project and plugin skills with caps and namespacing", async () => {
    const p = project();
    put("---\nname: mine\ndescription: user skill\ndisable-model-invocation: true\n---\nbody", (h) => join(h, ".claude/skills/mine/SKILL.md"));
    put("---\ndescription: uses key " + SECRET_KEY + "\n---\n", () => join(p.root, ".claude/skills/proj-skill/SKILL.md")); // parent of cwd
    put("x", (h) => join(h, ".claude/skills/too/deep/SKILL.md")); // depth 1 only
    put("plain description line", () => join(p.root, ".claude/commands/a/b.md"));
    put("deep", () => join(p.root, ".claude/commands/a/b/c/d/too-deep.md")); // 4 dirs: over the cap
    const plugin = join(ctx.claude, "plugins/cache/mkt/plug/1.0.0");
    put("---\ndescription: from plugin\n---\n", () => join(plugin, "skills/ps/SKILL.md"));
    put(JSON.stringify({ version: 2, plugins: { "plug@mkt": [{ scope: "user", installPath: plugin }], "off@mkt": [{ installPath: "/nope" }] } }), () => join(ctx.claude, "plugins/installed_plugins.json"));
    put(JSON.stringify({ enabledPlugins: { "plug@mkt": true, "off@mkt": false } }), () => join(ctx.claude, "settings.json"));

    const skills = await skillsOf(p.q);
    const by = Object.fromEntries(skills.map((s) => [s.name, s]));
    expect(Object.keys(by).sort()).toEqual(["mine", "plug:ps", "proj-skill"]);
    expect(by.mine!.flags).toContain("manual-only");
    expect(by.mine!.scope).toBe("user");
    expect(by["proj-skill"]!.scope).toBe("project");
    expect(by["plug:ps"]!.scope).toBe("plugin");
    expect(by["plug:ps"]!.editable).toBe(false);
    expect(JSON.stringify(skills)).not.toContain(SECRET_KEY);

    const cmds = (await (await get(`/api/claude/commands${p.q}`)).json()) as MdEntry[];
    expect(cmds.map((c) => c.name)).toEqual(["a:b"]);
    expect(cmds[0]!.description).toBe("plain description line");
  });

  test("without a project only user and user-enabled plugin entries show", async () => {
    const p = project();
    put("---\n---\n", () => join(p.root, ".claude/skills/proj-only/SKILL.md"));
    put("---\n---\n", (h) => join(h, ".claude/skills/u/SKILL.md"));
    expect((await skillsOf("")).map((s) => s.name)).toEqual(["u"]);
  });

  test("an unknown project is 404", async () => {
    project();
    expect((await get("/api/claude/skills?project=%2Fetc")).status).toBe(404);
  });

  test("the entry cap holds", async () => {
    for (let i = 0; i < 520; i++) put("x", (h) => join(h, `.claude/skills/s${String(i).padStart(3, "0")}/SKILL.md`));
    expect((await skillsOf("")).length).toBe(500);
  });
});

describe("skillOverrides write", () => {
  const setup = () => {
    const p = project();
    put("---\ndescription: d\n---\n", (h) => join(h, ".claude/skills/mine/SKILL.md"));
    put(JSON.stringify({ zeta: 1, model: "opus" }, null, 4), () => join(p.root, ".claude/settings.local.json"));
    return p;
  };

  test("writes one key to local settings, keeps the rest, then 412 on a stale etag", async () => {
    const p = setup();
    const first = await get(`/api/claude/skills${p.q}`);
    const etag = first.headers.get("etag")!;
    const res = await send(`/api/claude/skills/override${p.q}`, { scope: "local", name: "mine", value: "off" }, { etag });
    expect(res.status).toBe(200);
    const text = readFileSync(join(p.root, ".claude/settings.local.json"), "utf8");
    expect(JSON.parse(text)).toEqual({ zeta: 1, model: "opus", skillOverrides: { mine: "off" } });
    expect(Object.keys(JSON.parse(text))).toEqual(["zeta", "model", "skillOverrides"]);
    expect(text.startsWith('{\n    "zeta"')).toBe(true); // indent kept
    expect(((await res.json()) as MdEntry[]).find((s) => s.name === "mine")!.override).toBe("off");
    const stale = await send(`/api/claude/skills/override${p.q}`, { scope: "local", name: "mine", value: "on" }, { etag });
    expect(stale.status).toBe(412);
  });

  test("null removes the override and an empty object is dropped", async () => {
    const p = setup();
    let etag = (await get(`/api/claude/skills${p.q}`)).headers.get("etag")!;
    etag = (await send(`/api/claude/skills/override${p.q}`, { scope: "local", name: "mine", value: "off" }, { etag })).headers.get("etag")!;
    await send(`/api/claude/skills/override${p.q}`, { scope: "local", name: "mine", value: null }, { etag });
    expect(JSON.parse(readFileSync(join(p.root, ".claude/settings.local.json"), "utf8"))).toEqual({ zeta: 1, model: "opus" });
  });

  test("user scope without a project creates the user file", async () => {
    setup();
    const etag = (await get("/api/claude/skills")).headers.get("etag")!;
    expect(etag).toBe("none");
    expect((await send("/api/claude/skills/override", { scope: "user", name: "mine", value: "off" }, { etag })).status).toBe(200);
    expect(JSON.parse(readFileSync(join(ctx.claude, "settings.json"), "utf8"))).toEqual({ skillOverrides: { mine: "off" } });
  });

  test("rejects missing If-Match, bad input, plugin or unknown skills, a missing token and read-only mode", async () => {
    const p = setup();
    const ok = { scope: "local", name: "mine", value: "off" };
    const path = `/api/claude/skills/override${p.q}`;
    expect((await send(path, ok, { etag: null })).status).toBe(428);
    expect((await send(path, { ...ok, value: "name-only" })).status).toBe(400);
    expect((await send(path, { ...ok, scope: "managed" })).status).toBe(400);
    expect((await send("/api/claude/skills/override", { ...ok, scope: "local" })).status).toBe(400); // no project
    expect((await send(path, { ...ok, name: "ghost" })).status).toBe(404);
    expect((await send(path, ok, { token: "x".repeat(64) })).status).toBe(403);
    expect((await send(path, ok, { session: { readOnly: true, token: null } })).status).toBe(403);
  });

  test("a settings file that does not parse is a 409 and is left alone", async () => {
    const p = setup();
    const file = join(p.root, ".claude/settings.local.json");
    writeFileSync(file, "{ nope");
    const etag = (await get(`/api/claude/skills${p.q}`)).headers.get("etag")!;
    const res = await send(`/api/claude/skills/override${p.q}`, { scope: "local", name: "mine", value: "off" }, { etag });
    expect(res.status).toBe(409);
    expect(readFileSync(file, "utf8")).toBe("{ nope");
  });
});

describe("mcp", () => {
  function setup() {
    const p = project();
    put(JSON.stringify({ mcpServers: { web: { command: "node", args: ["srv.js", "--key", SECRET_KEY], env: { API_URL: SECRET_ENV, REF: "${HOME}" } }, dup: { type: "http", url: "https://a.test/mcp", headers: { Authorization: `Bearer ${SECRET_KEY}` } } } }), () => join(p.root, ".mcp.json"));
    put(JSON.stringify({
      oauthAccount: { emailAddress: ACCOUNT }, userID: "u-secret-id",
      mcpServers: { dup: { command: "user-dup" }, usr: { command: "echo" }, homey: { command: `${ctx.home}/bin/srv` } },
      projects: { [p.root]: { mcpServers: { loc: { type: "sse", url: "https://b.test/sse?token=abc123" } }, disabledMcpServers: ["usr"], history: [ACCOUNT] } },
    }), () => join(ctx.home, ".claude.json"));
    // CLAUDE_CONFIG_DIR is set by useTempHome, so the state file sits inside it.
    put(readFileSync(join(ctx.home, ".claude.json"), "utf8"), () => join(ctx.claude, ".claude.json"));
    return p;
  }

  test("reads only the allowed keys, in precedence order, masked", async () => {
    const p = setup();
    const res = await get(`/api/claude/mcp${p.q}`);
    const body = await res.text();
    for (const leak of [SECRET_KEY, SECRET_ENV, ACCOUNT, "u-secret-id", "abc123"]) expect(body).not.toContain(leak);
    const { servers } = JSON.parse(body) as { servers: McpServer[] };
    const row = (n: string, scope?: string) => servers.find((s) => s.name === n && (!scope || s.scope === scope))!;
    expect(row("loc").scope).toBe("local");
    expect(row("loc").transport).toBe("sse");
    expect(row("web").status).toBe("pending-approval");
    expect(row("web").toggle).toBe(true);
    expect(row("web").env.API_URL).toBe("[masked]");
    expect(row("web").env.REF).toBe("${HOME}");
    expect(row("web").target.startsWith("node srv.js --key")).toBe(true);
    expect(row("dup", "project").status).toBe("pending-approval");
    expect(row("dup", "user").status).toBe("shadowed");
    expect(row("usr").status).toBe("disabled");
    expect(row("usr").toggle).toBe(false);
    expect(row("homey").target).toBe("~/bin/srv"); // home shown as ~
    expect(body).not.toContain(ctx.home);
  });

  test("toggling a .mcp.json server moves it between the two lists and keeps other keys", async () => {
    const p = setup();
    const file = join(p.root, ".claude/settings.local.json");
    put(JSON.stringify({ model: "opus", enabledMcpjsonServers: ["web", "gone"] }), () => file);
    let { etag } = await mcpOf(p.q);
    let res = await send(`/api/claude/mcp/project-server${p.q}`, { name: "web", enabled: false }, { etag });
    expect(res.status).toBe(200);
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ model: "opus", enabledMcpjsonServers: ["gone"], disabledMcpjsonServers: ["web"] });
    let view = (await res.json()) as { servers: McpServer[]; etag: string };
    expect(view.servers.find((s) => s.name === "web")!.status).toBe("rejected");
    res = await send(`/api/claude/mcp/project-server${p.q}`, { name: "web", enabled: true }, { etag: view.etag });
    view = (await res.json()) as typeof view;
    expect(view.servers.find((s) => s.name === "web")!.status).toBe("configured");
    expect(JSON.parse(readFileSync(file, "utf8")).disabledMcpjsonServers).toEqual([]);
    etag = "stale";
    expect((await send(`/api/claude/mcp/project-server${p.q}`, { name: "web", enabled: false }, { etag })).status).toBe(412);
  });

  test("approval lists concatenate across scopes: a user-approved server stays approved when local has its own list", async () => {
    const p = setup();
    put(JSON.stringify({ enabledMcpjsonServers: ["web"] }), () => join(ctx.claude, "settings.json"));
    put(JSON.stringify({ enabledMcpjsonServers: [], disabledMcpjsonServers: ["dup"] }), () => join(p.root, ".claude/settings.local.json"));
    const { servers } = await mcpOf(p.q);
    expect(servers.find((s) => s.name === "web")!.status).toBe("configured");
    expect(servers.find((s) => s.name === "dup" && s.scope === "project")!.status).toBe("rejected");
  });

  test("refuses unknown servers, a missing project, bad input and a missing token", async () => {
    const p = setup();
    const path = `/api/claude/mcp/project-server${p.q}`;
    expect((await send(path, { name: "usr", enabled: false })).status).toBe(404); // user server: read-only
    expect((await send("/api/claude/mcp/project-server", { name: "web", enabled: false })).status).toBe(400);
    expect((await send(path, { name: "web", enabled: "no" })).status).toBe(400);
    expect((await send(path, { name: "web", enabled: false }, { etag: null })).status).toBe(428);
    expect((await send(path, { name: "web", enabled: false }, { token: "x".repeat(64) })).status).toBe(403);
  });
});

describe("locks on the skillOverrides and .mcp.json writes (PLAN/17 section 6 step 3)", () => {
  const managedPath = () => join(ctx.home, "managed", "managed-settings.json");
  const mod = () => makeClaudeExtModule({ managed: () => [managedPath()] });
  const errorOf = async (res: Response) => ((await res.json()) as { error: string }).error;

  function setup(managed: object) {
    const p = project();
    put("---\ndescription: d\n---\n", (h) => join(h, ".claude/skills/mine/SKILL.md"));
    put(JSON.stringify({ mcpServers: { web: { command: "node" } } }), () => join(p.root, ".mcp.json"));
    put(JSON.stringify(managed), managedPath);
    return { ...p, local: join(p.root, ".claude/settings.local.json") };
  }

  test("a skill override that managed settings set is 409 and the file is not written", async () => {
    const p = setup({ skillOverrides: { mine: "on" } });
    const res = await send(`/api/claude/skills/override${p.q}`, { scope: "local", name: "mine", value: "off" }, { mod: mod() });
    expect(res.status).toBe(409);
    expect(await errorOf(res)).toContain("managed");
    expect(existsSync(p.local)).toBe(false);
    // another skill's override is not locked by that key
    expect((await send(`/api/claude/skills/override${p.q}`, { scope: "local", name: "ghost", value: "off" }, { mod: mod() })).status).toBe(404);
  });

  test("a managed enabledMcpjsonServers list locks the .mcp.json toggle", async () => {
    const p = setup({ enabledMcpjsonServers: ["web"] });
    const res = await send(`/api/claude/mcp/project-server${p.q}`, { name: "web", enabled: false }, { mod: mod() });
    expect(res.status).toBe(409);
    expect(existsSync(p.local)).toBe(false);
    const other = setup({ disabledMcpjsonServers: ["web"] });
    expect((await send(`/api/claude/mcp/project-server${other.q}`, { name: "web", enabled: true }, { mod: mod() })).status).toBe(409);
  });

  test("without a managed lock the same writes pass", async () => {
    const p = setup({ model: "org-model" });
    expect((await send(`/api/claude/mcp/project-server${p.q}`, { name: "web", enabled: false }, { mod: mod() })).status).toBe(200);
    const etag = (await get(`/api/claude/skills${p.q}`)).headers.get("etag")!;
    expect((await send(`/api/claude/skills/override${p.q}`, { scope: "local", name: "mine", value: "off" }, { mod: mod(), etag })).status).toBe(200);
  });

  test("a key claude-manager owns in that file is 409 with the Roles/Policy hint", async () => {
    const p = setup({});
    put(JSON.stringify({ skillOverrides: { mine: "on" }, enabledMcpjsonServers: [] }), () => p.local);
    await saveManifest({
      version: 1,
      installs: { u: { scope: "project", agentsDir: "", settingsPath: p.local, files: {}, settings: { keys: { skillOverrides: { written: "x" }, enabledMcpjsonServers: { written: "x" } } }, installedAt: "" } },
    });
    const etag = (await get(`/api/claude/skills${p.q}`)).headers.get("etag")!;
    const over = await send(`/api/claude/skills/override${p.q}`, { scope: "local", name: "mine", value: "off" }, { mod: mod(), etag });
    expect(over.status).toBe(409);
    expect(await errorOf(over)).toContain("claude-manager policy disable");
    expect((await send(`/api/claude/mcp/project-server${p.q}`, { name: "web", enabled: false }, { mod: mod(), etag })).status).toBe(409);
  });
});

describe("mcp warnings", () => {
  const stateFile = () => join(ctx.claude, ".claude.json");

  test("a ~/.claude.json over the cap is a warning, not a silent empty list", async () => {
    const p = project();
    put(JSON.stringify({ mcpServers: { usr: { command: "echo" } }, pad: "x".repeat(MAX_STATE_BYTES) }), stateFile);
    const { servers, warnings } = JSON.parse(await (await get(`/api/claude/mcp${p.q}`)).text()) as McpView;
    expect(servers.find((s) => s.name === "usr")).toBeUndefined();
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("~/.claude.json");
    expect(warnings[0]).toContain("over the 32 MiB limit");
  });

  test("a broken .mcp.json is a warning and the other servers still list", async () => {
    const p = project();
    put('{ "mcpServers": { "web": ', () => join(p.root, ".mcp.json"));
    put(JSON.stringify({ mcpServers: { usr: { command: "echo" } } }), stateFile);
    const { servers, warnings } = JSON.parse(await (await get(`/api/claude/mcp${p.q}`)).text()) as McpView;
    expect(servers.map((s) => s.name)).toEqual(["usr"]);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain(".mcp.json");
  });

  test("readable files give no warnings, and a missing one is not a warning", async () => {
    const p = project();
    put(JSON.stringify({ mcpServers: { usr: { command: "echo" } } }), stateFile);
    expect(((await (await get(`/api/claude/mcp${p.q}`)).json()) as McpView).warnings).toEqual([]);
  });
});
