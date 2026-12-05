import type { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { buildAgents } from "../src/agents/agents.catalog.ts";
import { parseRef } from "../src/agents/agents.upstream.ts";
import { run } from "../src/cli.ts";
import { loadConfig } from "../src/config/config.store.ts";
import { openDb } from "../src/db/db.schema.ts";
import { sha256 } from "../src/storage/json.file.ts";
import { handleRequest } from "../src/server/dashboard.api.ts";
import type { WriteSession } from "../src/server/write.guard.ts";
import { setupPlugin } from "./hire.fixture.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
const PORT = 5757;
const BASE = `http://127.0.0.1:${PORT}`;
const TOKEN = "t".repeat(64); // test-only
const RW: WriteSession = { readOnly: false, token: TOKEN };
const V1 = "---\nname: a\ndescription: First\ntools: Read\n---\nPrompt one";
const V2 = "---\nname: a\ndescription: Second\ntools: Read, Bash\n---\nPrompt two";
let db: Database;
let upstream: string;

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
async function post(path: string, body: unknown) {
  const headers = { origin: BASE, "x-cm-token": TOKEN, "content-type": "application/json", "if-match": await etag() };
  return (await handleRequest(new Request(BASE + path, { method: "POST", headers, body: JSON.stringify(body) }), db, PORT, undefined, RW))!;
}
const row = async () => (await buildAgents(await loadConfig(), [], { cwd: ctx.home })).items.find((r) => r.name === "p-a")!;

beforeEach(async () => {
  db = openDb();
  await quiet(["install"]);
  upstream = setupPlugin(ctx.claude, "p", { "a.md": V1 })["a.md"]!;
  expect((await post("/api/agents/hire", { ref: "p:a" })).status).toBe(201);
});
afterEach(() => db.close());

describe("upstream tracking", () => {
  test("unchanged upstream sets no flag", async () => {
    expect(await row()).toMatchObject({ hired_from: { ref: "p:a" } });
    expect(await row()).not.toHaveProperty("upstream_changed");
  });
  test("an edited upstream is upstream_changed; keep mine clears it and leaves the copy alone", async () => {
    writeFileSync(upstream, V2);
    expect(await row()).toMatchObject({ upstream_changed: true });
    expect((await post("/api/agents/p-a/upstream", { action: "keep" })).status).toBe(200);
    const after = await row();
    expect(after).not.toHaveProperty("upstream_changed");
    expect(after.description).toBe("First");
    expect((await loadConfig()).customRoles["p-a"]!.origin!.upstreamSha256).toBe(sha256(V2));
  });
  test("take upstream replaces description, prompt and tools, re-renders the file and clears the flag", async () => {
    writeFileSync(upstream, V2);
    const dry = (await (await post("/api/agents/p-a/upstream", { action: "take", dryRun: true })).json()) as { preview: { tools_added: string[] } };
    expect(dry.preview.tools_added).toEqual(["Bash"]);
    expect((await loadConfig()).customRoles["p-a"]!.prompt).toBe("Prompt one"); // dry run wrote nothing
    expect((await post("/api/agents/p-a/upstream", { action: "take" })).status).toBe(200);
    const role = (await loadConfig()).customRoles["p-a"]!;
    expect(role).toMatchObject({ description: "Second", prompt: "Prompt two", tools: ["Read", "Bash"], origin: { upstreamSha256: sha256(V2) } });
    expect(readFileSync(join(ctx.claude, "agents", "p-a.md"), "utf8")).toContain("Prompt two");
    expect(await row()).not.toHaveProperty("upstream_changed");
  });
  test("a removed upstream is upstream_gone, the copy keeps working, and settling it is a 409", async () => {
    rmSync(upstream);
    expect(await row()).toMatchObject({ upstream_gone: true });
    expect((await post("/api/agents/p-a/upstream", { action: "keep" })).status).toBe(409);
    expect(readFileSync(join(ctx.claude, "agents", "p-a.md"), "utf8")).toContain("Prompt one");
  });
  test("bad action is 400; an agent that was not hired is 404", async () => {
    expect((await post("/api/agents/p-a/upstream", { action: "merge" })).status).toBe(400);
    expect((await post("/api/agents/coder/upstream", { action: "keep" })).status).toBe(404);
  });
});

describe("parseRef", () => {
  test("plugin:agent and paths; anything else is refused", () => {
    expect(parseRef("p:a")).toEqual({ source: "plugin", ref: "p:a" });
    expect(parseRef("/x/agents/a.md")).toEqual({ source: "file", ref: resolve("/x/agents/a.md") }); // Windows: on the current drive
    expect(() => parseRef("agents/a.md")).toThrow("neither plugin:agent nor a path");
    expect(() => parseRef("nonsense")).toThrow("plugin:agent");
    expect(() => parseRef(undefined)).toThrow("ref:");
  });
});
