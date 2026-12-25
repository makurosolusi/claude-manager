import { CliError } from "../cli.error.ts";
import { addSoundFile } from "../sounds/sounds.catalog.ts";
import { adoptLegacy } from "../sounds/sounds.legacy.ts";
import { previewSound, type PreviewOpts } from "../sounds/sounds.preview.ts";
import { setEventSound, setVolume } from "../sounds/sounds.store.ts";
import { isSoundEvent, SOUND_EVENTS, SOUND_VOLUME_RANGE } from "../sounds/sounds.types.ts";
import { soundsView } from "../sounds/sounds.view.ts";
import type { Command } from "./command.types.ts";

const USAGE = `Usage: claude-manager sounds [subcommand]

Notification sounds, played on this computer.
Events: confirm (Claude asks for permission), request (a message needs your yes or no in Inbox),
message (any other message for a manager; softer when nothing is asked of you), chat (a private chat message),
report (a report appears: a turn closes with a text; not while you sleep or in quiet hours),
turn_end (a turn ends while workers still run),
all_done (a turn ends and no worker is left running; with none set it plays the turn_end sound),
browser_open (an agent opened a browser, or one with a known starter was detected; not while you sleep).
One sound per turn end: all_done if it has its own sound and no worker runs, else report, else turn_end.
On a desktop confirm and request start with app:needs-you, message and report with app:message, chat with app:chat and
browser_open with a system sound; turn_end and all_done start off. A turn_end sound you picked before the
report sound existed is used for reports too, until you pick one.

  sounds                         The sound of each event, the volume
  sounds list                    Sounds you can pick (claude-manager's, the system's and your own)
  sounds set <event> <sound|off>
                                 Pick a sound id from "sounds list", or off
  sounds volume <0-1>            Volume of every sound
  sounds test <event|sound>      Play an event's sound, or any sound id, now
  sounds add <file>              Copy a sound (mp3, wav, aiff, m4a; up to 5 MB) into your sounds and print its id
  sounds adopt                   Move your own afplay/paplay/aplay hooks for Notification and Stop into these settings

Your own sounds live in ~/.claude-manager/sounds/. Run "claude-manager install" once so the hooks exist.`;

const EXIT_USAGE = 2;
const usage = (why: string) => new CliError(`${why}\n${USAGE}`, EXIT_USAGE);
export interface SoundsDeps extends PreviewOpts { out?: (text: string) => void }

/** Runs `claude-manager sounds ...`; returns the exit code. */
export async function runSounds(args: string[], deps: SoundsDeps = {}): Promise<number> {
  const out = deps.out ?? ((t: string) => void console.log(t));
  const [sub, ...rest] = args;
  if (sub === undefined) {
    const v = await soundsView(deps);
    out([...SOUND_EVENTS.map((e) => `${e.padEnd(9)} ${v.events[e] ?? (e === "all_done" && v.events.turn_end ? "off (plays the turn_end sound)" : "off")}`), `volume    ${v.volume}`].join("\n"));
    if (v.legacy.length) out(`\nYour own hooks also play sounds (${v.legacy.map((l) => `${l.event}: ${l.file}`).join(", ")}), so a sound can play twice. Run: claude-manager sounds adopt`);
    return 0;
  }
  if (sub === "list") {
    const { available } = await soundsView(deps);
    out(available.length ? available.map((s) => `${s.id.padEnd(30)} ${s.kind}`).join("\n") : "no sounds found");
    return 0;
  }
  if (sub === "set") {
    const [event, sound, ...extra] = rest;
    if (!isSoundEvent(event) || !sound || extra.length) throw usage(`sounds set: expected <${SOUND_EVENTS.join("|")}> <sound|off>`);
    await setEventSound(event, sound === "off" ? null : sound, deps);
    out(`${event}: ${sound}`);
    return 0;
  }
  if (sub === "volume") {
    const raw = rest[0];
    const n = raw !== undefined && raw.trim() !== "" ? Number(raw) : NaN;
    if (rest.length !== 1 || !Number.isFinite(n)) throw usage(`sounds volume: expected a number from ${SOUND_VOLUME_RANGE[0]} to ${SOUND_VOLUME_RANGE[1]}`);
    await setVolume(n);
    out(`volume: ${n}`);
    return 0;
  }
  if (sub === "test") {
    const [what, ...extra] = rest;
    if (!what || extra.length) throw usage("sounds test: expected an event or a sound id");
    const { id } = await previewSound(isSoundEvent(what) ? { event: what } : { sound: what }, deps);
    out(`played ${id}`);
    return 0;
  }
  if (sub === "add") {
    if (rest.length !== 1) throw usage("sounds add: expected one file");
    out(addSoundFile(rest[0]!));
    return 0;
  }
  if (sub === "adopt") {
    const r = await adoptLegacy(deps);
    if (!r.adopted.length && !r.skipped.length) out("no hand-written sound hooks found");
    for (const a of r.adopted) out(`adopted ${a.file} as ${a.id} (${a.event} hook removed)`);
    for (const s of r.skipped) out(`kept ${s.file}: ${s.reason}`);
    if (r.backup) out(`settings.json backed up to ${r.backup}`);
    return 0;
  }
  throw usage(`unknown sounds subcommand "${sub}"`);
}

export const soundsCommand: Command = {
  name: "sounds",
  summary: "Choose notification sounds for messages, confirmations and turn ends",
  usage: USAGE,
  run: (args) => runSounds(args),
};
