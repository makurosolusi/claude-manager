import { readList } from "./connection.store.ts";
import { spawnEntry } from "./connections.spawn.ts";
import type { ConnEntry } from "./connections.types.ts";

// Compatibility for `withConnection` in connection.env.ts (the v1 single-connection shape). Remove with its last caller.

export type ConnectionMode = "account" | "custom";
export interface StoredConnection { mode: ConnectionMode; baseUrl?: string; token?: string }

const storedOf = (e: ConnEntry): StoredConnection =>
  e.kind === "login" ? { mode: "account" } : { mode: "custom", ...(e.baseUrl ? { baseUrl: e.baseUrl } : {}), ...(e.token ? { token: e.token } : {}) };

/** The connection the next spawn uses, in the v1 shape; null for an empty list; 409 "none usable" when none is usable now. */
export const readConnection = (): StoredConnection | null => {
  if (!readList().entries.length) return null;
  return storedOf(spawnEntry()!);
};
