import { extname } from "node:path";
import { windowsPowerShellEnv } from "../machine/powershell.env.ts";

// Players. The hook starts one detached and leaves at once; nothing here waits for the sound to end or reads its output.

export interface PlayerOpts {
  platform?: NodeJS.Platform;
  /** Program lookup (default Bun.which); injectable so tests need no real player. */
  which?: (program: string) => string | null;
}

/** Formats the volume with a dot decimal separator whatever the locale. */
const ratio = (v: number) => v.toFixed(2);
const PERCENT = 100;
/** paplay's linear scale: 65536 is full volume. */
const PAPLAY_FULL = 65_536;
/** How long the Windows player waits for a file's length before it gives up (100 ms steps), and the longest it keeps playing. */
const WIN_LENGTH_WAIT_STEPS = 50;
const WIN_MAX_PLAY_MS = 30_000;
const WIN_TAIL_MS = 200;

/** The player reads the file from this variable, so no path is ever pasted into a script. */
export const SOUND_FILE_ENV = "CLAUDE_MANAGER_SOUND_FILE";

/**
 * PowerShell source that plays the file named by SOUND_FILE_ENV through WPF's MediaPlayer (mp3, wav and more) and ends
 * when it has played. It builds a file: URI by hand because `[Uri]'C:\a#b.mp3'` reads `#` as a fragment and `%` as an escape.
 */
function windowsScript(volume: number): string {
  return [
    "Add-Type -AssemblyName PresentationCore",
    "$p = New-Object System.Windows.Media.MediaPlayer",
    `$p.Volume = ${ratio(volume)}`,
    `$f = $env:${SOUND_FILE_ENV}`,
    "$u = [Uri]('file:///' + $f.Replace('%', '%25').Replace('#', '%23').Replace('?', '%3F').Replace('\\', '/'))",
    "$p.Open($u)",
    "$p.Play()",
    `$n = 0; while (-not $p.NaturalDuration.HasTimeSpan -and $n -lt ${WIN_LENGTH_WAIT_STEPS}) { Start-Sleep -Milliseconds 100; $n++ }`,
    `if ($p.NaturalDuration.HasTimeSpan) { Start-Sleep -Milliseconds ([Math]::Min([int]$p.NaturalDuration.TimeSpan.TotalMilliseconds + ${WIN_TAIL_MS}, ${WIN_MAX_PLAY_MS})) }`,
  ].join("; ");
}

/** Formats paplay and pw-play read (libsndfile); mp3 and m4a need ffplay. aplay reads wav only. */
const LIBSNDFILE = [".wav", ".aiff", ".aif", ".oga", ".ogg"];

/** The command that plays `file` at `volume` (0 to 1) on this platform, or null when no player is found. */
export function playerArgv(file: string, volume: number, o: PlayerOpts = {}): string[] | null {
  const platform = o.platform ?? process.platform;
  const which = o.which ?? Bun.which;
  if (platform === "darwin") return ["afplay", "-v", ratio(volume), file];
  if (platform === "win32") return ["powershell.exe", "-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", windowsScript(volume)];
  const ext = extname(file).toLowerCase();
  const sndfile = LIBSNDFILE.includes(ext);
  const candidates: [string, string[]][] = [
    ...(sndfile ? [["paplay", [`--volume=${Math.round(volume * PAPLAY_FULL)}`, file]], ["pw-play", [`--volume=${ratio(volume)}`, file]]] as [string, string[]][] : []),
    ...(ext === ".wav" ? [["aplay", ["-q", file]]] as [string, string[]][] : []),
    ["ffplay", ["-nodisp", "-autoexit", "-loglevel", "quiet", "-volume", String(Math.round(volume * PERCENT)), file]],
  ];
  const hit = candidates.find(([program]) => which(program));
  return hit ? [hit[0], ...hit[1]] : null;
}

/** Starts the player detached, with no window and no output, and lets this process leave; false when there is no player. `onError` hears a program that fails to start. */
export function playDetached(file: string, volume: number, o: PlayerOpts & { onError?: (err: Error) => void } = {}): boolean {
  const argv = playerArgv(file, volume, o);
  if (!argv) return false;
  try {
    Bun.spawn(argv, { detached: true, env: { ...windowsPowerShellEnv(), [SOUND_FILE_ENV]: file }, stdin: "ignore", stdout: "ignore", stderr: "ignore", windowsHide: true }).unref();
  } catch (err) {
    o.onError?.(new Error(`start ${argv[0]}: ${(err as Error).message}`, { cause: err }));
  }
  return true;
}
