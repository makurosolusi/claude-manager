import { hidden } from "../machine/process.group.ts";
import { existsSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { claudeArgv, DEFAULT_CLAUDE_BIN, resolveClaudeBin } from "../claude/claude.bin.ts";
import { claudeVersionAtLeast, SEMVER_RE } from "../policy/policy.hook.ts";
import { MIN_CLAUDE } from "./health.context.ts";

// The host's `claude` version, re-read while the host runs, and the `claude.update` verb behind the Update button.

/** How often the host re-reads `claude --version`: an update made outside the dashboard shows up within this. */
export const CLAUDE_VERSION_REFRESH_MS = 5 * 60_000;
/** `claude update` downloads a new build; it gets this long before it is killed. */
export const CLAUDE_UPDATE_TIMEOUT_MS = 180_000;
const VERSION_TIMEOUT_MS = 3000;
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

/**
 * `claude --version` of `claudeBin` (the binary the host spawns). Null only when claude is missing; a run that fails,
 * times out or prints no version throws with the cause, so the caller can keep the last known version.
 */
export async function versionOf(claudeBin: string[], run: ClaudeRun = runClaude): Promise<string | null> {
  let r: { code: number | null; out: string };
  try {
    r = await run([...claudeArgv(claudeBin), "--version"], VERSION_TIMEOUT_MS);
  } catch (err) {
    if (isMissing(err)) return null;
    throw new Error(`${claudeBin.join(" ")} --version: ${(err as Error).message}`, { cause: err });
  }
  const v = r.code === 0 ? SEMVER_RE.exec(r.out)?.slice(1).join(".") : undefined;
  if (!v) throw new Error(`${claudeBin.join(" ")} --version ${r.code === null ? "timed out" : `exited ${r.code}`} without a version: ${r.out.trim().slice(0, 200)}`);
  return v;
}

/** Where `bin` resolves (a path stays as given, the default name through claude.bin.ts); null when it isn't found. */
export function binaryPath(bin: string): string | null {
  if (bin !== DEFAULT_CLAUDE_BIN) return bin.includes("/") ? bin : Bun.which(bin);
  const r = resolveClaudeBin();
  return r.found ? r.path : null;
}
const real = (p: string) => {
  try {
    return realpathSync(p);
  } catch {
    return p; // a dangling link compares by its own path
  }
};

export interface ClaudeUpdateResult {
  ok: boolean;
  before: string | null;
  after: string | null;
  /** The binary the host runs (and just updated); the dashboard drops it in privacy mode. */
  binary: string | null;
  /** A native install the host does not run, when it reports another version. */
  other?: { binary: string; version: string | null };
  /** One or two plain sentences for the page; binaries appear by file name only. */
  message: string;
  /** The end of `claude update`'s output. */
  output: string;
}

export interface UpdateDeps {
  claudeBin: string[];
  before: string | null;
  /** Required under `bun test`: a real `claude update` must never run there. */
  run?: ClaudeRun;
  /** Aborts the update (host shutdown): the child gets SIGKILL. */
  signal?: AbortSignal;
  /** The native installer's link (`~/.local/bin/claude`), checked when the host runs another binary. */
  nativeBin?: string;
}

/** Runs `<claudeBin> update`, re-reads the version, and says plainly what changed and which binary it was. */
export async function updateClaude(d: UpdateDeps): Promise<ClaudeUpdateResult> {
  if (!d.run && process.env.NODE_ENV === "test") throw new Error("updateClaude: refused under bun test without an injected run (a real claude update must never run in tests)");
  const run = d.run ?? runClaude;
  const binary = d.claudeBin.length === 1 ? binaryPath(d.claudeBin[0]!) : d.claudeBin.join(" ");
  const base = { before: d.before, binary };
  if (binary === null) return { ...base, ok: false, after: null, output: "", message: `Claude Code (${d.claudeBin[0]}) is not found. Install it, or set its location on the Claude page.` };
  const name = basename(binary);
  let r: { code: number | null; out: string };
  try {
    r = await run([...claudeArgv(d.claudeBin), "update"], CLAUDE_UPDATE_TIMEOUT_MS, d.signal);
  } catch (err) {
    return { ...base, ok: false, after: d.before, output: "", message: `Could not run ${name} update: ${(err as Error).message}` };
  }
  const output = r.out.trim().slice(-OUTPUT_TAIL_CHARS);
  const after = await versionOf(d.claudeBin, run).catch(() => null);
  const native = d.nativeBin ?? join(process.env.HOME || homedir(), ".local", "bin", "claude");
  const otherBin = existsSync(native) && real(native) !== real(binary) ? native : null;
  const otherVersion = otherBin ? await versionOf([otherBin], run).catch(() => null) : null;
  const other = otherBin && otherVersion !== after ? { binary: otherBin, version: otherVersion } : undefined;
  const otherNote = other ? ` Another Claude Code install reports ${other.version ?? "an unknown version"}, but the host uses this one. Point PATH or CLAUDE_MANAGER_CLAUDE_BIN at the one you keep updated.` : "";
  if (r.code !== 0) {
    const why = r.code === null ? `was stopped after ${CLAUDE_UPDATE_TIMEOUT_MS / 1000} s` : `exited with ${r.code}`;
    return { ...base, ok: false, after, output, other, message: `${name} update ${why}.${otherNote}` };
  }
  const outdated = after !== null && (await claudeVersionAtLeast(MIN_CLAUDE, async () => after)).ok === false;
  const message = after !== null && after !== d.before
    ? `Updated to ${after}. Open chats keep their old version until they restart.`
    : outdated ? `${name} update finished, but it still reports ${after}.` : `Claude Code is up to date (${after ?? "version unknown"}).`;
  return { ...base, ok: !outdated && after !== null, after, output, other, message: `${message}${otherNote}` };
}
