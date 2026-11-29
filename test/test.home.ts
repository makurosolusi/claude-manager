import { afterAll, beforeEach } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appDir, assertTestWriteSafe } from "../src/app.paths.ts";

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
    if (ctx.home) rmSync(ctx.home, { recursive: true, force: true });
    ctx.home = mkdtempSync(join(tmpdir(), "cm-home-"));
    ctx.claude = join(ctx.home, ".claude");
    ctx.app = join(ctx.home, ".claude-manager");
    process.env.HOME = ctx.home;
    process.env.CLAUDE_CONFIG_DIR = ctx.claude;
    process.env.CLAUDE_MANAGER_HOME = ctx.app;
    delete process.env.CLAUDE_MANAGER_INSTALL_DIR; // the link dir then defaults under the temp HOME, never the real ~/.local/bin
    delete process.env.XDG_CONFIG_HOME; // git's global config then resolves under the temp HOME, never the real one
    // Source-run tests apply policies; product code allows a source hook only with this opt-in.
    process.env.CLAUDE_MANAGER_DEV_POLICY = "1";
    assertTestWriteSafe(appDir()); // a test must never resolve the app dir into the real home
  });
  afterAll(() => {
    if (ctx.home) rmSync(ctx.home, { recursive: true, force: true });
    for (const k of ENV_KEYS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });
  return ctx;
}
