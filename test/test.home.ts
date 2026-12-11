import { afterAll, beforeEach } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appDir, assertTestWriteSafe } from "../src/app.paths.ts";

/**
 * rmSync of a test's temp dir. Windows can't delete a file that is still open, and tests leave SQLite handles (openDb)
 * to the GC: there a busy dir is collected and retried once, then left for the OS temp cleanup, as each test gets a
 * fresh dir anyway. Any other error, and every error elsewhere, is thrown.
 */
export function removeTempDir(dir: string): void {
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (process.platform !== "win32" || (code !== "EBUSY" && code !== "EPERM")) throw err;
    Bun.gc(true);
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch (again) {
      if ((again as NodeJS.ErrnoException).code !== code) throw again;
      // Still held open by this process: left behind on purpose (see above).
    }
  }
}

const ENV_KEYS = ["HOME", "CLAUDE_CONFIG_DIR", "CLAUDE_MANAGER_HOME", "CLAUDE_MANAGER_DEV_POLICY", "XDG_CONFIG_HOME", "CLAUDE_MANAGER_INSTALL_DIR"];

/**
 * Points HOME / Claude / app dirs at a fresh temp dir per test; never the real HOME.
 * Bun runs `afterEach` hooks in registration order, so cleanup hooks registered after this call (host or daemon shutdown)
 * would write into the shared home if this helper removed the dir in its own `afterEach`. It therefore has none: the next
 * `beforeEach` removes the previous temp dir, and `afterAll` removes the last one and restores the env.
 */
export function useTempHome() {
  const ctx = { home: "", claude: "", app: "" };
  const saved = { ...process.env };
  beforeEach(() => {
    if (ctx.home) removeTempDir(ctx.home);
    ctx.home = mkdtempSync(join(tmpdir(), "cm-home-"));
    ctx.claude = join(ctx.home, ".claude");
    ctx.app = join(ctx.home, ".claude-manager");
    process.env.HOME = ctx.home;
    process.env.CLAUDE_CONFIG_DIR = ctx.claude;
    process.env.CLAUDE_MANAGER_HOME = ctx.app;
    delete process.env.CLAUDE_MANAGER_INSTALL_DIR; // the link dir then defaults under the temp HOME, never the real ~/.local/bin
    delete process.env.XDG_CONFIG_HOME; // git's global config then resolves under the temp HOME, never the real one
    // The suite may run inside a Claude Code session; the commands under test then see the owner's terminal, not an agent.
    for (const k of ["CLAUDECODE", "CLAUDE_CODE_SESSION_ID", "CLAUDE_MANAGER_HOST_SESSION"]) delete process.env[k];
    // Source-run tests apply policies; product code allows a source hook only with this opt-in.
    process.env.CLAUDE_MANAGER_DEV_POLICY = "1";
    assertTestWriteSafe(appDir()); // a test must never resolve the app dir into the real home
  });
  afterAll(() => {
    if (ctx.home) removeTempDir(ctx.home);
    for (const k of ENV_KEYS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });
  return ctx;
}
