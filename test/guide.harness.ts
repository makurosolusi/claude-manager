import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Child process of guide.examples.test.ts: runs command lines through the real `run()` of src/cli.ts, each in a fresh temp
// HOME, with every way out of the process (spawn, serve, listen, connect, fetch, kill) replaced by a stop. A line passes
// when the parser took it: it ran, reached a way out, or met a state problem (host down, not found). Bad input fails.
// argv[2] = a JSON file with the lines; prints a JSON list of { line, error } for the ones that fail.

class Reached extends Error {}
const stop = () => { throw new Reached("reached a process or network call"); };
Object.assign(Bun, { spawn: stop, spawnSync: stop, serve: stop, listen: stop, connect: async () => stop() });
globalThis.fetch = (async () => stop()) as unknown as typeof fetch;
process.kill = stop as unknown as typeof process.kill;
process.env.NODE_ENV = "test"; // assertTestWriteSafe: a write outside the temp dir throws
// The clock reads 12:00 local at start (then keeps ticking): an example like `sleep on --until 07:00` is only valid while
// 07:00 is 10 minutes to 24 hours away, so a real clock at 06:55 (a runner in Pacific time) would refuse a correct line.
const RealDate = Date;
const noon = new RealDate();
noon.setHours(12, 0, 0, 0);
const SHIFT_MS = noon.getTime() - RealDate.now();
class ShiftedDate extends RealDate {
  constructor(...args: unknown[]) {
    // @ts-expect-error spread into the overloaded Date constructor; no args = the shifted now
    super(...(args.length ? args : [RealDate.now() + SHIFT_MS]));
  }
  static override now = () => RealDate.now() + SHIFT_MS;
}
globalThis.Date = ShiftedDate as unknown as DateConstructor;
const say = console.log.bind(console);
console.log = console.info = console.error = console.warn = () => {};
process.stderr.write = (() => true) as unknown as typeof process.stderr.write;
process.on("unhandledRejection", () => {});
process.on("uncaughtException", () => {});

const SESSION = "11111111-2222-4333-8444-555555555555"; // test-only: the id the examples use
const LINE_TIMEOUT_MS = 3_000;

/** Shell words of an example line: quotes kept together, a trailing `# comment` dropped. */
export function words(line: string): string[] {
  const out: string[] = [];
  for (const m of line.matchAll(/\s*((?:"[^"]*"|'[^']*'|[^\s"'])+)/g)) {
    if (m[1]!.startsWith("#")) break;
    out.push(m[1]!.replace(/"([^"]*)"|'([^']*)'/g, (_, a, b) => a ?? b));
  }
  return out;
}

const { CliError } = await import("../src/cli.error.ts");
const { run } = await import("../src/cli.ts");
const { DEFAULT_TIER_MODELS } = await import("../src/config/config.store.ts");
const { CAPABILITIES } = await import("../src/policy/policy.presets.ts");

function seed(): string {
  const home = mkdtempSync(join(tmpdir(), "cm-ex-"));
  const app = join(home, ".claude-manager");
  mkdirSync(join(home, "work", ".git"), { recursive: true });
  mkdirSync(join(home, ".claude"), { recursive: true });
  mkdirSync(join(app, "host"), { recursive: true });
  const policy = { enabled: true, scope: "user", overrides: {}, delegation: { caps: CAPABILITIES, maxTtlMin: 720 }, protect: "manager" };
  // feedbackUrl is a dead loopback address: an example such as `feedback --kind bug ...` can never reach the real server.
  writeFileSync(join(app, "config.json"), JSON.stringify({ tiers: DEFAULT_TIER_MODELS, policy, disabledRoles: ["writer"],
    customRoles: {}, feedbackUrl: "http://127.0.0.1:9" }));
  writeFileSync(join(home, "work", "prompt.md"), "Do the work.");
  Object.assign(process.env, {
    HOME: home, CLAUDE_CONFIG_DIR: join(home, ".claude"), CLAUDE_MANAGER_HOME: app, CLAUDE_MANAGER_INSTALL_DIR: join(home, "bin"),
    CLAUDE_MANAGER_DEV_POLICY: "1", CLAUDE_CODE_SESSION_ID: SESSION,
  });
  delete process.env.CLAUDE_MANAGER_HOST_SESSION;
  process.chdir(join(home, "work"));
  return home;
}

/** True for a whole argument that is a JSON list or object (`drive plan '[...]'`). */
function isJsonValue(w: string): boolean {
  try { return typeof JSON.parse(w) === "object"; } catch { return false; }
}

/** Why the line is wrong, or null. */
export async function check(line: string): Promise<string | null> {
  const home = seed();
  try {
    const argv = words(line);
    if (argv[0] === "mcp" || argv[0] === "hook") return argv[1] ? null : "no subcommand"; // internal, read stdin
    if (/[<>[\]$…]/.test(argv.filter((w) => !isJsonValue(w)).join(" "))) return "holds a placeholder"; // a JSON list's [ ] is no placeholder
    await Promise.race([run(argv), Bun.sleep(LINE_TIMEOUT_MS)]);
    return null;
  } catch (err) {
    if (err instanceof Reached) return null;
    const e = err as { code?: string; message: string };
    if (e.code?.startsWith("ERR_PARSE_ARGS")) return e.message;
    if (!(err instanceof CliError)) return /Reached|reached a process|EPERM|ENOENT|unknown project|assertTest|not running/.test(e.message) ? null : `crashed: ${e.message}`;
    // The lines run as a manager (the session id above); sleep asks a manager for a reason, which the owner's examples don't carry.
    // "Service mode is not used on Windows": a platform state, like "running from source", not a bad line.
    if (err.reason !== "invalid" || /running from source|not installed in|: pin is owner-only$|^sleep: a manager must give a reason|^loop\.checkCmd is owner-only|Service mode is not (?:used|supported) on/.test(err.message)) return null;
    return err.message;
  } finally {
    process.chdir(tmpdir());
    rmSync(home, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const lines = (await Bun.file(process.argv[2]!).json()) as string[];
  const bad: { line: string; error: string }[] = [];
  for (const line of lines) {
    const error = await check(line);
    if (error) bad.push({ line, error: error.slice(0, 300) });
  }
  say(JSON.stringify(bad));
  process.exit(0);
}
