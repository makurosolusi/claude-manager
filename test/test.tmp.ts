import { afterAll } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** Set to 1 to keep a test run's temp folder for debugging; its path is printed. */
export const KEEP_TEST_TMP_ENV = "CM_KEEP_TEST_TMP";
/** Short on purpose: macOS caps a unix socket path at 103 bytes and tests nest sockets inside this folder. */
export const RUN_DIR_PREFIX = "cm-r-";

/** A longer temp path leaves too little of the 103 bytes for a socket; macOS's default under /var/folders has 49. */
const TMP_MAX_CHARS = 30;
const SHORT_TMP = "/tmp";

/** Where the run folder goes: `tmp`, or /tmp when `tmp` is too long for sockets (Windows has no such limit here). */
export function runBase(tmp: string, platform: NodeJS.Platform = process.platform): string {
  return platform !== "win32" && tmp.length > TMP_MAX_CHARS ? SHORT_TMP : tmp;
}

/** Makes the one folder a test process keeps all its temp dirs in, and points TMPDIR at it so os.tmpdir() lands there. */
export function createRunDir(env: NodeJS.ProcessEnv = process.env): string {
  const dir = mkdtempSync(join(runBase(tmpdir()), RUN_DIR_PREFIX));
  env.TMPDIR = dir;
  return dir;
}

/** Removes the run folder, or keeps it (and says where) when CM_KEEP_TEST_TMP=1. Returns whether it was removed. */
export function removeRunDir(dir: string, env: NodeJS.ProcessEnv = process.env): boolean {
  if (env[KEEP_TEST_TMP_ENV] === "1") {
    console.error(`test temp folder kept: ${dir}`);
    return false;
  }
  rmSync(dir, { recursive: true, force: true });
  return true;
}

/**
 * Creates the run folder now and removes it after the last test, on exit, and on SIGINT/SIGTERM. `bun test` does not
 * fire process "exit" handlers on a normal finish (measured on Bun 1.4.5), so the preload-level afterAll is the main path.
 */
export function useRunDir(): string {
  const dir = createRunDir();
  let done = false;
  const cleanup = () => {
    if (done) return;
    done = true;
    removeRunDir(dir);
  };
  afterAll(cleanup);
  process.on("exit", cleanup);
  for (const sig of ["SIGINT", "SIGTERM"] as const) {
    process.on(sig, () => {
      cleanup();
      process.exit(128 + (sig === "SIGINT" ? 2 : 15));
    });
  }
  return dir;
}
