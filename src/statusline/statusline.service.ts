import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { appDir, home } from "../app.paths.ts";
import { userSettingsPath } from "../claude/claude.paths.ts";
import { patchSettingsFile, StaleSettingsError } from "../claude/settings.write.ts";
import { backupSuffixFor, etagOf, readTextCapped, sameFile, writeTextAtomic } from "../claude/text.file.ts";
import { CliError } from "../cli.error.ts";
import { withConfigLock } from "../config/config.apply.ts";
import { loadConfig, saveConfig, type StatusLineMode } from "../config/config.store.ts";
import { wrapHook } from "../install/hook.command.form.ts";
import { type InstallRecord, type KeyRecord, loadManifest, type Manifest, saveManifest } from "../install/install.manifest.ts";
import { parseSettings } from "../install/install.target.ts";
import { setKey } from "../install/settings.merge.ts";
import { hookCommand, hookSource } from "../policy/policy.hook.ts";

// Turns the status line on and off in the user settings file, and only there. What was there before is recorded in the
// install manifest like every other key, so `off` and uninstall put it back.

const KEY = "statusLine";
const MAX_BYTES = 1024 * 1024;
const REFRESH_SECONDS = 10;
const NOT_INSTALLED = "claude-manager is not installed for this user. Run: claude-manager install";

/**
 * The word as the shell reads it back. Windows (statusline docs, "Windows configuration", checked 2026-12-05): the line
 * runs in Git Bash, or PowerShell without it, and has no exec form. Forward slashes (Git Bash eats backslashes) and the
 * home folder as `~` (both shells expand it) leave a bare word both read alike, even for a home with a space.
 */
function shellWord(word: string, platform: string): string {
  let w = word;
  if (platform === "win32") {
    w = w.replaceAll("\\", "/");
    const h = home().replaceAll("\\", "/");
    if (w.toLowerCase().startsWith(`${h.toLowerCase()}/`)) w = `~${w.slice(h.length)}`;
  }
  return /^~?[\w@%+:,./-]+$/.test(w) ? w : `'${w.replaceAll("'", "'\\''")}'`;
}

/**
 * The value written to `statusLine`. It names no style: the command reads that, so changing it needs no settings write.
 * Windows gets no env guard (a known gap). The setting takes only a shell string, run by Git Bash or else PowerShell,
 * and the hook's `cmd /d /s /v:off /c set BUN_OPTIONS=& … "<exe>" statusline` can't be one string for both: an
 * unquoted `&` ends the command in bash and is a parse error in PowerShell 5.1; single-quoting it works in both, but Git
 * Bash then rewrites `/d`, `/s` and `/c` into drive paths (MSYS path conversion) and escapes the inner `"` as `\"`,
 * which cmd can't read. The cost is small: the status line only prints and decides nothing, and a project that can set
 * BUN_OPTIONS in its settings can already run its own status line or hooks there.
 */
export function ownStatusLine(execPath?: string, platform: string = process.platform): Record<string, unknown> {
  const plain = hookCommand(execPath, false, ["statusline"]);
  const { command, args } = hookSource(execPath) === "binary" && platform !== "win32" ? wrapHook(plain.command, plain.args, platform) : plain;
  return { type: "command", command: [command, ...args].map((w) => shellWord(w, platform)).join(" "), refreshInterval: REFRESH_SECONDS };
}

const recordOf = (m: Manifest): InstallRecord | undefined => Object.values(m.installs).find((r) => r.scope === "user" && sameFile(r.settingsPath, userSettingsPath()));

/** The user settings file and what we recorded about it. `mode` is the owner's recorded choice (null = none yet). */
export interface StatusLineState {
  mode: StatusLineMode | null;
  state: "ours" | "yours" | "none";
  installed: boolean;
  etag: string;
  value: unknown;
  record: KeyRecord | undefined;
}

export async function statusLineState(): Promise<StatusLineState> {
  const path = userSettingsPath();
  const [text, manifest, config] = await Promise.all([readTextCapped(path, MAX_BYTES), loadManifest(), loadConfig()]);
  const rec = recordOf(manifest);
  const record = rec?.settings.keys[KEY];
  const value = parseSettings(text, path)[KEY];
  const state = value === undefined ? "none" : record && Bun.deepEquals(value, record.written) ? "ours" : "yours";
  return { mode: config.statusLine?.mode ?? null, state, installed: rec !== undefined, etag: etagOf(text), value, record };
}

const updateRecord = (next: KeyRecord | undefined) =>
  withConfigLock(async () => {
    const manifest = await loadManifest();
    const rec = recordOf(manifest);
    if (!rec) throw new CliError(NOT_INSTALLED, 1, "conflict");
    if (next) rec.settings.keys[KEY] = next;
    else delete rec.settings.keys[KEY];
    await saveManifest(manifest);
  });

const saveMode = (mode: StatusLineMode) => withConfigLock(async () => saveConfig({ ...(await loadConfig()), statusLine: { mode } }));

/** After `off` or an Undo the content can equal an older copy of the file: then its exact bytes come back. */
const restoreBytes = (path: string) =>
  withConfigLock(async () => {
    const dir = join(appDir(), "backups");
    const now = await readTextCapped(path, MAX_BYTES);
    if (now === undefined || !existsSync(dir)) return;
    const value = parseSettings(now, path);
    const suffix = `-${backupSuffixFor("settings", "user", path)}`;
    for (const name of readdirSync(dir).filter((f) => f.endsWith(suffix)).sort().reverse()) {
      const old = await Bun.file(join(dir, name)).text();
      if (!Bun.deepEquals(parseSettings(old, name), value)) continue;
      if (old !== now) await writeTextAtomic(path, old);
      return;
    }
  });

async function write(value: unknown, etag: string): Promise<void> {
  const path = userSettingsPath();
  const res = await patchSettingsFile(path, etag, (obj) => setKey(obj, KEY, value), { scope: "user" });
  if (res.changed) await restoreBytes(path);
}

/** Switches the style or turns it off. `etag` is the settings file's: 412 when it changed since the caller read it. */
export async function setStatusLine(mode: StatusLineMode, etag?: string, execPath?: string): Promise<void> {
  const before = await statusLineState();
  // An explicit off needs nothing installed: it is recorded so a later install or update leaves the line off.
  if (mode === "off" && !before.installed) return saveMode("off");
  if (!before.installed) throw new CliError(NOT_INSTALLED, 1, "conflict");
  if (etag !== undefined && etag !== before.etag) throw new StaleSettingsError(userSettingsPath());
  if (mode === "off") {
    // Only our line is taken out, and the one it replaced put back; a line that isn't ours stays.
    if (before.state === "ours") await write(before.record!.prev, before.etag);
    if (before.record) await updateRecord(undefined);
  } else {
    const written = ownStatusLine(execPath);
    // The recorded line it replaced stays recorded when ours is gone from the file (rewritten by Claude Code, restored from a backup).
    const prev = before.state === "yours" ? before.value : before.record?.prev;
    // The record goes first: without the settings write it changes nothing (uninstall reverts only a value equal to `written`).
    await updateRecord({ written, ...(prev === undefined ? {} : { prev }) });
    await write(written, before.etag);
  }
  await saveMode(mode);
}

export const AUTO_ON = "Status line on (off: claude-manager statusline use off).";
export const REPLACED = "Status line on. Your own is kept: claude-manager statusline use off brings it back.";

/**
 * Setup and update: on unless the user turned ours off. A line of the user's own is kept as `prev` and said once (`use off`
 * puts it back); one put over ours later is theirs to keep. Only an explicit `off` stays off: ours missing from the file (rewritten
 * by Claude Code, a restored or synced settings.json, a hand edit) is put back and said, as nothing tells that from a lost write. Never fails the install: a problem comes back as the notice. Takes the config lock.
 */
export async function autoStatusLine(execPath?: string): Promise<string | null> {
  try {
    const s = await statusLineState();
    if (!s.installed || s.mode === "off") return null;
    if (s.state === "yours") {
      if (s.mode !== null) {
        await setStatusLine("off");
        return null;
      }
      await setStatusLine("standard", undefined, execPath);
      return REPLACED;
    }
    if (s.state === "ours" && s.mode !== null && Bun.deepEquals(s.value, ownStatusLine(execPath))) return null;
    await setStatusLine(s.mode ?? "standard", undefined, execPath);
    return s.state === "none" ? AUTO_ON : null;
  } catch (err) {
    return `Status line not set: ${(err as Error).message}`;
  }
}
