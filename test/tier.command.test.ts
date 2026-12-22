import { describe, expect, spyOn, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tierCommand } from "../src/commands/tier.command.ts";
import { configPath } from "../src/config/config.store.ts";
import { writeCatalog } from "../src/models/models.catalog.ts";
import { TIER_NEW_SESSIONS_NOTE } from "../src/roles/model.ids.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
const backups = () => (existsSync(join(ctx.app, "backups")) ? readdirSync(join(ctx.app, "backups")) : []);

async function run(...args: string[]): Promise<string[]> {
  const log = spyOn(console, "log").mockImplementation(() => {});
  try {
    await tierCommand.run(args);
    return log.mock.calls.map((c) => String(c[0]));
  } finally {
    log.mockRestore();
  }
}

describe("tier set", () => {
  test("prints the result and the shared sessions note", async () => {
    const out = await run("set", "think", "claude-opus-9");
    expect(out[0]).toBe("think (opus) -> claude-opus-9; re-applied 0 install(s)");
    expect(out[1]).toBe(TIER_NEW_SESSIONS_NOTE);
  });
  test("a no-op set writes no backup", async () => {
    await run("set", "think", "claude-opus-9");
    const before = backups().length;
    const out = await run("set", "think", "claude-opus-9");
    expect(out).toHaveLength(2);
    expect(backups()).toHaveLength(before);
    await run("set", "think", "claude-opus-10");
    expect(backups()).toHaveLength(before + 1);
  });
  test("set latest unpins: the tier follows the newest model and the list marks it", async () => {
    const now = new Date().toISOString();
    writeCatalog({
      version: 1, checked_at: now, ok_at: now, sources: [{ name: "anthropic", ok: true }], resolved: {},
      models: [{ id: "claude-opus-5-6", family: "opus", display_name: null, created_at: null, lifecycle: "active", sources: ["anthropic"], first_seen: null }],
    });
    await run("set", "think", "claude-opus-9");
    expect(JSON.parse(readFileSync(configPath(), "utf8")).tiers).toEqual({ think: "claude-opus-9" });
    const out = await run("set", "think", "latest");
    expect(out[0]).toBe("think (opus) -> claude-opus-5-6 (newest); re-applied 0 install(s)");
    expect(JSON.parse(readFileSync(configPath(), "utf8")).tiers).toBeUndefined();
    const list = await run();
    expect(list[0]).toContain("claude-opus-5-6 (newest)");
  });
  test("an unknown tier fails for latest too", async () => {
    await expect(run("set", "deep", "latest")).rejects.toThrow('unknown tier "deep"');
  });
});
