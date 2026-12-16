import { realpathSync, writeFileSync } from "node:fs";

// Every path resolution goes through here (a test forbids `realpathSync(` elsewhere in src/). Bun's JS realpathSync
// open()s the target, and on some files that open blocks forever, freezing the host's main thread. The native
// variant calls libc realpath(3), which resolves without opening the file.

let breadcrumb: string | null = null;

/**
 * Host process only: before each resolution, overwrites `file` with the time and path. The call itself can block
 * forever, so the path must already be on disk when it does; `host-wedge` reads it back. Pass null to stop.
 */
export function trackRealPaths(file: string | null): void {
  breadcrumb = file;
}

/** Resolves `p` to its canonical path (symlinks followed); throws like fs.realpathSync (ENOENT when missing). */
export function realPath(p: string): string {
  if (breadcrumb) {
    try {
      writeFileSync(breadcrumb, `${new Date().toISOString()} ${p}\n`);
    } catch (err) {
      // A diagnostic must never break the resolution it describes; stop writing rather than fail every call.
      breadcrumb = null;
      console.error(`realpath breadcrumb disabled: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return realpathSync.native(p);
}

/** Like realPath, but a path that cannot be resolved (missing, no access) comes back as given. */
export function realPathOr(p: string): string {
  try {
    return realPath(p);
  } catch {
    return p; // callers compare by the name as given when the path is gone
  }
}
