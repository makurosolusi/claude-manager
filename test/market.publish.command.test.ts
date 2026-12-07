import { beforeEach, describe, expect, test } from "bun:test";
import { marketCommand } from "../src/commands/market.command.ts";
import { publishVerbs } from "../src/commands/market.publish.command.ts";
import { loadConfig, saveConfig } from "../src/config/config.store.ts";
import { addMarketEntry } from "../src/market/market.config.ts";
import { readMarketCredential, saveMarketToken } from "../src/market/market.credentials.ts";
import { fakeMarket, MARKET_URL, pinned, type FakeMarket } from "./market.fixture.ts";
import { authorMarket, HANDLE, TOKEN, type AuthorState } from "./market.publish.fixture.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
let fake: FakeMarket;
let market: AuthorState;
const AGENT_ENV = ["CLAUDECODE", "CLAUDE_CODE_SESSION_ID", "CLAUDE_MANAGER_HOST_SESSION"];

function verbs(o: { token?: string; ask?: boolean } = {}) {
  const lines: string[] = [];
  const v = publishVerbs({ market: { fetchFn: fake.fetchFn }, readToken: async () => o.token ?? TOKEN, ask: o.ask === undefined ? null : () => o.ask! });
  return { v, lines, out: (l: string) => lines.push(l) };
}

beforeEach(async () => {
  for (const k of AGENT_ENV) delete process.env[k]; // the owner's terminal
  fake = fakeMarket();
  market = authorMarket(fake);
  await addMarketEntry(pinned());
  const c = await loadConfig();
  await saveConfig({ ...c, customRoles: { "test-writer": { tier: "work", description: "Writes focused unit tests. Use when a change needs tests.", tools: ["Read", "Grep"], prompt: "Write the smallest failing test." } } });
});

describe("market token", () => {
  test("set reads the token from stdin or the prompt and prints the handle, never the token", async () => {
    const { v, lines, out } = verbs();
    expect(await v.token(["set"], {}, out)).toEqual({ token: { set: true, last4: "cdef", handle: HANDLE } });
    expect(readMarketCredential(MARKET_URL)?.token).toBe(TOKEN);
    expect(lines.join("\n")).not.toContain(TOKEN);
    expect(await v.token(["clear"], {}, out)).toEqual({ removed: true });
  });

  test("a token on the command line is refused, never repeated, before anything is read or sent", async () => {
    const printed: string[] = [];
    const [log, err] = [console.log, console.error];
    console.log = console.error = (...a: unknown[]) => void printed.push(a.join(" "));
    const errors: string[] = [];
    try {
      for (const args of [["token", "set", TOKEN], ["token", "set", MARKET_URL, TOKEN], ["token", "set", "--market", TOKEN], ["token", "clear", TOKEN], ["token", "set", `--token=${TOKEN}`]]) {
        const e = (await Promise.resolve().then(() => marketCommand.run(args)).catch((x: Error) => x)) as Error;
        expect(e).toBeInstanceOf(Error);
        errors.push(e.message);
      }
    } finally {
      [console.log, console.error] = [log, err];
    }
    expect(errors.slice(0, 4)).toEqual(Array(4).fill("Unknown market. The token is read from stdin; don't pass it as an argument."));
    expect([...errors, ...printed].join("\n")).not.toContain(TOKEN);
    expect(fake.calls).toEqual([]);
    expect(readMarketCredential(MARKET_URL)).toBeUndefined();
  });

  test("a known market named on the command line is fine", async () => {
    const { v, out } = verbs();
    expect(await v.token(["set", "Agent Market (fixture)"], {}, out)).toMatchObject({ token: { set: true } });
  });

  test("an agent session may not set the token or publish; a dry run is allowed", async () => {
    saveMarketToken(MARKET_URL, TOKEN, HANDLE);
    await saveConfig({ ...(await loadConfig()), marketAgentPublish: false }); // the owner turned agent publishing off
    process.env.CLAUDECODE = "1";
    try {
      const { v, out } = verbs();
      await expect(v.token(["set"], {}, out)).rejects.toThrow("Only the owner");
      await expect(v.publish(["test-writer"], { yes: true }, out)).rejects.toThrow("Only the owner");
      expect(await v.publish(["test-writer"], { "dry-run": true }, out)).toHaveProperty("preview");
    } finally {
      delete process.env.CLAUDECODE;
    }
    expect(market.agents.size).toBe(0);
  });
});

describe("market publish", () => {
  beforeEach(() => saveMarketToken(MARKET_URL, TOKEN, HANDLE));

  test("dry run shows what goes up and uploads nothing; --yes publishes; a rerun has nothing to publish", async () => {
    const dry = verbs();
    await dry.v.publish(["test-writer"], { "dry-run": true }, dry.out);
    expect(dry.lines[0]).toBe("Publish test-writer as test-writer v1.0.0 (create)");
    expect(dry.lines).toContain("  lint: ok (quality 60)");
    expect(market.agents.size).toBe(0);

    const run = verbs();
    expect(await run.v.publish(["test-writer"], { yes: true }, run.out)).toEqual({ result: { outcome: "published", id: "ana/test-writer", version: "1.0.0", status: "listed", warnings: [] } });
    expect(run.lines.at(-1)).toBe("published ana/test-writer v1.0.0");
    const again = verbs();
    await again.v.publish(["test-writer"], { yes: true }, again.out);
    expect(again.lines[0]).toBe("Nothing to publish");
  });

  test("no terminal and no --yes is refused; a no at the prompt cancels", async () => {
    const a = verbs();
    await expect(a.v.publish(["test-writer"], {}, a.out)).rejects.toThrow("pass --yes");
    const b = verbs({ ask: false });
    await expect(b.v.publish(["test-writer"], {}, b.out)).rejects.toThrow("Cancelled");
    expect(market.agents.size).toBe(0);
  });

  test("bad arguments", async () => {
    const { v, out } = verbs();
    await expect(v.publish([], {}, out)).rejects.toThrow("give one <agent> or --division");
    await expect(v.publish(["a"], { division: "qa" }, out)).rejects.toThrow("give one <agent> or --division");
    await expect(v.publish(["test-writer"], { bump: "minor" }, out)).rejects.toThrow("--bump");
  });

  test("a division hired from a pack is refused", async () => {
    const c = await loadConfig();
    await saveConfig({ ...c, divisions: { list: [{ id: "qa", name: "QA", purpose: "p", manager: "manager", roster: ["test-writer"], pack: { ref: "market.example.com/bob/qa", version: "1.0.0", hiredAt: "2026-01-01T00:00:00Z", hired: [] } }] } });
    const { v, out } = verbs();
    await expect(v.publish([], { division: "qa", "dry-run": true }, out)).rejects.toMatchObject({ code: "not-publishable" });
  });

  test("slug taken says how to link", async () => {
    market.seed("test-writer", [{ version: "1.0.0", agentMd: "other", review: null }]);
    const { v, lines, out } = verbs();
    await v.publish(["test-writer"], { yes: true }, out);
    expect(lines.at(-1)).toContain("run again with --link");
  });
});
