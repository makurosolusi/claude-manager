import type { Database } from "bun:sqlite";
import { chatPage } from "../people/people.store.ts";
import { PAGE_MAX, type MessageView } from "../people/people.types.ts";

// A people chat as a plain text file for the owner (GET /api/people-chat/:device/export), oldest message first, in this computer's time.

/** Everything an editor may show as a new line, the Unicode line and paragraph separators included. */
const LINE_BREAK = /\r\n|[\n\r\v\f\x85\p{Zl}\p{Zp}]/u;
const DAY_CHARS = "2026-12-22".length;
/** "2026-12-22 14:05" */
const timeOf = (at: number): string => new Date(at).toLocaleString("sv-SE", { dateStyle: "short", timeStyle: "short" });
export const dayOf = (at: number): string => timeOf(at).slice(0, DAY_CHARS);

/** One message; its further lines are indented, so no text can pass for a message of someone else. */
function entry(m: MessageView, name: string): string {
  const text = m.kind === "deleted" ? "(deleted)" : m.kind === "unknown" ? "(this needs a newer claude-manager)" : m.text;
  const lines = text ? text.split(LINE_BREAK) : [];
  if (m.file) lines.push(`File: ${m.file.name}`);
  return `[${timeOf(m.at)}] ${m.mine ? "You" : name}: ${lines.join("\n    ")}`;
}

export function chatAsText(db: Database, device: string, name: string, now: number): string {
  const pages: string[] = [];
  db.transaction(() => { // one state of the chat, also while a message arrives
    for (let before: number | undefined, more = true; more; ) {
      const page = chatPage(db, device, { before, limit: PAGE_MAX });
      if (page.messages.length) pages.unshift(page.messages.map((m) => entry(m, name)).join("\n"));
      before = page.messages[0]?.seq;
      more = page.more;
    }
  })();
  return `${[`Chat with ${name}`, `Saved ${timeOf(now)}`, "Anyone who opens this file can read the chat.", "", ...pages].join("\n")}\n`;
}
