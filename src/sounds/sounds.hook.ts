import { readStdin } from "../commands/hook.stdin.ts";
import { inQuietHours } from "../telegram/telegram.config.ts";
import { type CatalogOpts, resolveSound } from "./sounds.catalog.ts";
import { logSoundHook } from "./sounds.log.ts";
import { readSoundSettingsSync, soundFor, type SoundSettings } from "./sounds.config.ts";
import { decideSound, type SoundHookInput } from "./sounds.decide.ts";
import type { SoundEvent } from "./sounds.types.ts";
import { ownerAsleep } from "./sounds.sleep.ts";
import { playDetached } from "./sounds.play.ts";

// `claude-manager hook sound <confirm|stop>`: picks the sound for this call and starts the player, then leaves.
// Fast path: no sqlite. The player starts first; then the host is told (capped, never started), so open dashboard pages ring too.
// It prints nothing and always returns 0; a failure is one line in logs/hook-sound.log.

export interface SoundHookDeps extends CatalogOpts {
  stdin?: () => Promise<string>;
  play?: (file: string, volume: number) => void;
  /** Player lookup for the default `play` (default Bun.which). */
  which?: (program: string) => string | null;
  /** Tells a running host that `event` rang (default: the `sound.rang` verb). A rejection is ignored. */
  tell?: (event: SoundEvent) => Promise<unknown>;
  env?: Record<string, string | undefined>;
  now?: number;
  /** Where the one-line failure notice goes (default: the sound log in the app dir, else stderr). */
  warn?: (line: string) => void;
}

const KINDS = ["confirm", "stop"] as const;
type Kind = (typeof KINDS)[number];
const isKind = (v: string | undefined): v is Kind => KINDS.includes(v as Kind);
/** The most a hook waits for the host to take the news. */
export const TELL_HOST_MS = 300;

/** Never starts a host: `hostCall` only connects to one that is there. */
async function tellHost(event: SoundEvent): Promise<void> {
  const { hostCall } = await import("../host/host.client.ts");
  await hostCall({ verb: "sound.rang", args: { event } }, { timeoutMs: TELL_HOST_MS, gapRetry: false });
}

/** Whether this turn end rings as a report: it closed with a text, `report` has a sound and the owner is not away for the night. */
function isReport(input: SoundHookInput, settings: SoundSettings, env: Record<string, string | undefined>, now: Date, warn: (line: string) => void): boolean {
  const text = input.last_assistant_message;
  if (typeof text !== "string" || !text.trim() || !settings.events.report || inQuietHours(settings, now)) return false;
  try {
    return !ownerAsleep(input, env, now);
  } catch (err) {
    warn(`claude-manager hook sound: sleep state unreadable, treated as awake: ${(err as Error).message}`);
    return true;
  }
}

export async function runSoundHook(args: string[], deps: SoundHookDeps = {}): Promise<number> {
  const warn = deps.warn ?? ((line: string) => void (logSoundHook(line) || process.stderr.write(`${line}\n`)));
  try {
    const kind = args[0];
    if (!isKind(kind)) throw new Error(`expected "confirm" or "stop", got "${String(kind).slice(0, 20)}"`);
    const raw = await (deps.stdin ?? readStdin)();
    const settings = readSoundSettingsSync();
    const { confirm, report, turn_end, all_done } = settings.events; // messages are the host's to play, never a hook's
    if ([confirm, report, turn_end, all_done].every((id) => id === null)) return 0; // every hook sound is off: nothing more to do
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new TypeError("stdin is not a JSON object");
    const decided = decideSound(kind, parsed as SoundHookInput, deps.env ?? process.env, deps.now);
    if (decided === "confirm" && ownerAsleep(parsed as SoundHookInput, deps.env ?? process.env)) return 0; // asleep: approvals are automatic
    // One sound per moment: "all done" with its own sound wins over the report.
    const turnEnds = decided === "turn_end" || (decided === "all_done" && all_done === null);
    const event = turnEnds && isReport(parsed as SoundHookInput, settings, deps.env ?? process.env, new Date(deps.now ?? Date.now()), warn) ? "report" : decided;
    const id = event && soundFor(settings.events, event);
    if (!id) return 0;
    const file = resolveSound(id, deps);
    if (!file) throw new Error(`sound "${id}" for ${event} is not available (file missing)`);
    let played = true;
    if (deps.play) deps.play(file, settings.volume);
    else played = playDetached(file, settings.volume, { platform: deps.platform, which: deps.which, onError: (err) => warn(`claude-manager hook sound: ${err.message}`) });
    // Silent by design: no host, one without the verb, or a slow one only means the pages stay quiet this time.
    await (deps.tell ?? tellHost)(event).catch(() => undefined);
    if (!played) throw new Error("no sound player found"); // the pages were told: they may be the only speaker
  } catch (err) {
    // Name only for a parse error: its message can quote the input.
    const why = err instanceof SyntaxError ? "stdin is not JSON" : (err as Error).message;
    warn(`claude-manager hook sound: ${why}; continuing normally`);
  }
  return 0;
}
