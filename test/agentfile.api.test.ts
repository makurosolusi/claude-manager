import type { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { run } from "../src/cli.ts";
import { loadConfig } from "../src/config/config.store.ts";
import { openDb } from "../src/db/db.schema.ts";
import { markActor } from "../src/server/access.guard.ts";
import { makeAgentFileModule, NOTE_HEADER } from "../src/server/agentfile.api.ts";
import { skillsModule } from "../src/server/agents.skills.api.ts";
import { handleRequest } from "../src/server/dashboard.api.ts";
import type { WriteSession } from "../src/server/write.guard.ts";
import { agentFileText, T2, toText, agentFileObj } from "./agentfile.fixture.ts";
import { AGENT, SCRIPT, SKILL_MD } from "./market.bundle.fixture.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
// A label for the Origin check only: the handlers are called directly, nothing listens on it.
const PORT = 5899;
const BASE = `http://127.0.0.1:${PORT}`;
const TOKEN = "t".repeat(64); // test-only
const RW: WriteSession = { readOnly: false, token: TOKEN };
const mod = makeAgentFileModule();
const INSTALL = "/api/agent-file/install";
let db: Database;

const etag = async () => ((await (await handleRequest(new Request(`${BASE}/api/agents`), db, PORT, undefined, RW))!.json()) as { etag: string }).etag;
async function post(body: unknown, o: { match?: string | null; agent?: boolean; raw?: string } = {}) {
  const headers: Record<string, string> = { origin: BASE, "x-cm-token": TOKEN, "content-type": "application/json" };
  const m = o.match === undefined ? await etag() : o.match;
  if (m !== null) headers["if-match"] = m;
  const req = new Request(BASE + INSTALL, { method: "POST", headers, body: o.raw ?? JSON.stringify(body) });
  if (o.agent) markActor(req, "manager:s-1");
  return mod.write(req, db, INSTALL, RW, PORT);
}
const get = (path: string, o: { token?: boolean; agent?: boolean } = {}) => {
  const req = new Request(BASE + path, { headers: { ...(o.token === false ? {} : { "x-cm-token": TOKEN }) } });
  if (o.agent) markActor(req, "manager:s-1");
  return handleRequest(req, db, PORT, undefined, RW)!;
};
const role = async (name = "shot") => (await loadConfig()).customRoles[name];
const text = () => agentFileText();

beforeEach(async () => {
  db = openDb();
  const log = console.log;
  console.log = () => {};
  try { await run(["install"]); } finally { console.log = log; }
});
afterEach(() => db.close());

describe("POST /api/agent-file/install", () => {
  test("dryRun answers the preview without raw bytes or config changes, and needs no If-Match", async () => {
    const res = await post({ text: text(), dryRun: true }, { match: null });
    expect(res.status).toBe(200);
    const raw = await res.text();
    const { plan } = JSON.parse(raw) as { plan: Record<string, unknown> };
    expect(plan).toMatchObject({ kind: "file-hire", name: "shot", signed: null });
    expect(Object.keys(plan).sort()).toEqual(["kind", "name", "preview", "signed"]);
    expect((plan.preview as { code: { files: unknown[] } }).code.files).toHaveLength(2);
    // The skill's script and the agent text stay on the server.
    expect(raw).not.toContain(SCRIPT(1).trim());
    expect(raw).not.toContain("You take screenshots.");
    expect(await role()).toBeUndefined();
  });

  test("a real install needs If-Match (428), refuses a stale one (412) and takes the current one (201)", async () => {
    const body = { text: text(), acceptCode: true };
    expect((await post(body, { match: null })).status).toBe(428);
    expect((await post(body, { match: "stale" })).status).toBe(412);
    expect(await role()).toBeUndefined();
    const ok = await post(body);
    expect(ok.status).toBe(201);
    expect(await ok.json()).toMatchObject({ name: "shot", kind: "file-hire", backed_up: false });
    expect((await role())!.origin).toMatchObject({ source: "file", ref: "agent-file:shot" });
    expect(existsSync(join(ctx.claude, "skills", "shot", "scripts", "shot.mjs"))).toBe(true);
  });

  test("code without acceptCode is refused (409) and installs nothing", async () => {
    const res = await post({ text: text() });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toContain("not reviewed by any market");
    expect(await role()).toBeUndefined();
  });

  test("an agent caller can never accept code, even with acceptCode", async () => {
    const res = await post({ text: text(), acceptCode: true }, { agent: true });
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(((await res.json()) as { error: string }).error).toMatch(/Only the owner/);
    expect(await role()).toBeUndefined();
  });

  test("an agent caller can never re-consent to changed code on an update", async () => {
    expect((await post({ text: text(), acceptCode: true })).status).toBe(201);
    const changed = agentFileText({ exportedAt: T2, files: { "SKILL.md": SKILL_MD(), "scripts/shot.mjs": SCRIPT(2) } });
    const res = await post({ text: changed, acceptCode: true, acceptCodeChange: true }, { agent: true });
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(((await res.json()) as { error: string }).error).toMatch(/Only the owner/);
    expect((await post({ text: changed, acceptCodeChange: true })).status).toBe(201);
  });

  test("an agent without code installs, and the same content again is refused as already installed", async () => {
    const plain = toText(agentFileObj({ files: {}, agent: AGENT().replace("skills: shot\n", "") }));
    expect((await post({ text: plain }, { agent: true })).status).toBe(201);
    const again = await post({ text: plain });
    expect(again.status).toBe(409);
    expect(((await again.json()) as { error: string }).error).toContain("same content");
  });

  test("a body over 2 x 4 MiB + 64 KiB is refused with 413 before it is parsed", async () => {
    const res = await post({ text: '"'.repeat(5 * 1024 * 1024) }); // each quote is escaped twice on the wire
    expect(res.status).toBe(413);
  });

  test("a 4 MiB file whose escapes double the body still reaches the parser", async () => {
    const res = await post({ text: '"'.repeat(4 * 1024 * 1024), dryRun: true }, { match: null });
    expect(res.status).toBe(400);
    expect(await res.json()).not.toMatchObject({ code: "too-big" });
  });

  test("a file over 4 MiB inside the body cap is refused with the parser's reason code", async () => {
    const res = await post({ text: "x".repeat(4 * 1024 * 1024 + 10), dryRun: true }, { match: null });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: "too-big", error: expect.stringContaining("at most 4 MiB") });
  });

  test("not our format and a wrong field type are 400", async () => {
    expect((await post({ text: "{}", dryRun: true }, { match: null })).status).toBe(400);
    expect((await post({ text: text(), dryRun: "yes" }, { match: null })).status).toBe(400);
    expect((await post({ dryRun: true }, { match: null })).status).toBe(400);
    expect((await post({ text: text(), action: "burn", acceptCode: true })).status).toBe(400);
  });

  test("an older file needs allowDowngrade; same version, other content is a conflict", async () => {
    await post({ text: agentFileText({ exportedAt: T2 }), acceptCode: true });
    const older = agentFileText({ exportedAt: "2026-12-01T00:00:00.000Z", agent: AGENT("effort: high\n") });
    const dry = (await (await post({ text: older, dryRun: true }, { match: null })).json()) as { plan: { kind: string; message: string } };
    expect(dry.plan).toMatchObject({ kind: "downgrade", message: expect.stringContaining("older than your copy") });
    expect((await post({ text: older, acceptCode: true, acceptCodeChange: true })).status).toBe(409);
    expect((await post({ text: older, acceptCode: true, acceptCodeChange: true, allowDowngrade: true })).status).toBe(201);
    const claim = await post({ text: agentFileText({ exportedAt: "2026-12-01T00:00:00.000Z", agent: AGENT("effort: low\n") }), dryRun: true }, { match: null });
    expect(((await claim.json()) as { plan: { kind: string } }).plan.kind).toBe("conflict");
  });

  test("a read-only dashboard and a foreign origin are refused", async () => {
    const req = new Request(BASE + INSTALL, { method: "POST", headers: { origin: "http://evil.example", "x-cm-token": TOKEN, "content-type": "application/json" }, body: "{}" });
    expect((await mod.write(req, db, INSTALL, RW, PORT)).status).toBe(403);
    const ro = new Request(BASE + INSTALL, { method: "POST", headers: { origin: BASE, "content-type": "application/json" }, body: "{}" });
    expect((await mod.write(ro, db, INSTALL, { readOnly: true, token: null }, PORT)).status).toBe(403);
  });

  test("the route is reachable through the dashboard handler", async () => {
    const req = new Request(BASE + INSTALL, { method: "POST", headers: { origin: BASE, "x-cm-token": TOKEN, "content-type": "application/json" }, body: JSON.stringify({ text: text(), dryRun: true }) });
    expect((await handleRequest(req, db, PORT, undefined, RW))!.status).toBe(200);
  });
});

describe("GET /api/agents/:name/export", () => {
  async function own() {
    const create = await handleRequest(new Request(`${BASE}/api/agents`, {
      method: "POST", headers: { origin: BASE, "x-cm-token": TOKEN, "content-type": "application/json", "if-match": await etag() },
      body: JSON.stringify({ name: "mine", description: "My agent", model: { tier: "work" }, tools: ["Read"], prompt: "Be brief." }),
    }), db, PORT, undefined, RW);
    expect(create!.status).toBe(201);
  }

  test("downloads the agent as an octet-stream attachment named <name>.agent, nosniff", async () => {
    await own();
    const res = await get("/api/agents/mine/export");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/octet-stream");
    expect(res.headers.get("content-disposition")).toBe('attachment; filename="mine.agent"');
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get(NOTE_HEADER)).toBeNull();
    const file = JSON.parse(await res.text()) as { format: string; name: string; agent: { content: string } };
    expect(file).toMatchObject({ format: "claude-manager/agent", name: "mine" });
    expect(file.agent.content).toContain("Be brief.");
  });

  test("needs the page token, refuses agents, and a missing or built-in agent is a clear 404/400", async () => {
    await own();
    expect((await get("/api/agents/mine/export", { token: false })).status).toBe(403);
    expect((await get("/api/agents/mine/export", { agent: true })).status).toBe(403);
    expect((await get("/api/agents/nope/export")).status).toBe(404);
    expect((await get("/api/agents/%E0%A4%A/export")).status).toBe(400);
  });

  test("a read-only dashboard has no token and refuses", async () => {
    await own();
    const res = await handleRequest(new Request(`${BASE}/api/agents/mine/export`), db, PORT, undefined, { readOnly: true, token: null });
    expect(res!.status).toBe(403);
  });

  test("the exported file installs back through the install route (dry run)", async () => {
    await own();
    const exported = await (await get("/api/agents/mine/export")).text();
    const dry = (await (await post({ text: exported, dryRun: true }, { match: null })).json()) as { plan: { kind: string; name: string } };
    expect(dry.plan).toMatchObject({ kind: "file-hire", name: "mine-2" });
  });
});

describe("skills on the agent", () => {
  test("a custom agent created with skills lists them in its detail, and clearing them drops the field", async () => {
    const hdr = async () => ({ origin: BASE, "x-cm-token": TOKEN, "content-type": "application/json", "if-match": await etag() });
    const send = async (method: string, path: string, body: unknown) => (await handleRequest(new Request(BASE + path, { method, headers: await hdr(), body: JSON.stringify(body) }), db, PORT, undefined, RW))!;
    expect((await send("POST", "/api/agents", { name: "sk", description: "d", model: { tier: "work" }, tools: null, skills: ["lint", "scan"] })).status).toBe(201);
    const detail = async () => (await (await get("/api/agents/sk")).json()) as { skills?: string[] };
    expect((await detail()).skills).toEqual(["lint", "scan"]);
    expect((await send("PATCH", "/api/agents/sk", { skills: null })).status).toBe(200);
    expect((await detail()).skills).toBeUndefined();
  });
});

describe("GET /api/agent-skills", () => {
  const skill = (name: string, withFile = true) => {
    const dir = join(ctx.claude, "skills", name);
    mkdirSync(dir, { recursive: true });
    if (withFile) writeFileSync(join(dir, "SKILL.md"), "---\nname: x\ndescription: d\n---\n");
  };

  test("lists the names of the skill folders that hold a SKILL.md, sorted, and nothing else", async () => {
    expect(await (await get("/api/agent-skills")).json()).toEqual({ items: ["claude-manager"] }); // the one `install` writes
    skill("zeta");
    skill("alpha");
    skill("empty", false);
    skill("Bad Name");
    expect(await (await get("/api/agent-skills")).json()).toEqual({ items: ["alpha", "claude-manager", "zeta"] });
  });

  test("owner only: needs the token and refuses an agent caller", async () => {
    skill("alpha");
    expect((await get("/api/agent-skills", { token: false })).status).toBe(403);
    expect((await get("/api/agent-skills", { agent: true })).status).toBe(403);
    expect(skillsModule.isWrite("POST", "/api/agent-skills")).toBe(false);
  });
});
