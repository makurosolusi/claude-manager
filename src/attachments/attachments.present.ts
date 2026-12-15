import { readdirSync } from "node:fs";
import { join } from "node:path";
import { claudeDir } from "../app.paths.ts";
import { vaultDir } from "../host/vault.ts";
import { attachmentsDb } from "./attachments.store.ts";

// Which chats are still on this computer, and which chats each stored image row is shown by. The one adapter between the
// storage views and the link model (attachments.migrate.ts): a row is shown by every session linked to its message, or, for a
// row an older binary recorded with no link, by the session it was recorded under (as attachments.trash.ts treats it).

/**
 * Sessions with a transcript (`<claudeDir>/projects/<project>/<id>.jsonl`) or a vault copy (`<hostDir>/vault/<id>…`).
 * Null when the projects folder cannot be read: then nothing may be judged gone.
 */
export function presentSessions(log: (m: string) => void = console.warn): Set<string> | null {
  const root = join(claudeDir(), "projects");
  const out = new Set<string>();
  try {
    for (const dir of readdirSync(root, { withFileTypes: true })) {
      if (!dir.isDirectory()) continue;
      for (const name of readdirSync(join(root, dir.name))) if (name.endsWith(".jsonl")) out.add(name.slice(0, -".jsonl".length));
    }
  } catch (err) {
    log(`attachments: cannot read the Claude projects folder, so no chat is judged gone: ${(err as Error).message}`);
    return null;
  }
  try {
    for (const name of readdirSync(vaultDir())) out.add(name.split(".")[0]!);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") log(`attachments: cannot read the vault, only transcripts count: ${(err as Error).message}`);
  }
  return out;
}

/** One stored image row and a session that shows it; `held` is 1 when a chat in the trash shows its message too (its Undo needs it). */
export interface RowSession { uuid: string; idx: number; sha: string; bytes: number; session: string; held: 0 | 1 }

/** Every live row with each session that shows it (linked, else the session it was recorded under). */
export const rowSessions = (db = attachmentsDb()): RowSession[] =>
  db.query<RowSession, []>(`SELECT m.uuid, m.idx, m.sha, m.bytes, COALESCE(l.session_id, m.session_id) AS session,
    EXISTS (SELECT 1 FROM trashed_links k WHERE k.uuid = m.uuid) AS held FROM message_attachments m LEFT JOIN attachment_links l ON l.uuid = m.uuid`).all();
