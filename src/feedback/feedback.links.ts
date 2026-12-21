import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { feedbackDir } from "./feedback.types.ts";

// Which manager the owner asked about which report, so the Feedback tab can show the fix. Only ids and a message uuid; no report text.

/** Links kept; the newest win. */
const LINKS_MAX = 500;
const linksPath = () => join(feedbackDir(), "links.json");

export interface AskLink { managerId: string; uuid: string; at: number }

/** The recorded asks by report id. A missing or broken file reads as none. */
export function readAsks(): Record<number, AskLink> {
  try {
    const raw = JSON.parse(readFileSync(linksPath(), "utf8")) as Record<string, Partial<AskLink>>;
    const out: Record<number, AskLink> = {};
    for (const [id, l] of Object.entries(raw)) {
      if (Number.isInteger(Number(id)) && typeof l?.managerId === "string" && typeof l.uuid === "string" && typeof l.at === "number") out[Number(id)] = { managerId: l.managerId, uuid: l.uuid, at: l.at };
    }
    return out;
  } catch {
    return {}; // first use, or a file someone edited: the links are a convenience, never an error
  }
}

/** Remembers that report `id` was sent to `managerId` as message `uuid`; asking again replaces the link. Atomic, mode 0600. */
export function recordAsk(id: number, managerId: string, uuid: string, now = Date.now()): void {
  const all = { ...readAsks(), [id]: { managerId, uuid, at: now } };
  const kept = Object.entries(all).sort((a, b) => b[1].at - a[1].at).slice(0, LINKS_MAX);
  const path = linksPath();
  mkdirSync(feedbackDir(), { recursive: true, mode: 0o700 });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(Object.fromEntries(kept)), { mode: 0o600 });
  renameSync(tmp, path);
}
