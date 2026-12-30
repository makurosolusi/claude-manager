import { afterEach, beforeEach } from "bun:test";
import { mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { delimiter, join, sep } from "node:path";
import { appDir, assertNotRealHome, claudeDir, TEST_REAL_HOME_ENV } from "../src/app.paths.ts";
import { resetStore } from "../src/web/lib/api.store.ts";
import { resetSession } from "../src/web/lib/api.write.ts";
import pkg from "../package.json" with { type: "json" };
import { ALLOW_BUN_MISMATCH_ENV, checkBunPin, pinnedBunVersion } from "./test.bun.version.ts";
import { removeTempDir } from "./test.home.ts";
import { useRunDir } from "./test.tmp.ts";

// Tests run only on the Bun package.json pins: a different local Bun once hid a failure. Checked first, before any test code loads.
const bunPin = checkBunPin({ pinned: pinnedBunVersion(pkg.packageManager), running: Bun.version, allow: process.env[ALLOW_BUN_MISMATCH_ENV] === "1" });
if (!bunPin.ok) {
  console.error(bunPin.message);
  process.exit(1);
}
if (bunPin.warning) console.warn(bunPin.warning);

/**
 * `bun test` preload (bunfig.toml). Two guards against a test process that outlives its run:
 * 1. A process-wide temp HOME / CLAUDE_CONFIG_DIR / CLAUDE_MANAGER_HOME, so work that leaks past `useTempHome`'s afterEach
 *    (it restores the env it saw at registration) lands in this temp dir, never in the real `~/.claude-manager` and its
 *    `config.lock`. Kept only when the caller's CLAUDE_MANAGER_HOME is already a temp dir; the real home and the owner's dashboard port are refused.
 * 2. A watchdog that exits 124 when the parent died (we were reparented) or the run is absurdly long. A same-host lock
 *    with a live pid is never broken (file.lock.ts), so an orphaned test process must die for its lock to free up.
 */

/** Exit code for a watchdog kill, as `timeout(1)` uses. */
export const WATCHDOG_EXIT_CODE = 124;
/** No full suite takes this long; past it the process is assumed hung. */
export const WATCHDOG_MAX_RUN_MS = 20 * 60_000;
export const WATCHDOG_CHECK_MS = 2_000;
/** Every program src/sounds/sounds.play.ts starts by name outside Windows. */
export const SILENT_PLAYERS = ["afplay", "paplay", "pw-play", "aplay", "ffplay"];

/** Why the watchdog should exit now, or null to keep running. Reparenting (ppid changed, e.g. to 1) means the parent died. */
export function watchdogVerdict(s: { startPpid: number; ppid: number; elapsedMs: number }): string | null {
  if (s.ppid !== s.startPpid) return `parent ${s.startPpid} is gone (now ppid ${s.ppid})`;
  if (s.elapsedMs >= WATCHDOG_MAX_RUN_MS) return `ran over ${WATCHDOG_MAX_RUN_MS / 60_000} min`;
  return null;
}

// What the process started with, taken before anything below changes process.env (see guardBunLookups).
const startEnv = { ...process.env };

// One run folder per test process: every os.tmpdir() mkdtemp below lands inside it, and it is removed on exit.
useRunDir();

// No test makes a sound: silent stand-ins for the players come first on PATH, here and in every process a test starts.
// With CM_SILENT_LOG set, each call is written there, which names the test that would have been heard.
if (process.platform !== "win32") {
  const silent = mkdtempSync(join(tmpdir(), "cm-silent-")); // inside the run folder, removed with it
  for (const player of SILENT_PLAYERS) {
    writeFileSync(join(silent, player), `#!/bin/sh\n[ -z "$CM_SILENT_LOG" ] || echo "${player} $*" >> "$CM_SILENT_LOG"\nexit 0\n`, { mode: 0o755 });
  }
  process.env.PATH = [silent, process.env.PATH].filter(Boolean).join(delimiter);
  guardBunLookups(silent, startEnv);
}

/**
 * Bun.which and a Bun.spawn without `env` use the environment the process started with, not process.env. So the players
 * resolve to their stand-ins, and such a spawn gets that same start environment with the stand-ins first on PATH.
 */
function guardBunLookups(silent: string, startEnv: NodeJS.ProcessEnv): void {
  const which = Bun.which;
  Bun.which = (program, options) => (!options?.PATH && SILENT_PLAYERS.includes(program) ? join(silent, program) : which(program, options));
  const defaultEnv = () => ({
    ...startEnv,
    PATH: [silent, startEnv.PATH].filter(Boolean).join(delimiter),
    ...(process.env.CM_SILENT_LOG ? { CM_SILENT_LOG: process.env.CM_SILENT_LOG } : {}),
  });
  const guard = <F>(spawn: F): F =>
    ((first: string[] | { env?: object }, options?: { env?: object }) => {
      const real = spawn as (...args: unknown[]) => unknown;
      if (Array.isArray(first)) return real(first, options?.env ? options : { ...options, env: defaultEnv() });
      return real(first.env ? first : { ...first, env: defaultEnv() });
    }) as F;
  Bun.spawn = guard(Bun.spawn);
  Bun.spawnSync = guard(Bun.spawnSync);
}

// Windows: %TEMP% is often an 8.3 short path (C:\Users\RUNNER~1\...), and the policy treats any 8.3 segment as a
// possible secret (policy.eval.paths.ts). The long form keeps every temp path the tests make an ordinary one.
if (process.platform === "win32") process.env.TEMP = process.env.TMP = realpathSync.native(tmpdir());

/** True when `path` lies under os.tmpdir() (symlinked or resolved: macOS /var is /private/var). */
const inTmp = (path: string | undefined) => !!path && [tmpdir(), realpathSync(tmpdir())].some((r) => path.startsWith(r + sep));

// A CLAUDE_MANAGER_HOME inherited from the shell (e.g. one pointing at the real ~/.claude-manager) is never trusted.
// Recorded before HOME is swapped (a nested run keeps the outer value), so the guard knows the owner's real dirs.
// Tests never pop a real OS notification (runNotify's default notifier); notify tests inject their own spawn.
process.env.CLAUDE_MANAGER_NO_OS_NOTIFY = "1";
// Tests never sign for real (keychain, launchctl): a spawned child inherits this; a test building a bare env must pass it on.
process.env.CM_LOCAL_SIGN = "off";
process.env.CM_LOCAL_SPEECH = "off"; // nor start the speech engine or its download
process.env[TEST_REAL_HOME_ENV] ??= process.env.HOME || homedir();
if (!inTmp(process.env.CLAUDE_MANAGER_HOME)) {
  const home = mkdtempSync(join(tmpdir(), "cm-test-"));
  process.env.HOME = home;
  process.env.CLAUDE_CONFIG_DIR = join(home, ".claude");
  process.env.CLAUDE_MANAGER_HOME = join(home, ".claude-manager");
  process.on("exit", () => removeTempDir(home));
}
assertNotRealHome(appDir()); // fail the whole run at once rather than let one test reach the owner's live state
assertNotRealHome(claudeDir());

/** The owner's dashboard listens here (DEFAULT_DASHBOARD_PORT); not imported, so the preload stays free of app modules' load order. */
const OWNER_DASHBOARD_PORT = "5757";
const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);
const realFetch = globalThis.fetch;
/** A test never talks to a running dashboard on the default port: that is the owner's, acting on the real config. */
globalThis.fetch = Object.assign((input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (LOOPBACK.has(url.hostname) && url.port === OWNER_DASHBOARD_PORT) return Promise.reject(new Error(`refusing ${url.origin} under test: that is the owner's dashboard`));
  return realFetch(input, init);
}, realFetch);

// The web client caches the write session (and its token) in module state. A test that stubs /api/session without calling
// resetSession() leaked its token into whichever file ran next (CI file order differs from local), so every test starts clean.
beforeEach(resetSession);
afterEach(resetSession);
// The web client's shared data too, or one test would be shown what another test's server answered.
beforeEach(resetStore);
afterEach(resetStore);

const startPpid = process.ppid;
// Monotonic: a test's `setSystemTime` freezes Date.now at any wall time, which read as hours elapsed and killed the run.
const started = performance.now();
setInterval(() => {
  const why = watchdogVerdict({ startPpid, ppid: process.ppid, elapsedMs: performance.now() - started });
  if (!why) return;
  console.error(`bun test watchdog: ${why}; exiting ${WATCHDOG_EXIT_CODE}`);
  process.exit(WATCHDOG_EXIT_CODE);
}, WATCHDOG_CHECK_MS).unref();
