import { hidden } from "../machine/process.group.ts";
import { basename } from "node:path";
import { claudeArgv, DEFAULT_CLAUDE_BIN, resolveClaudeBin } from "../claude/claude.bin.ts";
import { installMethod, realOf, scanClaudeInstalls, updaterArgv, type InstallMethod } from "../claude/claude.installs.ts";
import { versionRule } from "../claude/claude.versions.ts";
import { SEMVER_RE } from "../policy/policy.hook.ts";
import { versionBelow } from "./health.ts";

// The host's `claude` version, re-read while the host runs, and the `claude.update` verb behind the Update button.

/** How often the host re-reads `claude --version`: an update made outside the dashboard shows up within this. */
export const CLAUDE_VERSION_REFRESH_MS = 5 * 60_000;
/** The updater downloads a new build; it gets this long before it is killed. */
export const CLAUDE_UPDATE_TIMEOUT_MS = 180_000;
/** One `--version` read. A cold start on a busy or slow disk took over 3 s, and a timed-out read left the banner stale. */
export const VERSION_TIMEOUT_MS = 15_000;
/** Extra reads after a failed one, before the read counts as failed. */
const VERSION_RETRIES = 1;
/** The end of the update's output that is returned to the page. */
const OUTPUT_TAIL_CHARS = 1500;

/**
 * Runs argv; `code` is null when it was killed (timeout or `signal`). Rejects with context when it can't be spawned
 * (`cause.code` "ENOENT" when the binary is missing).
 */
export type ClaudeRun = (argv: string[], timeoutMs: number, signal?: AbortSignal) => Promise<{ code: number | null; out: string }>;

/** On timeout or abort the child gets SIGKILL and its pipes are no longer awaited (a grandchild may hold them open). */
export const runClaude: ClaudeRun = async (argv, timeoutMs, signal) => {
  let proc: Bun.Subprocess<"ignore", "pipe", "pipe">;
  try {
    proc = Bun.spawn(argv, { stdin: "ignore", stdout: "pipe", stderr: "pipe", ...hidden() });
  } catch (err) {
    throw new Error(`spawn ${argv.join(" ")}: ${(err as Error).message}`, { cause: err });
  }
  const output = Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  const killed = new Promise<null>((resolve) => {
    const kill = () => (proc.kill("SIGKILL"), resolve(null));
    timer = setTimeout(kill, timeoutMs);
    onAbort = kill;
    if (signal?.aborted) kill();
    else signal?.addEventListener("abort", kill, { once: true });
  });
  try {
    const done = await Promise.race([output, killed]);
    return done === null ? { code: null, out: "" } : { code: done[2], out: `${done[0]}${done[1]}` };
  } finally {
    clearTimeout(timer);
    if (onAbort) signal?.removeEventListener("abort", onAbort);
  }
};

const isMissing = (err: unknown) => ((err as { cause?: { code?: string } }).cause?.code ?? (err as { code?: string }).code) === "ENOENT";

/** `--version` ran but gave no version (timed out, failed, or printed something else); a spawn failure is a plain Error. */
export class VersionUnreadableError extends Error {
  override name = "VersionUnreadableError";
}

/** The version, or null when it ran but could not be read; any other failure (the spawn itself) is rethrown with `what`. */
export async function versionOrNull(read: Promise<string | null>, what: string): Promise<string | null> {
  try {
    return await read;
  } catch (err) {
    if (err instanceof VersionUnreadableError) return null;
    throw new Error(`${what}: ${(err as Error).message}`, { cause: err });
  }
}

/** One `--version` read; throws with the cause on a run that fails, times out or prints no version. */
async function readVersion(argv: string[], label: string, run: ClaudeRun, timeoutMs: number): Promise<string | null> {
  let r: { code: number | null; out: string };
  try {
    r = await run([...argv, "--version"], timeoutMs);
  } catch (err) {
    if (isMissing(err)) return null;
    throw new Error(`${label} --version: ${(err as Error).message}`, { cause: err });
  }
  const v = r.code === 0 ? SEMVER_RE.exec(r.out)?.slice(1).join(".") : undefined;
  if (!v) throw new VersionUnreadableError(`${label} --version ${r.code === null ? `timed out after ${timeoutMs / 1000} s` : `exited ${r.code}`} without a version: ${r.out.trim().slice(0, 200)}`);
  return v;
}

/**
 * `claude --version` of `claudeBin` (the binary the host spawns). Null only when claude is missing; a run that fails,
 * times out or prints no version is tried VERSION_RETRIES more times, then throws with the cause.
 */
export async function versionOf(claudeBin: string[], run: ClaudeRun = runClaude, timeoutMs = VERSION_TIMEOUT_MS): Promise<string | null> {
  const argv = claudeArgv(claudeBin);
  for (let attempt = 0; ; attempt++) {
    try {
      return await readVersion(argv, claudeBin.join(" "), run, timeoutMs);
    } catch (err) {
      if (attempt >= VERSION_RETRIES) throw err;
    }
  }
}

/** Where `bin` resolves (a path stays as given, the default name through claude.bin.ts); null when it isn't found. */
export function binaryPath(bin: string): string | null {
  if (bin !== DEFAULT_CLAUDE_BIN) return bin.includes("/") ? bin : Bun.which(bin);
  const r = resolveClaudeBin();
  return r.found ? r.path : null;
}

export interface ClaudeUpdateResult {
  ok: boolean;
  before: string | null;
  after: string | null;
  /** The binary the host runs (and just updated); the dashboard drops it in privacy mode. */
  binary: string | null;
  /** How that binary was installed, which picked the updater. */
  method?: InstallMethod;
  /** Another install that reports another version than the host's. */
  other?: { binary: string; version: string | null };
  /** One or two plain sentences for the page; binaries appear by file name only. */
  message: string;
  /** The end of the updater's output. */
  output: string;
}

export interface UpdateDeps {
  claudeBin: string[];
  before: string | null;
  /** Required under `bun test`: a real updater must never run there. */
  run?: ClaudeRun;
  /** Aborts the update (host shutdown): the child gets SIGKILL. */
  signal?: AbortSignal;
  /** test-only: the other installs to compare with (default: every `claude` on PATH and in the install folders). */
  others?: string[];
  /** Where a failed read of another install is reported (it then shows as unknown); default stderr. */
  log?: (line: string) => void;
  /** test-only: the updater argv (default: picked from how the binary was installed). */
  updater?: (path: string, method: InstallMethod) => string[];
}

/** Why an updater failed, in plain words, from what it printed; null when nothing known matches. */
export function updaterProblem(out: string): string | null {
  if (/EACCES|permission denied|operation not permitted|EPERM/i.test(out)) return "It has no permission to write where Claude Code is installed. Run the update in Terminal as the user who installed it, or reinstall Claude Code with the native installer.";
  if (/ENOTFOUND|EAI_AGAIN|getaddrinfo|ECONNREFUSED|ECONNRESET|ETIMEDOUT|network|offline|unable to connect/i.test(out)) return "The download failed: this computer looks offline, or a proxy or firewall blocks it. Check the connection and try again.";
  if (/DISABLE_AUTOUPDATER|auto-?updat\w* (is )?disabled|updates are disabled|managed by your (organization|administrator)/i.test(out)) return "Updates are turned off on this computer (DISABLE_AUTOUPDATER or a setting from your organization). Update Claude Code the way your organization allows.";
  return null;
}

/** Another install's version for the comparison; a failed spawn there must not fail an update that worked, so it is logged and unknown. */
async function otherVersion(path: string, run: ClaudeRun, log: (line: string) => void): Promise<string | null> {
  try {
    return await versionOrNull(versionOf([path], run), `reading the version of another install (${path})`);
  } catch (err) {
    log(`claude update: ${(err as Error).message}; that install shows as unknown`);
    return null;
  }
}

const otherInstalls = (binary: string): string[] => scanClaudeInstalls().map((i) => i.path).filter((p) => realOf(p) !== realOf(binary));

/** Runs the updater that owns the host's binary, re-reads the version, and says plainly what changed and which binary it was. */
export async function updateClaude(d: UpdateDeps): Promise<ClaudeUpdateResult> {
  if (!d.run && process.env.NODE_ENV === "test") throw new Error("updateClaude: refused under bun test without an injected run (a real update must never run in tests)");
  const run = d.run ?? runClaude;
  const binary = d.claudeBin.length === 1 ? binaryPath(d.claudeBin[0]!) : d.claudeBin.join(" ");
  const base = { before: d.before, binary };
  if (binary === null) return { ...base, ok: false, after: null, output: "", message: `Claude Code (${d.claudeBin[0]}) is not found. Install it, or set its location on the Claude page.` };
  const method = d.claudeBin.length === 1 ? installMethod(binary) : "unknown";
  const argv = d.claudeBin.length === 1 ? (d.updater ?? updaterArgv)(binary, method) : [...d.claudeBin, "update"];
  const name = argv[1] === "update" ? `${basename(argv[0]!)} update` : argv.slice(0, 2).map((a, i) => (i ? a : basename(a))).join(" ");
  let r: { code: number | null; out: string };
  try {
    r = await run(argv, CLAUDE_UPDATE_TIMEOUT_MS, d.signal);
  } catch (err) {
    return { ...base, method, ok: false, after: d.before, output: "", message: `Could not run ${name}: ${(err as Error).message}` };
  }
  const output = r.out.trim().slice(-OUTPUT_TAIL_CHARS);
  let after: string | null = null;
  let readError: string | null = null;
  try {
    after = await versionOf(d.claudeBin, run);
  } catch (err) {
    readError = (err as Error).message;
  }
  const others = await Promise.all((d.others ?? otherInstalls(binary)).map(async (p) => ({ binary: p, version: await otherVersion(p, run, d.log ?? ((l) => console.error(`claude-manager: ${l}`))) })));
  const other = others.find((o) => o.version !== null && after !== null && versionBelow(after, o.version)) ?? others.find((o) => o.version !== after);
  const otherNote = other ? ` Another Claude Code install reports ${other.version ?? "an unknown version"}, but the host uses this one. Point PATH or CLAUDE_MANAGER_CLAUDE_BIN at the one you keep updated.` : "";
  const res = { ...base, method, after, output, other };
  if (r.code !== 0) {
    const why = r.code === null ? `was stopped after ${CLAUDE_UPDATE_TIMEOUT_MS / 1000} s` : `exited with ${r.code}`;
    const plain = updaterProblem(output);
    return { ...res, ok: false, message: `${name} ${why}.${plain ? ` ${plain}` : ""}${otherNote}` };
  }
  if (after === null) {
    const why = readError ? `its version could not be read (${readError})` : "Claude Code is no longer found";
    return { ...res, ok: false, message: `${name} finished, but ${why}. Press Re-check to read it again.${otherNote}` };
  }
  const rule = versionRule(after);
  const message = after !== d.before
    ? `Updated to ${after}. Open chats keep their old version until they restart; idle ones restart by themselves.`
    : rule ? `${name} finished, but it still reports ${after}.` : `Claude Code is up to date (${after}).`;
  return { ...res, ok: rule === null, message: `${message}${otherNote}` };
}
