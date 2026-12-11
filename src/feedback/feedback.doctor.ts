import { existsSync } from "node:fs";
import type { DoctorCheck } from "../commands/doctor.types.ts";
import { countPending, openOutbox, outboxPath } from "./feedback.db.ts";
import { DEVICE_TOKEN_NAME, TOKEN_HINT } from "./feedback.types.ts";
import { readVaultValue } from "./feedback.vault.ts";

/** One info line (never a warning) when no device token is set, with how many items are waiting. Silent otherwise. */
export async function checkFeedback(): Promise<DoctorCheck[]> {
  if (await readVaultValue(DEVICE_TOKEN_NAME)) return [];
  let waiting = 0;
  if (existsSync(outboxPath())) {
    const db = openOutbox();
    try {
      waiting = countPending(db);
    } finally {
      db.close();
    }
  }
  return [{ ok: true, label: `feedback: no device token, ${waiting} item${waiting === 1 ? "" : "s"} queued; ${TOKEN_HINT}` }];
}
