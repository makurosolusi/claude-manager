import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { withFileLock } from "./browser.lock.ts";
import { browserDir } from "./browser.paths.ts";
import { PERMISSION_NAMES, type PermissionName, type PermissionSetting, type SitePermission } from "./browser.permissions.text.ts";

// The owner's remembered answers ("Allow" and "Block"; "Allow once" never is), per profile and site (origin). The watcher
// that asks and applies them is src/server/browser.permissions.ts.

/** profile -> origin -> permission -> setting. */
type Store = Record<string, Record<string, Partial<Record<PermissionName, PermissionSetting>>>>;

/** permissions.json: no secrets. */
export const permissionsFile = () => join(browserDir(), "permissions.json");

function readStore(): Store {
  let raw: string;
  try {
    raw = readFileSync(permissionsFile(), "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw new Error(`read ${permissionsFile()}: ${(e as Error).message}`);
  }
  try {
    return JSON.parse(raw) as Store;
  } catch (e) {
    throw new Error(`${permissionsFile()} is not valid JSON: ${(e as Error).message}`);
  }
}

/** The remembered answers of a profile, by site. */
export function sitePermissions(profile: string): SitePermission[] {
  const sites = readStore()[profile] ?? {};
  return Object.keys(sites).sort().flatMap((origin) =>
    PERMISSION_NAMES.flatMap((name) => {
      const setting = sites[origin]![name];
      return setting === "allow" || setting === "block" ? [{ origin, name, setting }] : [];
    }),
  );
}

/** Changes the store under its lock, written whole through a temp file. */
function change(fn: (s: Store) => void): void {
  const file = permissionsFile();
  mkdirSync(dirname(file), { recursive: true });
  withFileLock(`${file}.lock`, "the site permissions", () => {
    const store = readStore();
    fn(store);
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(store, null, 2)}\n`, { mode: 0o600 });
    renameSync(tmp, file);
  });
}

/** Remembers one answer for a profile and site in one write, or forgets it (null: the site asks again). */
export function rememberPermission(profile: string, origin: string, names: readonly PermissionName[], setting: PermissionSetting | null): void {
  change((store) => {
    const sites = (store[profile] ??= {});
    const site = (sites[origin] ??= {});
    for (const name of names) {
      if (setting) site[name] = setting;
      else delete site[name];
    }
    if (!Object.keys(site).length) delete sites[origin];
    if (!Object.keys(sites).length) delete store[profile];
  });
}

/** Drops everything remembered for a deleted profile, so a new one with its name starts clean. */
export function forgetProfilePermissions(profile: string): void {
  if (sitePermissions(profile).length) change((store) => void delete store[profile]);
}
