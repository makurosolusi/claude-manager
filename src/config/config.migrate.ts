/** A default that changed: a stored value equal to `oldDefault` was most likely never a choice (an older build wrote or showed it). */
export interface DefaultMigration {
  /** Dotted config.json key, e.g. "telegram.screenshots". */
  key: string;
  oldDefault: unknown;
  /** The release that changed the default. */
  version: string;
}

/** One row per default that changed; a future change adds a row here and nothing else. */
export const DEFAULT_MIGRATIONS: readonly DefaultMigration[] = [
  { key: "telegram.screenshots", oldDefault: "ask", version: "3.26.0" },
];

/** What config.json's `migrations` list holds once a row has run. */
export const migrationId = (m: DefaultMigration): string => `${m.key}@${m.version}`;

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);

/** `saved` without `key` when it holds `oldDefault` (an emptied parent object goes too); the same object when it does not. */
function dropIfOld(saved: Obj, path: string[], oldDefault: unknown): Obj {
  const [head, ...rest] = path;
  const child = saved[head!];
  if (rest.length === 0) {
    if (JSON.stringify(child) !== JSON.stringify(oldDefault)) return saved;
    const { [head!]: _gone, ...others } = saved;
    return others;
  }
  if (!isObj(child)) return saved;
  const inner = dropIfOld(child, rest, oldDefault);
  if (inner === child) return saved;
  if (Object.keys(inner).length === 0) {
    const { [head!]: _gone, ...others } = saved;
    return others;
  }
  return { ...saved, [head!]: inner };
}

/**
 * Treats a stored old default as unset, once per row, and records the row in `migrations` (also when nothing was stored),
 * so a later deliberate choice of the same value sticks. Pure: the file is rewritten by the next save or `persistMigrations`.
 */
export function migrateDefaults<T extends object>(saved: T, table: readonly DefaultMigration[] = DEFAULT_MIGRATIONS): T {
  const { migrations } = saved as { migrations?: unknown };
  const done = Array.isArray(migrations) ? migrations.filter((x): x is string => typeof x === "string") : [];
  const todo = table.filter((m) => !done.includes(migrationId(m)));
  if (todo.length === 0) return saved;
  let next: Obj = saved as unknown as Obj;
  for (const m of todo) next = dropIfOld(next, m.key.split("."), m.oldDefault);
  return { ...next, migrations: [...done, ...todo.map(migrationId)] } as unknown as T;
}
