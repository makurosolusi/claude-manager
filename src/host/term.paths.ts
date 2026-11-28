import { join } from "node:path";
import { hostDir } from "./host.paths.ts";

// Kept light on purpose (no sqlite, no config): the PTY hook imports it on every event.

const MANAGER_ID_RE = /^[A-Za-z0-9_-]{1,100}$/;

/** `host/term/<managerId>.jsonl`, the PTY ledger; throws on an id that could escape the directory. */
export function termLedgerPath(managerId: string): string {
  if (!MANAGER_ID_RE.test(managerId)) throw new Error("invalid manager id");
  return join(hostDir(), "term", `${managerId}.jsonl`);
}
