import { readFileSync } from "node:fs";
import { writeSecretFile } from "../claude/connection.file.ts";
import type { ReplyMode } from "./voice.types.ts";

// The conversations with voice replies on, as saved on disk (`<appDir>/voice/replies.json`).

const modeOf = (v: unknown): ReplyMode | null => {
  const m = v as Partial<ReplyMode> | null;
  return m && m.on === true && typeof m.at === "number" && (m.by === "owner" || m.by === "manager") ? { on: true, at: m.at, by: m.by } : null;
};

/** The conversations of the saved file with voice replies on; none when there is no file yet. Throws when it can't be read. */
export function savedModes(file: string): [string, ReplyMode][] {
  let raw: { version?: unknown; web?: Record<string, unknown> }; // an older file's `telegram` is ignored
  try {
    raw = JSON.parse(readFileSync(file, "utf8"));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw new Error(`${file} unreadable: ${(err as Error).message}`, { cause: err });
  }
  return raw.version === 1 ? Object.entries(raw.web ?? {}).flatMap(([id, v]) => (modeOf(v) ? [[id, modeOf(v)!] as [string, ReplyMode]] : [])) : [];
}
export const saveModes = (file: string, web: ReadonlyMap<string, ReplyMode>): void => writeSecretFile(file, JSON.stringify({ version: 1, web: Object.fromEntries(web) }));
/** Whether any conversation has voice replies on, by the saved file. */
export const anyRepliesOn = (file: string): boolean => savedModes(file).length > 0;
