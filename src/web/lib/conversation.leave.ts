import { getJson } from "@/lib/api.client.ts";
import { CONFIG_PATH, type ConfigView } from "@/lib/settings.client.ts";

// Settings › Voice › End conversation when I leave the tab (speech.endOnLeave, T-913). Off by default: a hidden tab keeps the reply
// playing and the mic listening (Chrome keeps a running AudioContext and a live mic going in a background tab). On: hiding the tab ends it.

export const LEAVE_KEY = "speech.endOnLeave";

/** The setting from config rows: off unless saved true. */
export const endOnLeaveOf = (rows: readonly { key: string; value: unknown }[]): boolean => rows.find((r) => r.key === LEAVE_KEY)?.value === true;

const TTL_MS = 10_000;
let cached: { at: number; on: boolean } | null = null;
/** Forget the answer (a test starts, or the switch was just changed). */
export const resetEndOnLeave = (): void => { cached = null; };

/** The saved switch; off when it can't be read (keeping the conversation is the safe side). */
export async function loadEndOnLeave(now: number = Date.now()): Promise<boolean> {
  if (cached && now - cached.at < TTL_MS) return cached.on;
  try {
    cached = { at: now, on: endOnLeaveOf((await getJson<ConfigView>(CONFIG_PATH)).settings) };
  } catch (err) {
    console.warn(`conversation: the end-on-leave setting could not be read, using off: ${err instanceof Error ? err.message : String(err)}`);
    cached = { at: now - TTL_MS + 1000, on: false }; // asked again in a second
  }
  return cached.on;
}
