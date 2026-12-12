import { readFileSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { appDir } from "../app.paths.ts";
import { readRole } from "../nodes/nodes.role.ts";
import { writeSecretFile } from "./connection.file.ts";
import type { ConnSwitchEvent } from "./connections.types.ts";

// Failover history, `<appDir>/claude-connection.history.jsonl`: one ConnSwitchEvent per line, appended by the host (and by
// an owner pick while the host is down), keeping the last HISTORY_MAX_LINES. Read for the owner's Connections card.

export const HISTORY_MAX_LINES = 500;
/** Default and largest `limit` for a read. */
export const HISTORY_DEFAULT_LIMIT = 50;

export const historyPath = (): string => join(appDir(), "claude-connection.history.jsonl");

/** The last `limit` events, newest first; a line that doesn't parse is skipped (a crash mid-append leaves half a line). */
export function readHistory(limit = HISTORY_DEFAULT_LIMIT): ConnSwitchEvent[] {
  let text: string;
  try {
    text = readFileSync(historyPath(), "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw new Error(`read ${historyPath()}: ${(err as Error).message}`, { cause: err });
  }
  const out: ConnSwitchEvent[] = [];
  const lines = text.split("\n");
  for (let i = lines.length - 1; i >= 0 && out.length < limit; i--) {
    if (!lines[i]!.trim()) continue;
    try {
      out.push(JSON.parse(lines[i]!) as ConnSwitchEvent);
    } catch {
      continue; // a torn last line from a crashed append; the rest of the history still reads
    }
  }
  return out;
}

/** Appends one event to the history file (0600), keeping the last HISTORY_MAX_LINES lines. */
export function appendHistory(ev: ConnSwitchEvent, path = historyPath()): void {
  let lines: string[] = [];
  try {
    lines = readFileSync(path, "utf8").split("\n").filter((l) => l.trim());
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw new Error(`read ${path}: ${(err as Error).message}`, { cause: err });
  }
  lines.push(JSON.stringify(ev));
  writeSecretFile(path, `${lines.slice(-HISTORY_MAX_LINES).join("\n")}\n`);
}

/** The machine name a history line carries: the node name when this machine is a node, else the hostname. */
export const hostLabel = (): string => readRole()?.nodeName ?? hostname(); // readRole never throws (a broken file is null)
