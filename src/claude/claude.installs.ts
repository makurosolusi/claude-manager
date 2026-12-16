import { realPath } from "../storage/path.real.ts";
import { dirname, join, posix, win32 } from "node:path";
import { home } from "../app.paths.ts";
import { claudeKnownDirs, claudeNames, isExecutable } from "./claude.bin.ts";

// Every `claude` on this machine (PATH first, then the installers' folders), and how one was installed, so Update runs
// the updater that owns it: `claude update` for the native installer, npm for an npm global, brew for Homebrew.

export type InstallMethod = "native" | "npm" | "brew" | "unknown";

/** One install: `path` as found (a link stays a link), `real` where it points, `onPath` when PATH lists its folder. */
export interface ClaudeInstall { path: string; real: string; method: InstallMethod; onPath: boolean }

const NPM_PACKAGE = "@anthropic-ai/claude-code";
/** Homebrew ships Claude Code as the `claude-code` cask. */
const BREW_NAME = "claude-code";

/** Where `p` really is (links followed); a dangling or missing path compares by its own text. */
export const realOf = (p: string): string => {
  try {
    return realPath(p);
  } catch {
    return p; // a dangling link compares by its own path
  }
};

/** How `path` was installed, from where it really lives. */
export function installMethod(path: string, h: string = home(), real: string = realOf(path)): InstallMethod {
  const r = real.replaceAll("\\", "/");
  if (r.includes(`/node_modules/${NPM_PACKAGE}/`)) return "npm";
  if (/\/(Cellar|Caskroom)\//.test(r) || r.includes("/homebrew/")) return "brew";
  const native = [join(h, ".local", "share", "claude"), join(h, ".local", "bin"), join(h, ".claude", "local")].map((d) => d.replaceAll("\\", "/") + "/");
  return native.some((d) => r.startsWith(d) || path.replaceAll("\\", "/").startsWith(d)) ? "native" : "unknown";
}

/** Every distinct `claude` (by real path) on PATH and in the known install folders, in the order a lookup tries them. */
export function scanClaudeInstalls(o: { env?: NodeJS.ProcessEnv; home?: string; platform?: string; exists?: (p: string) => boolean } = {}): ClaudeInstall[] {
  const env = o.env ?? process.env;
  const platform = o.platform ?? process.platform;
  const h = o.home ?? home();
  const exists = o.exists ?? isExecutable;
  const P = platform === "win32" ? win32 : posix;
  const pathDirs = (env.PATH ?? "").split(P.delimiter).filter(Boolean);
  const dirs = [...pathDirs.map((d) => ({ d, onPath: true })), ...claudeKnownDirs(env, h, platform).map((d) => ({ d, onPath: pathDirs.includes(d) }))];
  const seen = new Set<string>();
  const out: ClaudeInstall[] = [];
  for (const { d, onPath } of dirs) {
    for (const name of claudeNames(platform, env)) {
      const path = P.join(d, name);
      if (!exists(path)) continue;
      const real = realOf(path);
      if (seen.has(real)) continue;
      seen.add(real);
      out.push({ path, real, method: installMethod(path, h, real), onPath });
    }
  }
  return out;
}

/**
 * The command that updates the install at `path`: `<path> update` for the native installer (and anything unknown), npm's
 * global install for an npm copy, `brew upgrade` for Homebrew. The package manager next to the binary is preferred, so
 * the one that owns this copy runs, not another one earlier on PATH.
 */
export function updaterArgv(path: string, method: InstallMethod, which: (name: string) => string | null = Bun.which, exists: (p: string) => boolean = isExecutable): string[] {
  const near = (name: string) => [join(dirname(path), name)].find(exists) ?? which(name);
  if (method === "npm") {
    const npm = near("npm");
    if (npm) return [npm, "install", "-g", `${NPM_PACKAGE}@latest`];
  }
  if (method === "brew") {
    const prefix = realOf(path).split(/[\\/](Cellar|Caskroom)[\\/]/)[0];
    const brew = [prefix && join(prefix, "bin", "brew")].find((p): p is string => !!p && exists(p)) ?? near("brew");
    if (brew) return [brew, "upgrade", BREW_NAME];
  }
  return [path, "update"];
}

/** The fix for an install that shadows a newer one, in plain words (paths shown as given). */
export function shadowFix(winner: Pick<ClaudeInstall, "path" | "method">, newer: Pick<ClaudeInstall, "path">): string {
  const remove = winner.method === "npm" ? `npm uninstall -g ${NPM_PACKAGE}` : winner.method === "brew" ? `brew uninstall ${BREW_NAME}` : `remove ${winner.path}`;
  return `Put ${dirname(newer.path)} before ${dirname(winner.path)} in PATH, or ${remove}, or choose ${newer.path} in Settings › Claude › Claude Code location.`;
}
