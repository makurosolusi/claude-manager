import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { appDir, assertTestWriteSafe } from "../app.paths.ts";
import { validBeatId } from "../policy/heartbeat.ts";
import type { Card } from "./board.types.ts";

// The last closing card of a manager: `<appDir>/board/<id>/card.json` (dir 0700, file 0600), the previous card of the next one.

const cardPath = (managerId: string): string => {
  if (!validBeatId(managerId)) throw new Error(`board: invalid manager id ${JSON.stringify(String(managerId).slice(0, 100))}`);
  return join(appDir(), "board", managerId, "card.json");
};

/** The saved card, or null when there is none or the file is torn. Other read errors throw with the path. */
export function readCard(managerId: string): Card | null {
  const path = cardPath(managerId);
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw new Error(`read board card ${path}: ${(err as Error).message}`, { cause: err });
  }
  try {
    return JSON.parse(text) as Card;
  } catch {
    return null; // torn by a concurrent write: the next close rewrites it
  }
}

/** Saves the card atomically (temp file + rename). Throws with the path. */
export function saveCard(managerId: string, card: Card): void {
  const path = cardPath(managerId);
  assertTestWriteSafe(path);
  const tmp = `${path}.${process.pid}.tmp`;
  try {
    mkdirSync(join(path, ".."), { recursive: true, mode: 0o700 });
    writeFileSync(tmp, JSON.stringify(card), { mode: 0o600 });
    renameSync(tmp, path);
  } catch (err) {
    throw new Error(`write board card ${path}: ${(err as Error).message}`, { cause: err });
  }
}
