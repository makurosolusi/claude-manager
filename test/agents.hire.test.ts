import type { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DROPPED_KEYS, hireName, mapUpstream, type previewHire, slugName } from "../src/agents/agents.hire.ts";
import { pluginAgents } from "../src/agents/agents.origin.ts";
import { hireBuild } from "../src/agents/agents.upstream.ts";
import { run } from "../src/cli.ts";
import { applyConfig } from "../src/config/config.apply.ts";
import { parseDescription } from "../src/config/config.roles.ts";
import { loadConfig, saveConfig } from "../src/config/config.store.ts";
import { addDivision } from "../src/divisions/divisions.service.ts";
import { openDb } from "../src/db/db.schema.ts";
import { loadManifest } from "../src/install/install.manifest.ts";
import { sha256 } from "../src/storage/json.file.ts";
import { handleRequest } from "../src/server/dashboard.api.ts";
import type { AgentWriteResult } from "../src/server/agents.types.ts";
import type { WriteSession } from "../src/server/write.guard.ts";
import { AUDITOR, setupPlugin } from "./hire.fixture.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
const PORT = 5757;
const BASE = `http://127.0.0.1:${PORT}`;
const TOKEN = "t".repeat(64); // test-only
const RW: WriteSession = { readOnly: false, token: TOKEN };
let db: Database;

const quiet = async (argv: string[]) => {
  const log = console.log;
  console.log = () => {};
  try {
    return await run(argv);
  } finally {
    console.log = log;
  }
};
const etag = async () => ((await (await handleRequest(new Request(`${BASE}/api/agents`), db, PORT, undefined, RW))!.json()) as { etag: string }).etag;
async function post(path: string, body: unknown, match?: string | null) {
  const headers: Record<string, string> = { origin: BASE, "x-cm-token": TOKEN, "content-type": "application/json" };
  const m = match === undefined ? await etag() : match;
  if (m !== null) headers["if-match"] = m;
  return (await handleRequest(new Request(BASE + path, { method: "POST", headers, body: JSON.stringify(body) }), db, PORT, undefined, RW))!;
}
const agentFile = (name: string) => join(ctx.claude, "agents", `${name}.md`);

beforeEach(async () => {
  db = openDb();
  await quiet(["install"]);
});
afterEach(() => db.close());

describe("mapUpstream", () => {
  test("maps tier, tools, overrides and extras; lists dropped keys and unknown tools", () => {
    const m = mapUpstream(AUDITOR);
    expect(m).toMatchObject({
      tier: "think", tools: ["Read", "Grep", "Bash"], droppedTools: ["Foo"], prompt: "You are the auditor. Look hard.",
      extra: { maxTurns: 12, skills: ["lint", "scan"] }, edits: { color: "red", effort: "high" },
    });
    expect(m.dropped).toEqual(["hooks", "mcpServers", "permissionMode", "weird (unknown)"]);
    for (const k of ["hooks", "mcpServers", "permissionMode"]) expect(DROPPED_KEYS).toContain(k);
  });
  test("tier follows the model family, default work", () => {
    const tier = (model: string) => mapUpstream(`---\ndescription: d\nmodel: ${model}\n---\nx`).tier;
    expect([tier("sonnet"), tier("haiku"), tier("opus"), tier("inherit")]).toEqual(["work", "basic", "think", "work"]);
  });
  test("refuses what would widen the agent: no known tool, YAML list, missing description", () => {
    expect(() => mapUpstream("---\ndescription: d\ntools: Foo, Bar\n---\nx")).toThrow("tools:");
    expect(() => mapUpstream("---\ndescription: d\ntools:\n  - Read\n---\nx")).toThrow("one comma-separated line");
    expect(() => mapUpstream("---\nname: x\n---\nx")).toThrow("description:");
  });
  test("an unusable value is dropped and named, never rendered", () => {
    const m = mapUpstream("---\ndescription: d\ncolor: mauve\nmaxTurns: lots\nmemory: user\n---\nx");
    expect(m.dropped).toEqual(["color (unsupported value)", "maxTurns (unsupported value)"]);
    expect(m.extra).toEqual({ memory: "user" });
  });
  test("a description over 1000 characters is shortened with an ellipsis, reported, and still valid for a role", () => {
    const m = mapUpstream(`---\ndescription: ${"word ".repeat(300)}\n---\nbody`);
    expect(m.description).toHaveLength(1000);
    expect(m.description.endsWith("…")).toBe(true);
    expect(m.dropped).toContain("description (shortened to 1000 characters)");
    expect(parseDescription(m.description)).toBe(m.description);
    expect(mapUpstream("---\ndescription: short\n---\nbody").description).toBe("short");
  });
});

describe("names", () => {
  test("plugin:agent slugs to plugin-agent; a taken name gets -2", async () => {
    expect(slugName("My_Plugin:Code Reviewer")).toBe("my-plugin-code-reviewer");
    const config = await loadConfig();
    expect(hireName(config, "p:a", "p:a")).toBe("p-a");
    expect(hireName(config, "x:coder", "coder")).toBe("coder-2");
    expect(hireName(config, "x:e", "Explore")).toBe("explore-2");
  });
  test("explicit names: invalid is a 400 naming the field, taken is a conflict", async () => {
    const config = await loadConfig();
    expect(() => hireName(config, "p:a", "p:a", "Bad Name")).toThrow(/^name: invalid role name/);
    expect(() => hireName(config, "p:a", "p:a", "coder")).toThrow("name:");
  });
});

describe("hire through the API", () => {
  test("dry run previews p:auditor as p-auditor with risk badges and dropped keys, writing nothing", async () => {
    setupPlugin(ctx.claude, "p", { "auditor.md": AUDITOR });
    const before = await etag();
    const res = await post("/api/agents/hire", { ref: "p:auditor", dryRun: true }, null);
    expect(res.status).toBe(200);
    const { preview } = (await res.json()) as { preview: ReturnType<typeof previewHire> };
    expect(preview).toMatchObject({ name: "p-auditor", tier: "think", droppedTools: ["Foo"] });
    expect(preview.tools).toEqual([{ name: "Read", risk: "normal" }, { name: "Grep", risk: "normal" }, { name: "Bash", risk: "high" }]);
    expect(preview.dropped).toContain("hooks");
    expect(await etag()).toBe(before);
    expect(existsSync(agentFile("p-auditor"))).toBe(false);
  });
  test("hire stores origin with the upstream sha, installs the file without dropped keys, and records it in the manifest", async () => {
    const paths = setupPlugin(ctx.claude, "p", { "auditor.md": AUDITOR });
    const res = await post("/api/agents/hire", { ref: "p:auditor" });
    expect(res.status).toBe(201);
    const body = (await res.json()) as AgentWriteResult & { dropped: string[] };
    expect(body.agent).toMatchObject({ name: "p-auditor", kind: "custom", hired_from: { source: "plugin", ref: "p:auditor" } });
    expect(body.dropped).toContain("permissionMode");
    const role = (await loadConfig()).customRoles["p-auditor"]!;
    expect(role.origin).toMatchObject({ source: "plugin", ref: "p:auditor", upstreamSha256: sha256(readFileSync(paths["auditor.md"]!, "utf8")) });
    const file = readFileSync(agentFile("p-auditor"), "utf8");
    expect(file).toContain("name: p-auditor");
    expect(file).toContain("tools: Read, Grep, Bash");
    expect(file).toContain("maxTurns: 12");
    expect(file).toContain("skills:\n  - lint\n  - scan");
    expect(file).toContain("color: red");
    expect(file).toContain("effort: high");
    for (const k of ["hooks", "mcpServers", "permissionMode", "weird"]) expect(file).not.toContain(`${k}:`);
    const owned = Object.values((await loadManifest()).installs).flatMap((i) => Object.keys(i.files));
    expect(owned).toContain(agentFile("p-auditor"));
    expect(readFileSync(paths["auditor.md"]!, "utf8")).toBe(AUDITOR); // the original is untouched
  });
  test("a name clash with a preset gets -2; hiring the same ref twice is a 409; a bad name is a 400", async () => {
    setupPlugin(ctx.claude, "p", { "coder.md": "---\nname: coder\ndescription: d\n---\nx" });
    expect((await post("/api/agents/hire", { ref: "p:coder", name: "Bad Name" })).status).toBe(400);
    expect(((await (await post("/api/agents/hire", { ref: "p:coder", dryRun: true }, null)).json()) as { preview: { name: string } }).preview.name).toBe("p-coder");
    expect((await post("/api/agents/hire", { ref: "p:coder", name: "coder" })).status).toBe(409);
    expect((await post("/api/agents/hire", { ref: "p:coder" })).status).toBe(201);
    expect((await post("/api/agents/hire", { ref: "p:coder" })).status).toBe(409);
  });
  test("unknown ref is 404; a path outside an agents folder is 400; read-only is 403", async () => {
    expect((await post("/api/agents/hire", { ref: "p:nope" })).status).toBe(404);
    const stray = join(ctx.home, "notes.md");
    writeFileSync(stray, "secret");
    expect((await post("/api/agents/hire", { ref: stray, dryRun: true }, null)).status).toBe(400);
    const ro = await handleRequest(new Request(`${BASE}/api/agents/hire`, { method: "POST", headers: { origin: BASE }, body: "{}" }), db, PORT, undefined, { readOnly: true, token: null });
    expect(ro!.status).toBe(403);
  });
  test("a file ref is hired from an agents folder", async () => {
    const dir = join(ctx.home, "proj", ".claude", "agents");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "scout.md"), "---\nname: scout\ndescription: Looks around\nmodel: haiku\n---\nLook.");
    const res = await post("/api/agents/hire", { ref: join(dir, "scout.md") });
    expect(res.status).toBe(201);
    expect((await loadConfig()).customRoles.scout).toMatchObject({ tier: "basic", origin: { source: "file" } });
  });
});

describe("fire through the API (DELETE)", () => {
  const del = async (name: string) =>
    (await handleRequest(new Request(`${BASE}/api/agents/${name}`, { method: "DELETE", headers: { origin: BASE, "x-cm-token": TOKEN, "if-match": await etag() } }), db, PORT, undefined, RW))!;
  test("a hired agent is removed with its file; a preset answers 409", async () => {
    setupPlugin(ctx.claude, "p", { "a.md": "---\ndescription: d\n---\nx" });
    expect((await post("/api/agents/hire", { ref: "p:a" })).status).toBe(201);
    expect(existsSync(agentFile("p-a"))).toBe(true);
    expect((await del("p-a")).status).toBe(200);
    expect(existsSync(agentFile("p-a"))).toBe(false);
    expect((await loadConfig()).customRoles["p-a"]).toBeUndefined();
    expect((await del("coder")).status).toBe(409);
  });
  test("firing removes the agent from every division roster", async () => {
    setupPlugin(ctx.claude, "p", { "a.md": "---\ndescription: d\n---\nx" });
    expect((await post("/api/agents/hire", { ref: "p:a" })).status).toBe(201);
    const created = addDivision(await loadConfig(), { id: "web", name: "Web", purpose: "Front end", roster: ["coder", "p-a"] });
    await saveConfig(created.config);
    expect((await del("p-a")).status).toBe(200);
    expect((await loadConfig()).divisions!.list[0]!.roster).toEqual(["coder"]);
  });
});

describe("hireBuild", () => {
  test("hashes the text it mapped", async () => {
    const paths = setupPlugin(ctx.claude, "p", { "a.md": "---\ndescription: d\n---\nx" });
    const { build, done } = hireBuild({ source: "plugin", ref: "p:a" }, undefined, () => pluginAgents([]));
    await applyConfig(build);
    expect(done.name).toBe("p-a");
    expect((await loadConfig()).customRoles["p-a"]!.origin!.upstreamSha256).toBe(sha256(readFileSync(paths["a.md"]!, "utf8")));
  });
});
