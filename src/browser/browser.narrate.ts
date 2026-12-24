import { hostCall } from "../host/host.client.ts";
import { HOST_SESSION_ENV } from "../host/host.owned.ts";
import type { HostCall } from "../host/host.types.ts";
import type { RepliesState } from "../voice/voice.types.ts";
import type { StoredSession } from "./browser.registry.ts";

// T-857: one short spoken line per browser step, to the owner's voice channel, only while voice replies are on for the
// manager that runs the command. It reuses the host's `voice.speak` (its own gap and 15-minute rule still apply) and
// stays at most one line per NARRATE_GAP_MS per session, counted in the session file (each CLI call is its own process).
// Only a browser the owner follows is narrated: one they started or took over in the live view, or a step they asked for
// through browser_page. A helper shares the manager's env, so a session an agent opened is silent for both.

/** At most one narration line per session this often. */
export const NARRATE_GAP_MS = 3000;

const WORDS: Record<string, string> = {
  click: "Saya klik", dblclick: "Saya klik dua kali", fill: "Saya isi", type: "Saya ketik di", hover: "Saya arahkan ke",
  check: "Saya centang", uncheck: "Saya hapus centang", select: "Saya pilih di",
};

/** "Saya klik Sign in"; null for a verb with no line. */
export function narrationLine(verb: string, name: string): string | null {
  const w = WORDS[verb];
  return w ? `${w} ${name || "elemen ini"}`.trim() : null;
}

/** Takes the narration slot (under the session lock): true at most once per NARRATE_GAP_MS, never when nobody follows. */
export function claimNarration(s: StoredSession, now: number, ownerAsked = false): boolean {
  // `controlBy` starts with "dashboard:" only once the owner has opened the session or used Take over on it.
  if (!ownerAsked && s.startedBy !== "owner" && !s.controlBy?.startsWith("dashboard:")) return false;
  if (s.narratedAt != null && now - s.narratedAt < NARRATE_GAP_MS) return false;
  s.narratedAt = now;
  return true;
}

export interface NarrateDeps {
  call: (req: HostCall) => Promise<unknown>;
  env: Record<string, string | undefined>;
  warn: (line: string) => void;
}
const realNarrate: NarrateDeps = { call: (req) => hostCall(req), env: process.env, warn: (l) => console.warn(l) };

/** Speaks `line` when this command runs inside a host manager whose voice replies are on; never throws. */
export async function narrate(line: string, d: NarrateDeps = realNarrate): Promise<void> {
  const managerId = d.env[HOST_SESSION_ENV];
  if (!managerId) return;
  try {
    const state = (await d.call({ verb: "voice.replies", args: { managerId } })) as RepliesState | null;
    if (state?.web[managerId]?.on !== true) return;
    // webOnly: the host drops it when his voice would go to Telegram, where each step would be a paid voice note.
    await d.call({ verb: "voice.speak", args: { managerId, text: line, webOnly: true } });
  } catch (err) {
    d.warn(`browser: the step was not spoken (voice.speak for ${managerId}): ${(err as Error).message}`);
  }
}
