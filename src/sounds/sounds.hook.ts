import { readStdin } from "../commands/hook.stdin.ts";
import { type CatalogOpts, resolveSound } from "./sounds.catalog.ts";
import { logSoundHook } from "./sounds.log.ts";
import { readSoundSettingsSync, soundFor } from "./sounds.config.ts";
import { decideSound, type SoundHookInput } from "./sounds.decide.ts";
import { ownerAsleep } from "./sounds.sleep.ts";
import { playDetached } from "./sounds.play.ts";

// `claude-manager hook sound <confirm|stop>`: picks the sound for this call and starts the player, then leaves.
// Fast path: no sqlite, no host socket. It prints nothing and always returns 0; a failure is one line in logs/hook-sound.log.

export interface SoundHookDeps extends CatalogOpts {
  stdin?: () => Promise<string>;
  play?: (file: string, volume: number) => void;
  env?: Record<string, string | undefined>;
  now?: number;
  /** Where the one-line failure notice goes (default: the sound log in the app dir, else stderr). */
  warn?: (line: string) => void;
}

const KINDS = ["confirm", "stop"] as const;
type Kind = (typeof KINDS)[number];
const isKind = (v: string | undefined): v is Kind => KINDS.includes(v as Kind);

export async function runSoundHook(args: string[], deps: SoundHookDeps = {}): Promise<number> {
  const warn = deps.warn ?? ((line: string) => void (logSoundHook(line) || process.stderr.write(`${line}\n`)));
  try {
    const kind = args[0];
    if (!isKind(kind)) throw new Error(`expected "confirm" or "stop", got "${String(kind).slice(0, 20)}"`);
    const raw = await (deps.stdin ?? readStdin)();
    const settings = readSoundSettingsSync();
    const { confirm, turn_end, all_done } = settings.events; // `message` is the host's to play, never a hook's
    if ([confirm, turn_end, all_done].every((id) => id === null)) return 0; // every hook sound is off: nothing more to do
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new TypeError("stdin is not a JSON object");
    const event = decideSound(kind, parsed as SoundHookInput, deps.env ?? process.env, deps.now);
    if (event === "confirm" && ownerAsleep(parsed as SoundHookInput, deps.env ?? process.env)) return 0; // asleep: approvals are automatic
    const id = event && soundFor(settings.events, event);
    if (!id) return 0;
    const file = resolveSound(id, deps);
    if (!file) throw new Error(`sound "${id}" for ${event} is not available (file missing)`);
    if (deps.play) deps.play(file, settings.volume);
    else if (!playDetached(file, settings.volume, { platform: deps.platform, onError: (err) => warn(`claude-manager hook sound: ${err.message}`) })) throw new Error("no sound player found");
  } catch (err) {
    // Name only for a parse error: its message can quote the input.
    const why = err instanceof SyntaxError ? "stdin is not JSON" : (err as Error).message;
    warn(`claude-manager hook sound: ${why}; continuing normally`);
  }
  return 0;
}
