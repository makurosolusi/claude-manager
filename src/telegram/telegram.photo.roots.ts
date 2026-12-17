import { mkdirSync, statSync } from "node:fs";
import { join, sep } from "node:path";
import { appDir } from "../app.paths.ts";
import { realPath } from "../storage/path.real.ts";

// The folders a screenshot may leave from with no setup (telegram.screenshotDefaults, on unless the owner turns it off):
// ~/.claude-manager/screenshots (made on demand; where agents save shots), the browser agent's shots folder and the
// registered project folders. The owner's own list (telegram.screenshotDirs) adds to these. Also the paths never sent.

const DIR_MODE = 0o700;
/** Where agents save a shot they want to send; created on demand. */
export const screenshotsDir = (app: string = appDir()) => join(app, "screenshots");
/** The browser agent's shots folder (browser.paths.ts `shotsDir`, under the same app folder). */
export const browserShotsDir = (app: string = appDir()) => join(app, "browser", "shots");

/** Makes the shots folder (mode 700) when missing; returns an error text instead of throwing, so a read-only home only logs. */
export function ensureScreenshotsDir(app: string = appDir()): string | null {
  try {
    mkdirSync(screenshotsDir(app), { recursive: true, mode: DIR_MODE });
    return null;
  } catch (err) {
    return `${screenshotsDir(app)} cannot be created (${(err as NodeJS.ErrnoException).code ?? String(err)})`;
  }
}

/** Real path of `dir` when it is a folder, else null. */
export function realFolder(dir: string): string | null {
  try {
    const real = realPath(dir); // never realpathSync: it opens the target and can block on a protected folder
    return statSync(real).isDirectory() ? real : null;
  } catch {
    return null; // a default folder that does not exist (yet) simply allows nothing
  }
}

const SECRET_FOLDERS = new Set([".git", ".ssh", ".aws", ".gnupg"]);
const SECRET_NAME = /^\.env(\..*)?$|\.(pem|key|p12|pfx)$/i;

/** True for a path inside .git, ~/.ssh, ~/.aws, ~/.gnupg, the secrets store or telegram.db's folder, or a .env* / key file. */
export function isSecretPath(real: string, home: string, app: string): boolean {
  const parts = real.split(sep);
  const name = parts.at(-1) ?? "";
  if (SECRET_NAME.test(name) && name.toLowerCase() !== ".env.example") return true;
  if (parts.slice(0, -1).some((p) => SECRET_FOLDERS.has(p.toLowerCase()))) return true;
  const guarded = [join(home, ".ssh"), join(home, ".aws"), join(home, ".gnupg"), join(app, "secrets"), join(app, "telegram")];
  return guarded.some((g) => real === g || real.startsWith(g + sep));
}
