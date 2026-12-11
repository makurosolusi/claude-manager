import { CliError } from "../cli.error.ts";

const ALIAS_RE = /^[A-Za-z0-9][A-Za-z0-9._@-]{0,62}$/;
const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/;
/** Milliseconds between TERM and KILL when a call times out. */
export const KILL_GRACE_MS = 2000;
/** Remote verbs that run without the CLAUDECODE guard (started by the owner-only add/rm). */
const OWNER_REMOTE = new Set(["join", "leave"]);

/** Refuses an ssh alias that could be read as an ssh option or contain shell/ssh syntax. */
export function assertAlias(alias: string): string {
  if (!ALIAS_RE.test(alias)) throw new CliError(`invalid ssh alias ${JSON.stringify(alias)}: use letters, digits and . _ @ - (max 63, no leading dash)`);
  return alias;
}

/** Refuses a node name that is not a plain identifier. */
export function assertNodeName(name: string): string {
  if (!NAME_RE.test(name)) throw new CliError(`invalid node name ${JSON.stringify(name)}: use letters, digits and . _ - (max 63)`);
  return name;
}

/** POSIX single-quote: safe for any bytes, including quotes, `$()` and newlines. */
export const shQuote = (s: string): string => `'${s.replaceAll("'", `'\\''`)}'`;

/** Full local argv for one remote `claude-manager` call; `remote` is the argv after `claude-manager`. */
export function sshArgv(alias: string, remote: string[]): string[] {
  assertAlias(alias);
  const guarded = OWNER_REMOTE.has(remote[1] ?? "") && remote[0] === "nodes" ? [] : ["env", "CLAUDECODE=1"];
  const cmd = [...guarded, "claude-manager", ...remote].map(shQuote).join(" ");
  return ["ssh", "-o", "BatchMode=yes", "-o", "ConnectTimeout=10", "-o", "ServerAliveInterval=15", alias, cmd];
}

/** Result of one ssh call. */
export interface SshResult { code: number; stdout: string; stderr: string; timedOut: boolean; authFailed: boolean }
/** Options for one ssh call. */
export interface SshOpts { timeoutMs: number; stdin?: string }
/** Signature tests replace. */
export type RunSsh = (alias: string, remote: string[], opts: SshOpts) => Promise<SshResult>;

/** Spawn seam so tests need no ssh binary. */
export type Spawn = (argv: string[], stdin: string | undefined) => { exited: Promise<number>; stdout: ReadableStream; stderr: ReadableStream; kill(sig?: number | NodeJS.Signals): void };
const bunSpawn: Spawn = (argv, stdin) => Bun.spawn(argv, { stdin: stdin === undefined ? "ignore" : new TextEncoder().encode(stdin), stdout: "pipe", stderr: "pipe" });

/** Runs `claude-manager <remote>` on the alias over ssh; TERM at the timeout, KILL 2 s later. Never rejects on a failed call. */
export async function runSsh(alias: string, remote: string[], opts: SshOpts, spawn: Spawn = bunSpawn): Promise<SshResult> {
  if (process.platform === "win32") throw new CliError("nodes: not supported on Windows yet");
  const p = spawn(sshArgv(alias, remote), opts.stdin);
  let timedOut = false;
  let killTimer: ReturnType<typeof setTimeout> | undefined;
  const termTimer = setTimeout(() => {
    timedOut = true;
    p.kill("SIGTERM");
    killTimer = setTimeout(() => p.kill("SIGKILL"), KILL_GRACE_MS);
  }, opts.timeoutMs);
  try {
    const [stdout, stderr, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
    return { code, stdout, stderr, timedOut, authFailed: code === 255 && /Permission denied/i.test(stderr) };
  } finally {
    clearTimeout(termTimer);
    clearTimeout(killTimer);
  }
}
