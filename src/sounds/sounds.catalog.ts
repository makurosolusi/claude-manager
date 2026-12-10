import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, extname, join } from "node:path";
import { appDir } from "../app.paths.ts";
import { CliError } from "../cli.error.ts";
import { CUSTOM_SOUND_EXTS, MAX_SOUND_BYTES, SOUND_ID_RE, SYSTEM_SOUND_EXTS, type SoundInfo } from "./sounds.types.ts";

// Where sounds come from: the operating system's own folder, and the owner's `~/.claude-manager/sounds/`.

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

/** Every sound the owner can pick: the system ones, then the custom ones. */
export function listSounds(o: CatalogOpts = {}): SoundInfo[] {
  const system = listDir(systemSoundsDir(o), SYSTEM_SOUND_EXTS).map((f): SoundInfo => ({ id: `system:${stem(f)}`, label: stem(f), kind: "system" }));
  const custom = listDir(soundsDir(), CUSTOM_SOUND_EXTS).map((f): SoundInfo => ({ id: `custom:${f}`, label: f, kind: "custom" }));
  return [...system, ...custom];
}

/** The file a sound id names, or null when the id is malformed or its file is gone. */
export function resolveSound(id: string, o: CatalogOpts = {}): string | null {
  if (!SOUND_ID_RE.test(id)) return null;
  const [kind, name] = [id.slice(0, id.indexOf(":")), id.slice(id.indexOf(":") + 1)];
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

