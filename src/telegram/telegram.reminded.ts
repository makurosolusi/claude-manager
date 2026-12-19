import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { appDir, assertTestWriteSafe } from "../app.paths.ts";
import { sentHash } from "./telegram.follow.ts";

// Due reminders already sent to the owner's chat, whoever set them (telegram.promises.ts). Kept as hashes of
// "<id>:<due>" in `<appDir>/telegram/reminded.json` (0600), so a host restart never repeats one and a snoozed reminder
// (a new due) is sent again at its new time.

/** Hashes kept; the oldest drop first (far more than the reminders due within the 24 h lookback). */
const KEPT = 500;

export const remindedFile = () => join(appDir(), "telegram", "reminded.json");

export interface Reminded {
  seen(key: string): boolean;
  /** Records `key` as sent; a failed write is logged and the in-memory record still applies. */
  add(key: string): void;
}

/** The sent set over the file; an unreadable file starts empty (logged). */
export function createReminded(log: (line: string) => void, path = remindedFile()): Reminded {
  let sent: string[] = [];
  try {
    if (existsSync(path)) {
      const j = JSON.parse(readFileSync(path, "utf8")) as { sent?: unknown };
      sent = Array.isArray(j?.sent) ? j.sent.filter((s): s is string => typeof s === "string") : [];
    }
  } catch (err) {
    log(`telegram: sent reminders reset, ${path} unreadable: ${(err as Error).message}`);
  }
  const save = () => {
    assertTestWriteSafe(path);
    const tmp = `${path}.${process.pid}.tmp`;
    try {
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
      chmodSync(dirname(path), 0o700);
      writeFileSync(tmp, `${JSON.stringify({ sent })}\n`, { mode: 0o600 });
      renameSync(tmp, path);
    } catch (err) {
      rmSync(tmp, { force: true });
      log(`telegram: sent reminders not saved to ${path}: ${(err as Error).message}`);
    }
  };
  return {
    seen: (key) => sent.includes(sentHash(key)),
    add(key) {
      sent = [...sent.filter((s) => s !== sentHash(key)), sentHash(key)].slice(-KEPT);
      save();
    },
  };
}
