import type { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { publishVerbs } from "../src/commands/market.publish.command.ts";
import { runConfig } from "../src/commands/config.command.ts";
import { loadConfig, saveConfig } from "../src/config/config.store.ts";
import { SETTINGS } from "../src/control/config.settings.ts";
import { openDb } from "../src/db/db.schema.ts";
import { addMarketEntry } from "../src/market/market.config.ts";
import { removeMarketToken, saveMarketToken } from "../src/market/market.credentials.ts";
import { policyAuditFilePath } from "../src/policy/policy.paths.ts";
import { markActor } from "../src/server/access.guard.ts";
import { makeMarketPublishModule } from "../src/server/market.publish.api.ts";
import { ENTRIES, searchSettings } from "../src/web/lib/settings.registry.ts";
import { fakeMarket, MARKET_URL, pinned, type FakeMarket } from "./market.fixture.ts";
import { authorMarket, HANDLE, TOKEN } from "./market.publish.fixture.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const AGENT_ENV = { CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: "sess-1" };
const OWNER_ENV = {};
const SESSION = "s".repeat(64); // test-only dashboard token
const PORT = 5758;
const HINT = "Turn on 'Let the manager publish' in Settings › Market, or run: claude-manager config set marketAgentPublish true";
let db: Database;
let fake: FakeMarket;

const withEnv = async <T>(env: Record<string, string>, fn: () => Promise<T>): Promise<T> => {
  const keys = ["CLAUDECODE", "CLAUDE_CODE_SESSION_ID", "CLAUDE_MANAGER_HOST_SESSION"];
  const saved = keys.map((k) => process.env[k]);
  keys.forEach((k) => delete process.env[k]);
  Object.assign(process.env, env);
  try {
    return await fn();
  } finally {
    keys.forEach((k, i) => (saved[i] === undefined ? delete process.env[k] : (process.env[k] = saved[i])));
  }
};
const verbs = () => {
  const lines: string[] = [];
  return { v: publishVerbs({ market: { fetchFn: fake.fetchFn }, ask: null }), out: (l: string) => void lines.push(l) };
};
const agentVerbs = <T>(fn: (v: ReturnType<typeof verbs>) => Promise<T>) => withEnv(AGENT_ENV, () => fn(verbs()));
const audit = () => (existsSync(policyAuditFilePath()) ? readFileSync(policyAuditFilePath(), "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l).rule as string) : []);
const setFlag = async (on: boolean | undefined) => saveConfig({ ...(await loadConfig()), marketAgentPublish: on });
const cfg = async (args: string[], env: Record<string, string>, ask?: () => boolean) => {
  const lines: string[] = [];
  const code = await withEnv(env, () => runConfig(args, { out: (t) => void lines.push(t), env: { ...process.env }, ask: ask ?? null }).catch((e: Error) => { lines.push(e.message); return 1; }));
  return { code, text: lines.join("\n") };
};

beforeEach(async () => {
  db = openDb();
  fake = fakeMarket();
  authorMarket(fake);
  await addMarketEntry(pinned());
  await saveConfig({ ...(await loadConfig()), customRoles: { "test-writer": { tier: "work", description: "Writes focused unit tests. Use when a change needs tests.", tools: ["Read", "Grep"], prompt: "Write the smallest failing test." } } });
  saveMarketToken(MARKET_URL, TOKEN, HANDLE);
});
afterEach(() => db.close());

describe("agent publish: CLI", () => {
  test("refused while the owner has it off, with how the owner allows it", async () => {
    await setFlag(false);
    await expect(agentVerbs(({ v, out }) => v.publish(["test-writer"], { yes: true }, out))).rejects.toThrow(HINT);
    expect(fake.calls.filter((c) => c.key.startsWith("POST"))).toEqual([]);
  });

  test("allowed with --yes by default (key unset); the audit line names agent@version", async () => {
    expect((await loadConfig()).marketAgentPublish).toBeUndefined();
    const r = await agentVerbs(({ v, out }) => v.publish(["test-writer"], { yes: true }, out));
    expect(r).toMatchObject({ result: { outcome: "published", version: "1.0.0" } });
    expect(audit()).toContain("manager-change:market-publish:test-writer@1.0.0");
  });

  test("an agent still cannot set the token, use --bump major, or publish to a market without the token", async () => {
    await expect(agentVerbs(({ v, out }) => v.token(["clear"], {}, out))).rejects.toThrow("Only the owner");
    await expect(agentVerbs(({ v, out }) => v.publish(["test-writer"], { yes: true, bump: "major" }, out))).rejects.toThrow("--bump major");
    removeMarketToken(MARKET_URL);
    await expect(agentVerbs(({ v, out }) => v.publish(["test-writer"], { yes: true }, out))).rejects.toThrow("holds no saved token");
    expect(audit()).toEqual([]);
  });

  test("the owner publishes with the flag off", async () => {
    const r = await withEnv(OWNER_ENV, () => { const { v, out } = verbs(); return v.publish(["test-writer"], { yes: true }, out); });
    expect(r).toMatchObject({ result: { outcome: "published" } });
    expect(audit()).toEqual([]);
  });
});

describe("agent publish: API", () => {
  const send = async (agent: boolean, body: unknown) => {
    const mod = makeMarketPublishModule({ fetchFn: fake.fetchFn });
    const req = new Request(`http://127.0.0.1:${PORT}/api/market/publish`, { method: "POST", headers: { origin: `http://127.0.0.1:${PORT}`, "x-cm-token": SESSION, "content-type": "application/json" }, body: JSON.stringify(body) });
    if (agent) markActor(req, "manager:abc");
    const res = await mod.write(req, db, "/api/market/publish", { readOnly: false, token: SESSION }, PORT);
    return { status: res.status, body: (await res.json()) as any };
  };

  test("refused when off, allowed and audited by default, --bump major stays owner-only", async () => {
    await setFlag(false);
    const off = await send(true, { agent: "test-writer", previewSha: "x".repeat(64) }); // the dry run itself is allowed, as in the CLI
    expect([off.status, off.body.error]).toEqual([409, expect.stringContaining(HINT)]);
    await setFlag(undefined);
    const dry = await send(true, { agent: "test-writer", dryRun: true });
    const major = await send(true, { agent: "test-writer", previewSha: dry.body.preview.previewSha, major: true });
    expect([major.status, major.body.error]).toEqual([409, expect.stringContaining("--bump major")]);
    const done = await send(true, { agent: "test-writer", previewSha: dry.body.preview.previewSha });
    expect(done.body.result).toMatchObject({ outcome: "published", version: "1.0.0" });
    expect(audit()).toContain("manager-change:market-publish:test-writer@1.0.0");
  });
});

describe("marketAgentPublish setting", () => {
  test("an agent cannot flip false to true; the owner can with a terminal yes; an agent can turn it off", async () => {
    await setFlag(false);
    const agent = await cfg(["set", "marketAgentPublish", "true"], AGENT_ENV);
    expect([agent.code, agent.text]).toEqual([1, expect.stringContaining("Only the owner allows this: marketAgentPublish = on")]);
    expect((await loadConfig()).marketAgentPublish).toBe(false);

    expect((await cfg(["set", "marketAgentPublish", "true"], OWNER_ENV, () => false)).code).toBe(1);
    expect((await cfg(["set", "marketAgentPublish", "true"], OWNER_ENV, () => true)).code).toBe(0);
    expect((await loadConfig()).marketAgentPublish).toBe(true);

    expect((await cfg(["set", "marketAgentPublish", "false"], AGENT_ENV)).code).toBe(0);
    expect((await loadConfig()).marketAgentPublish).toBe(false);
  });

  test("Settings has the entry, found by publish / manager / market, default on", () => {
    expect(SETTINGS.find((s) => s.key === "marketAgentPublish")).toMatchObject({ type: "bool", default: true });
    const e = ENTRIES.find((x) => x.configKey === "marketAgentPublish")!;
    expect([e.section, e.label]).toEqual(["market", "Let the manager publish with my token"]);
    for (const q of ["publish", "manager", "market"]) expect(searchSettings(q).map((x) => x.id)).toContain("marketAgentPublish");
  });
});
