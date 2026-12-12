import { entryFp } from "../claude/connection.fingerprint.ts";
import { readList } from "../claude/connection.store.ts";
import type { ConnList } from "../claude/connections.types.ts";
import { loadState } from "../host/host.state.ts";
import type { ManagerRecord } from "../host/host.types.ts";
import type { DoctorCheck } from "./doctor.types.ts";

// Sessions still running on a token the owner has since replaced (the noc-1 case: every turn 401 while the page said
// connected). Fingerprints only; never a token.

const HOT_SWAP_FIX = "Fix: hot swap: the host moves each one to the saved connection at its next turn (Settings › Claude › Connections shows who uses what)";

/** True when `rec`'s child was spawned with something other than a connection saved in `list` as it is now. */
function stale(rec: ManagerRecord, list: ConnList): boolean {
  const c = rec.conn;
  if (!c) return false;
  if (c.source !== "list" && c.source !== "login") return true; // env or a settings-env override, not the list
  const e = list.entries.find((x) => x.id === c.id);
  return !e || entryFp(e) !== c.fp;
}

/** Counts live sessions (not exited) whose connection differs from the saved one. Empty list: nothing to compare. */
export function checkConnectionSessions(managers: ManagerRecord[] = loadState().managers, list: ConnList = readList()): DoctorCheck {
  if (!list.entries.length) return { ok: true, label: "connections: none saved; chats use the environment" };
  const n = managers.filter((m) => m.status !== "exited" && stale(m, list)).length;
  if (!n) return { ok: true, label: "connections: every running session uses a saved connection" };
  return { ok: "warn", label: `sessions running on a token different from the saved one: ${n}. ${HOT_SWAP_FIX}` };
}
