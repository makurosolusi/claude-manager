import { describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { DEFAULT_MIGRATIONS, migrateDefaults, migrationId } from "../src/config/config.migrate.ts";
import { persistMigrations } from "../src/config/config.migrate.run.ts";
import { configPath, loadConfig, parseConfig, saveConfig } from "../src/config/config.store.ts";
import { changeSetting } from "../src/control/config.change.ts";
import { telegramSettings } from "../src/telegram/telegram.config.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
const SHOTS = migrationId(DEFAULT_MIGRATIONS.find((m) => m.key === "telegram.screenshots")!);
const stored = () => JSON.parse(readFileSync(configPath(), "utf8")) as { telegram?: Record<string, unknown>; migrations?: string[] };

describe("default migrations", () => {
  test("a stored old default reads as unset, once, and the row is recorded", () => {
    const c = parseConfig(JSON.stringify({ telegram: { screenshots: "ask", enabled: false } }), "config.json");
    expect(c.telegram).toEqual({ enabled: false });
    expect(telegramSettings(c).screenshots).toBe("send");
    expect(c.migrations).toEqual([SHOTS]);
  });

  test("an emptied parent object goes too; other values are kept", () => {
    expect(parseConfig(JSON.stringify({ telegram: { screenshots: "ask" } }), "config.json").telegram).toBeUndefined();
    expect(parseConfig(JSON.stringify({ telegram: { screenshots: "off" } }), "config.json").telegram).toEqual({ screenshots: "off" });
  });

  test("once recorded, a deliberate 'ask' sticks", () => {
    const c = parseConfig(JSON.stringify({ telegram: { screenshots: "ask" }, migrations: [SHOTS] }), "config.json");
    expect(telegramSettings(c).screenshots).toBe("ask");
  });

  test("a table row for any dotted key works", () => {
    const table = [{ key: "a.b", oldDefault: 5, version: "9.9.9" }];
    expect(migrateDefaults<object>({ a: { b: 5, c: 1 } }, table)).toEqual({ a: { c: 1 }, migrations: ["a.b@9.9.9"] });
    expect(migrateDefaults<object>({ a: { b: 6 } }, table)).toEqual({ a: { b: 6 }, migrations: ["a.b@9.9.9"] });
  });
});

describe("persisted migration", () => {
  test("persistMigrations rewrites the file once; a later 'ask' set through config sticks", async () => {
    mkdirSync(dirname(configPath()), { recursive: true });
    writeFileSync(configPath(),JSON.stringify({ storePromptText: true, telegram: { screenshots: "ask" } }));
    expect(await persistMigrations()).toBe(true);
    expect(stored().telegram).toBeUndefined();
    expect(stored().migrations).toContain(SHOTS);
    expect(await persistMigrations()).toBe(false);

    await changeSetting("telegram.screenshots", { value: "ask" }, { db: undefined as never, caller: { by: "dashboard" } as never, dryRun: false });
    expect(stored().telegram).toEqual({ screenshots: "ask" });
    expect(telegramSettings(await loadConfig()).screenshots).toBe("ask");
  });

  test("a change made before the file was ever migrated records the row too", async () => {
    await saveConfig({ ...(await loadConfig()), telegram: { screenshots: "ask" } });
    expect(stored().migrations).toContain(SHOTS);
    expect(telegramSettings(await loadConfig()).screenshots).toBe("ask");
  });
});
