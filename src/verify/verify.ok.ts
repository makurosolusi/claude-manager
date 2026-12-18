import { CliError } from "../cli.error.ts";
import { findRecord, writeRecord } from "./verify.store.ts";
import type { ReportRecord } from "./verify.types.ts";

/** Longest evidence line kept on the record. */
export const VERIFY_OK_EVIDENCE_MAX = 240;

/**
 * Records that the manager itself checked report `rid` (`verify ok <rid> --by me --evidence "<command and result>"`): the
 * record is cleared, so the Stop gate and the done gate stop asking. `ownerKey` = the calling manager's key (null from the
 * owner's terminal): a manager may clear only its own reports.
 */
export function markVerified(rid: string, evidence: string, ownerKey: string | null, now = new Date()): ReportRecord {
  const r = findRecord(rid.toLowerCase());
  if (!r || (ownerKey !== null && r.key !== ownerKey)) throw new CliError(`no worker report ${rid}; list them with: claude-manager verify list`, 1, "not_found");
  if (r.need !== "verify") throw new CliError(`verify ok: ${r.rid} needs no check`, 1, "conflict");
  if (r.resolved) throw new CliError(`verify ok: ${r.rid} is already cleared (${r.resolved.how})`, 1, "conflict");
  const done: ReportRecord = { ...r, resolved: { how: "manager-ok", at: now.toISOString(), ref: evidence.replace(/\s+/g, " ").trim().slice(0, VERIFY_OK_EVIDENCE_MAX) } };
  writeRecord(done);
  return done;
}
