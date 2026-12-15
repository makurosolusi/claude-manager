import type { Database } from "bun:sqlite";
import { CliError } from "../cli.error.ts";
import { getNode } from "../nodes/nodes.service.ts";
import type { DeviceRole } from "./feedback.view.types.ts";

// The feedback role this dashboard set for each remote: Admin reads and manages reports (gets the admin token), Reporter only
// sends (its admin token is removed). Kept in the nodes.db meta table as {name: role}; a remote with no entry is left alone.

/** Nodes meta key of the role map. */
const ROLES_KEY = "feedbackRoles";
export const DEVICE_ROLES: readonly DeviceRole[] = ["admin", "reporter"];

export const isDeviceRole = (v: unknown): v is DeviceRole => (DEVICE_ROLES as readonly unknown[]).includes(v);

/** The stored roles by remote name; an unreadable or foreign value counts as none set. */
export function readRoles(db: Database | null): Record<string, DeviceRole> {
  const raw = db?.query<{ value: string }, [string]>("SELECT value FROM meta WHERE key = ?").get(ROLES_KEY)?.value;
  if (!raw) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new CliError(`nodes meta ${ROLES_KEY} is not valid JSON (${(err as Error).name}); set the roles again in Settings › Feedback`, 1, "server");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
  return Object.fromEntries(Object.entries(parsed).filter(([, r]) => isDeviceRole(r))) as Record<string, DeviceRole>;
}

/** Sets one registered remote's role (an unknown remote is refused by getNode). */
export function setRole(db: Database, node: string, role: DeviceRole): void {
  getNode(db, node);
  const roles = { ...readRoles(db), [node]: role };
  db.run("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", [ROLES_KEY, JSON.stringify(roles)]);
}
