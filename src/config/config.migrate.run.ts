import { existsSync, readFileSync } from "node:fs";
import { withConfigLock } from "./config.apply.ts";
import { DEFAULT_MIGRATIONS, migrationId } from "./config.migrate.ts";
import { configPath, loadConfig, saveConfig } from "./config.store.ts";

/** Writes config.json once when a default migration has not been recorded there yet; no file or nothing pending writes nothing. */
export async function persistMigrations(): Promise<boolean> {
  const path = configPath();
  if (!existsSync(path)) return false;
  const recorded = (): boolean => {
    let migrations: unknown;
    try {
      migrations = (JSON.parse(readFileSync(path, "utf8")) as { migrations?: unknown }).migrations;
    } catch {
      return false; // unreadable JSON: loadConfig below reports it with its own error
    }
    return Array.isArray(migrations) && DEFAULT_MIGRATIONS.every((m) => migrations.includes(migrationId(m)));
  };
  if (recorded()) return false;
  return withConfigLock(async () => {
    if (recorded()) return false; // another process did it while we waited for the lock
    await saveConfig(await loadConfig());
    return true;
  });
}
