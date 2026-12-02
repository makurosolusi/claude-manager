import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { run } from "../src/cli.ts";
import { loadConfig, saveConfig } from "../src/config/config.store.ts";
import { fakeMarket, json, MARKET_URL, readJsonFixture } from "./market.fixture.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
const realFetch = globalThis.fetch;
afterAll(() => { globalThis.fetch = realFetch; });

async function cli(argv: string[]): Promise<{ code: number; out: string; err?: string }> {
  const log = console.log;
  const lines: string[] = [];
  console.log = (...a: unknown[]) => void lines.push(a.join(" "));
  try {
    return { code: await run(argv), out: lines.join("\n") };
  } catch (err) {
    return { code: 1, out: lines.join("\n"), err: (err as Error).message };
  } finally {
    console.log = log;
  }
}
const agentFile = (name: string) => join(ctx.claude, "agents", `${name}.md`);

beforeEach(async () => {
  const fake = fakeMarket();
  fake.override["GET /v1/agents"] = () => json(readJsonFixture("api/v1/agents.search.json"));
  globalThis.fetch = fake.fetchFn; // test-only: no network
  await cli(["install"]);
});

describe("market command", () => {
  test("add shows the name and key fingerprint, pins it, and list shows it; a second add is a conflict", async () => {
    const added = await cli(["market", "add", MARKET_URL, "--yes"]);
    expect(added.code).toBe(0);
    expect(added.out).toMatch(/Agent Market \(fixture\).*\n {2}signing key test-2026-a, fingerprint [0-9a-f]{4}/);
    expect((await loadConfig()).markets).toHaveLength(1);
    expect((await cli(["market", "list"])).out).toContain(`Agent Market (fixture)  ${MARKET_URL}  key `);
    expect((await cli(["market", "add", MARKET_URL, "--yes"])).err).toContain("already added");
  });

  test("an unknown --market names the known markets, even when the name parses as a URL", async () => {
    await cli(["market", "add", MARKET_URL, "--yes"]);
    for (const wanted of ["nope", "nope:eu"]) {
      const res = await cli(["market", "hire", "acme/code-reviewer", "--market", wanted, "--yes"]);
      expect(res.err).toBe(`no market named ${wanted}; known: Agent Market (fixture)`);
    }
  });

  test("without --yes and without a terminal add refuses and stores nothing", async () => {
    const res = await cli(["market", "add", MARKET_URL]);
    expect(res.err).toContain("pass --yes");
    expect((await loadConfig()).markets).toBeUndefined();
  });

  test("search and show print one readable line per agent and --json gives the same data", async () => {
    await cli(["market", "add", MARKET_URL, "--yes"]);
    const found = await cli(["market", "search", "review"]);
    expect(found.out).toContain("acme/code-reviewer");
    const json = JSON.parse((await cli(["market", "search", "review", "--json"])).out);
    expect(json).toMatchObject({ ok: true, op: "market.search" });
    expect(json.result.items.length).toBeGreaterThan(0);
    const shown = await cli(["market", "show", "acme/code-reviewer"]);
    expect(shown.out).toContain("tools: Read, Grep, Glob");
  });

  test("hire, list, then fire an unedited agent; an edited one needs --force", async () => {
    await cli(["market", "add", MARKET_URL, "--yes"]);
    const hired = await cli(["market", "hire", "acme/code-reviewer", "--yes"]);
    expect(hired.out).toContain("hired code-reviewer (acme/code-reviewer@1.0.0)");
    expect(hired.out).toContain("tools: Read, Grep, Glob");
    expect(existsSync(agentFile("code-reviewer"))).toBe(true);
    expect((await cli(["market", "list"])).out).toContain("code-reviewer  acme/code-reviewer@1.0.0");

    const c = await loadConfig();
    c.customRoles["code-reviewer"]!.prompt = "Mine.";
    await saveConfig(c);
    expect((await cli(["market", "fire", "code-reviewer", "--yes"])).err).toContain("--force");
    const forced = await cli(["market", "fire", "code-reviewer", "--yes", "--force"]);
    expect(forced.out).toContain("the edited copy was backed up");
    expect(existsSync(agentFile("code-reviewer"))).toBe(false);
  });

  test("hire of a tampered agent is refused with the reason and installs nothing", async () => {
    await cli(["market", "add", MARKET_URL, "--yes"]);
    const res = await cli(["market", "hire", "evil/tampered-agent", "--yes"]);
    expect(res.err).toMatch(/sha256/);
    expect(Object.keys((await loadConfig()).customRoles)).toEqual([]);
  });

  test("update without a name lists what is due, then remove forgets the market but keeps the agent", async () => {
    await cli(["market", "add", MARKET_URL, "--yes"]);
    await cli(["market", "hire", "acme/test-writer", "--yes"]);
    const c = await loadConfig();
    c.customRoles["test-writer"]!.origin!.version = "1.1.0";
    await saveConfig(c);
    const due = await cli(["market", "update"]);
    expect(due.out).toContain("acme/test-writer 1.1.0 -> 1.2.0");
    const done = await cli(["market", "update", "test-writer", "--yes", "--accept-new-tools"]);
    expect(done.out).toContain("updated test-writer -> 1.2.0");
    expect((await cli(["market", "rm", "Agent Market (fixture)"])).out).toContain("removed market");
    expect((await loadConfig()).customRoles["test-writer"]).toBeDefined();
  });

  test("an unknown subcommand prints the usage", async () => {
    expect((await cli(["market", "frob"])).err).toContain("unknown subcommand");
  });
});
