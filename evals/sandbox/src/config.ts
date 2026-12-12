/** Defaults and environment names shared by every command. */
export const DEFAULT_PAGE_SIZE = 10;
export const DEFAULT_STORE = ".todo.json";
export const STORE_ENV = "TODO_FILE";
export const NOW_ENV = "TODO_NOW";

export type Env = Record<string, string | undefined>;

/** Path of the JSON store: TODO_FILE, else ./.todo.json. */
export function storePath(env: Env): string {
  return env[STORE_ENV] ?? DEFAULT_STORE;
}

/** The current time; TODO_NOW (an ISO string) pins it for tests and scripts. */
export function now(env: Env): Date {
  const pinned = env[NOW_ENV];
  return pinned ? new Date(pinned) : new Date();
}
