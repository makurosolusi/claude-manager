import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, extname, join } from "node:path";
import { appDir } from "../app.paths.ts";
import { CliError } from "../cli.error.ts";
import { APP_SOUND_NAMES, APP_SOUNDS, appSoundWav, isAppSound, type AppSoundName } from "./sounds.synth.ts";
import { CUSTOM_SOUND_EXTS, MAX_SOUND_BYTES, SOUND_ID_RE, SYSTEM_SOUND_EXTS, type SoundInfo } from "./sounds.types.ts";

// Where sounds come from: claude-manager's own (sounds.synth.ts), the operating system's folder, and the owner's `~/.claude-manager/sounds/`.

const MACOS_SOUNDS = "/System/Library/Sounds";
const LINUX_SOUNDS = "/usr/share/sounds/freedesktop/stereo";
const MAX_NAME_CHARS = 100;
const WINDOWS_ROOT_DEFAULT = "C:\\Windows"; // only when neither SystemRoot nor windir is set

export interface CatalogOpts {
  platform?: NodeJS.Platform;
  /** Replaces the system sound folder (tests; never the real one). */
  systemDir?: string;
  env?: Record<string, string | undefined>;
}

export const soundsDir = () => join(appDir(), "sounds");

/** The folder of the platform's own sounds. */
export function systemSoundsDir(o: CatalogOpts = {}): string {
  if (o.systemDir) return o.systemDir;
  const platform = o.platform ?? process.platform;
  if (platform === "darwin") return MACOS_SOUNDS;
  if (platform === "win32") {
    const env = o.env ?? process.env;
    return join(env.SystemRoot ?? env.windir ?? WINDOWS_ROOT_DEFAULT, "Media");
  }
  return LINUX_SOUNDS;
}

const hasExt = (file: string, exts: readonly string[]) => exts.includes(extname(file).toLowerCase());

function listDir(dir: string, exts: readonly string[]): string[] {
  try {
    return readdirSync(dir).filter((f) => !f.startsWith(".") && hasExt(f, exts)).sort((a, b) => a.localeCompare(b));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw new Error(`list sounds in ${dir}: ${(err as Error).message}`, { cause: err });
  }
}

const stem = (file: string) => basename(file, extname(file));

/**
 * The file of an app sound. Players need a file and the compiled program holds none, so it is written on first use, and again when it
 * is not what this version makes. It never waits next to the owner's own sounds, where it would be listed as one.
 */
function appSoundFile(name: AppSoundName): string {
  const dir = join(appDir(), "app-sounds");
  const path = join(dir, `${name}.wav`);
  const wav = appSoundWav(name);
  const temp = `${path}.${process.pid}.tmp`;
  try {
    if (existsSync(path) && Buffer.compare(readFileSync(path), wav) === 0) return path;
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeFileSync(temp, wav, { mode: 0o600 });
    renameSync(temp, path); // a player reading the old file meanwhile never gets half of the new one
    return path;
  } catch (err) {
    rmSync(temp, { force: true });
    throw new Error(`write app sound ${path}: ${(err as Error).message}`, { cause: err });
  }
}

/** Every sound the owner can pick: claude-manager's own, the system ones, then the custom ones. */
export function listSounds(o: CatalogOpts = {}): SoundInfo[] {
  const app = APP_SOUND_NAMES.map((n): SoundInfo => ({ id: `app:${n}`, label: APP_SOUNDS[n].label, kind: "app" }));
  const system = listDir(systemSoundsDir(o), SYSTEM_SOUND_EXTS).map((f): SoundInfo => ({ id: `system:${stem(f)}`, label: stem(f), kind: "system" }));
  const custom = listDir(soundsDir(), CUSTOM_SOUND_EXTS).map((f): SoundInfo => ({ id: `custom:${f}`, label: f, kind: "custom" }));
  return [...app, ...system, ...custom];
}

/** The file a sound id names, or null when the id is malformed or its file is gone. */
export function resolveSound(id: string, o: CatalogOpts = {}): string | null {
  if (!SOUND_ID_RE.test(id)) return null;
  const [kind, name] = [id.slice(0, id.indexOf(":")), id.slice(id.indexOf(":") + 1)];
  if (kind === "app") return isAppSound(name) ? appSoundFile(name) : null;
  if (kind === "custom") {
    const path = join(soundsDir(), name);
    return hasExt(name, CUSTOM_SOUND_EXTS) && existsSync(path) ? path : null;
  }
  const dir = systemSoundsDir(o);
  const file = listDir(dir, SYSTEM_SOUND_EXTS).find((f) => stem(f) === name);
  return file ? join(dir, file) : null;
}

/** A file name safe to keep in the sounds folder: base name only, letters and digits of any script, and the extension kept when the name is cut. */
function cleanSoundName(raw: string): string {
  const name = (raw.split(/[\\/]/).pop() ?? "").replace(/[^\p{L}\p{N}_ .()+-]/gu, "_").replace(/^[.\s]+/, "").trim();
  const ext = extname(name);
  return name.length <= MAX_NAME_CHARS ? name : `${name.slice(0, MAX_NAME_CHARS - ext.length)}${ext}`;
}

/** Keeps `bytes` as a custom sound named after `rawName` (a number is added before the extension when another sound has that name); returns its id. */
export function saveSound(rawName: string, bytes: Uint8Array): string {
  const name = cleanSoundName(rawName);
  const ext = extname(name).toLowerCase();
  if (!name || !(CUSTOM_SOUND_EXTS as readonly string[]).includes(ext)) throw new CliError(`sound "${rawName.slice(0, 100)}": use ${CUSTOM_SOUND_EXTS.join(", ")}`);
  if (bytes.byteLength === 0) throw new CliError(`sound "${name}": the file is empty`);
  if (bytes.byteLength > MAX_SOUND_BYTES) throw new CliError(`sound "${name}": over ${MAX_SOUND_BYTES / (1024 * 1024)} MB`);
  const dir = soundsDir();
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const base = basename(name, ext);
  for (let n = 1; n < 1000; n++) {
    const file = n === 1 ? name : `${base}-${n}${ext}`;
    const path = join(dir, file);
    try {
      writeFileSync(path, bytes, { mode: 0o600, flag: "wx" }); // never replaces a file, even one made a moment ago
      return `custom:${file}`;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw new Error(`save sound ${path}: ${(err as Error).message}`, { cause: err });
    }
    if (Buffer.compare(readFileSync(path), Buffer.from(bytes)) === 0) return `custom:${file}`; // the same sound again
  }
  throw new CliError(`sound "${name}": too many sounds with this name`);
}

/** Copies a file the owner names into the sounds folder; returns its id. */
export function addSoundFile(path: string): string {
  let size: number;
  try {
    const st = statSync(path);
    if (!st.isFile()) throw new CliError(`sound ${path}: it is not a file`);
    size = st.size;
  } catch (err) {
    if (err instanceof CliError) throw err;
    throw new CliError(`sound ${path}: cannot read it (${(err as NodeJS.ErrnoException).code ?? (err as Error).message})`, 1, "not_found");
  }
  if (size > MAX_SOUND_BYTES) throw new CliError(`sound ${path}: over ${MAX_SOUND_BYTES / (1024 * 1024)} MB`);
  return saveSound(basename(path), readFileSync(path));
}

