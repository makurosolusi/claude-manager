import { existsSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { claudeVersionAtLeast } from "../policy/policy.hook.ts";
import { MIN_CLAUDE, readClaudeVersion } from "./health.context.ts";

// The host's `claude` version, re-read while the host runs, and the `claude.update` verb behind the Update button.

/** How often the host re-reads `claude --version`: an update made outside the dashboard shows up within this. */
export const CLAUDE_VERSION_REFRESH_MS = 5 * 60_000;
/** `claude update` downloads a new build; it gets this long before it is killed. */
export const CLAUDE_UPDATE_TIMEOUT_MS = 180_000;
const VERSION_TIMEOUT_MS = 3000;
/** The end of the update's output that is returned to the page. */
const OUTPUT_TAIL_CHARS = 1500;

/** Runs argv; `code` is null when it was killed (timeout). Rejects with context when it can't be spawned. */
export type ClaudeRun = (argv: string[], timeoutMs: number) => Promise<{ code: number | null; out: string }>;

export const runClaude: ClaudeRun = async (argv, timeoutMs) => {
  let proc: Bun.Subprocess<"ignore", "pipe", "pipe">;
  try {
    proc = Bun.spawn(argv, { stdin: "ignore", stdout: "pipe", stderr: "pipe", timeout: timeoutMs });
  } catch (err) {
    throw new Error(`spawn ${argv.join(" ")}: ${(err as Error).message}`, { cause: err });
  }
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  return { code: proc.signalCode ? null : code, out: `${out}${err}` };
};

/** `claude --version` of `claudeBin` (the binary the host spawns), parsed; null when missing or unparsable. */
export const versionOf = (claudeBin: string[], run: ClaudeRun = runClaude) =>
  readClaudeVersion(() => run([...claudeBin, "--version"], VERSION_TIMEOUT_MS).then((r) => r.out, () => null));

/** Where `bin` resolves on this PATH (a path stays as given); null when it isn't found. */
export const binaryPath = (bin: string): string | null => (bin.includes("/") ? bin : Bun.which(bin));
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
  /** The binary the host runs (and just updated). */
  binary: string | null;
  /** A native install the host does not run, when it reports another version. */
  other?: { binary: string; version: string | null };
  /** One plain sentence or two for the page. */
  message: string;
  /** The end of `claude update`'s output. */
  output: string;
}

export interface UpdateDeps {
  claudeBin: string[];
  before: string | null;
  run?: ClaudeRun;
  /** The native installer's link (`~/.local/bin/claude`), checked when the host runs another binary. */
  nativeBin?: string;
}

/** Runs `<claudeBin> update`, re-reads the version, and says plainly what changed and which binary it was. */
export async function updateClaude(d: UpdateDeps): Promise<ClaudeUpdateResult> {
  const run = d.run ?? runClaude;
  const binary = d.claudeBin.length === 1 ? binaryPath(d.claudeBin[0]!) : d.claudeBin.join(" ");
  const base = { before: d.before, binary };
  if (binary === null) return { ...base, ok: false, after: null, output: "", message: `Claude Code (${d.claudeBin[0]}) is not on the host's PATH.` };
  let r: { code: number | null; out: string };
  try {
    r = await run([...d.claudeBin, "update"], CLAUDE_UPDATE_TIMEOUT_MS);
  } catch (err) {
    return { ...base, ok: false, after: d.before, output: "", message: `Could not run claude update (${binary}): ${(err as Error).message}` };
  }
  const output = r.out.trim().slice(-OUTPUT_TAIL_CHARS);
  const after = await versionOf(d.claudeBin, run);
  const native = d.nativeBin ?? join(process.env.HOME || homedir(), ".local", "bin", "claude");
  const otherBin = existsSync(native) && real(native) !== real(binary) ? native : null;
  const otherVersion = otherBin ? await versionOf([otherBin], run) : null;
  const other = otherBin && otherVersion !== after ? { binary: otherBin, version: otherVersion } : undefined;
  const otherNote = other ? ` Another Claude Code at ${other.binary} reports ${other.version ?? "an unknown version"}, but the host uses ${binary}. Point PATH or CLAUDE_MANAGER_CLAUDE_BIN at the one you keep updated.` : "";
  if (r.code !== 0) {
    const why = r.code === null ? `timed out after ${CLAUDE_UPDATE_TIMEOUT_MS / 1000} s` : `exited with ${r.code}`;
    return { ...base, ok: false, after, output, other, message: `claude update ${why} (${binary}).${otherNote}` };
  }
  const outdated = after !== null && (await claudeVersionAtLeast(MIN_CLAUDE, async () => after)).ok === false;
  const message = after !== null && after !== d.before
    ? `Updated to ${after} (${binary}). Open chats keep their old version until they restart.`
    : outdated ? `claude update finished, but ${binary} still reports ${after}.` : `Claude Code is up to date (${after ?? "version unknown"}).`;
  return { ...base, ok: !outdated && after !== null, after, output, other, message: `${message}${otherNote}` };
}
