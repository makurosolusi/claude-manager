import { CliError } from "../cli.error.ts";

const ALIAS_RE = /^[A-Za-z0-9][A-Za-z0-9._@-]{0,62}$/;
const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/;
/** Words /api/remotes/<word> uses itself, so no node may be named so. */
const RESERVED_NAMES = new Set(["events"]);
/** Milliseconds between TERM and KILL when a call times out. */
export const KILL_GRACE_MS = 2000;
/** Remote verbs that run without the CLAUDECODE guard: the owner-only ones, started by the owner-checked add/rm/attended, remote add/edit/tunnel, feedback apply-to-remotes and use-on-all-remotes, Claude Code's update on remotes (CLI or dashboard) and the owner-checked Telegram remote link. */
const OWNER_REMOTE = new Set(["join", "leave", "attended", "label", "feedback-token", "feedback-url", "claude-update", "telegram-link", "telegram-unlink"]);

/** Refuses an ssh alias that could be read as an ssh option or contain shell/ssh syntax. */
export function assertAlias(alias: string): string {
  if (!ALIAS_RE.test(alias)) throw new CliError(`invalid ssh alias ${JSON.stringify(alias)}: use letters, digits and . _ @ - (max 63, no leading dash)`);
  return alias;
}

/** Refuses a node name that is not a plain identifier. */
export function assertNodeName(name: string): string {
  if (!NAME_RE.test(name)) throw new CliError(`invalid node name ${JSON.stringify(name)}: use letters, digits and . _ - (max 63)`);
  if (RESERVED_NAMES.has(name)) throw new CliError(`node name ${JSON.stringify(name)} is reserved (a dashboard route word); pick another name`);
  return name;
}

/** POSIX single-quote: safe for any bytes, including quotes, `$()` and newlines. */
export const shQuote = (s: string): string => `'${s.replaceAll("'", `'\\''`)}'`;

/**
 * Prefix for every remote call: a non-interactive ssh shell may have a PATH without ~/.local/bin (macOS bash never reads
 * ~/.bashrc). Plain `NAME=value cmd` works in every POSIX shell; $HOME stays unquoted so the remote shell expands it.
 */
export const REMOTE_PATH = 'PATH="${CLAUDE_MANAGER_INSTALL_DIR:-$HOME/.local/bin}:$HOME/.local/bin:$PATH"';

/** Full local argv for one remote `claude-manager` call; `remote` is the argv after `claude-manager`. */
export function sshArgv(alias: string, remote: string[]): string[] {
  assertAlias(alias);
  // `peers invite` is owner-only too: the laptop's host runs it to link a node as "mine" (nodes.autolink.ts).
  const ownerCall = (remote[0] === "nodes" && OWNER_REMOTE.has(remote[1] ?? "")) || (remote[0] === "peers" && remote[1] === "invite");
  const guarded = ownerCall ? [] : ["env", "CLAUDECODE=1"];
  const cmd = `${REMOTE_PATH} ${[...guarded, "claude-manager", ...remote].map(shQuote).join(" ")}`;
  return ["ssh", "-o", "BatchMode=yes", "-o", "ConnectTimeout=10", "-o", "ServerAliveInterval=15", alias, cmd];
}

/** Default remote side of a forward: the remote's own loopback. */
export const DEFAULT_REMOTE_HOST = "127.0.0.1";
const HOSTNAME_RE = /^[A-Za-z0-9](?:[A-Za-z0-9.-]{0,253})$/;
const IPV4_RE = /^(?:\d{1,3}\.){3}\d{1,3}$/;
const IPV6_RE = /^\[[0-9A-Fa-f:.]{2,45}\]$/;

/** True for a hostname, an IPv4 address or a bracketed IPv6 address; never a leading `-`, never a `:` outside brackets. */
export function isRemoteHost(host: string): boolean {
  return HOSTNAME_RE.test(host) || IPV6_RE.test(host) && host.includes(":");
}

/** Refuses a forward's remote host that is not a hostname, IPv4 or bracketed IPv6 address. */
export function assertRemoteHost(host: string): string {
  if (!isRemoteHost(host) || (IPV4_RE.test(host) && host.split(".").some((o) => Number(o) > 255))) {
    throw new CliError(`invalid remote host ${JSON.stringify(host)}: use a hostname, an IPv4 address or a bracketed IPv6 address like [::1]`);
  }
  return host;
}

/**
 * argv of one tunnel to `alias`: laptop 127.0.0.1:localPort → `remoteHost`:remotePort as the remote sees it (default its own 127.0.0.1; the
 * dashboard tunnel). The local side is never anything but 127.0.0.1. No shared ControlMaster (a dead master would take the tunnel with it);
 * ExitOnForwardFailure makes a busy local port end ssh visibly.
 */
export function tunnelArgv(alias: string, localPort: number, remotePort: number, remoteHost = DEFAULT_REMOTE_HOST): string[] {
  assertAlias(alias);
  assertRemoteHost(remoteHost);
  for (const p of [localPort, remotePort]) if (!Number.isInteger(p) || p < 1 || p > 65535) throw new CliError(`invalid tunnel port ${p}`);
  return ["ssh", "-N", ...TUNNEL_OPTS, "-L", `127.0.0.1:${localPort}:${remoteHost}:${remotePort}`, alias];
}

const TUNNEL_OPTS = ["-o", "BatchMode=yes", "-o", "ExitOnForwardFailure=yes", "-o", "ServerAliveInterval=15", "-o", "ServerAliveCountMax=3",
  "-o", "ConnectTimeout=10", "-o", "ControlMaster=no", "-o", "ControlPath=none"];

/**
 * argv of a custom forward: like `tunnelArgv`, but ssh listens on the unix socket file `socketPath` (the engine's proxy owns the laptop port
 * and connects to it). StreamLocalBindUnlink removes a stale socket file left by a killed ssh instead of failing on it.
 */
export function forwardArgv(alias: string, socketPath: string, remotePort: number, remoteHost = DEFAULT_REMOTE_HOST): string[] {
  assertAlias(alias);
  assertRemoteHost(remoteHost);
  if (!Number.isInteger(remotePort) || remotePort < 1 || remotePort > 65535) throw new CliError(`invalid tunnel port ${remotePort}`);
  if (!socketPath.startsWith("/") || socketPath.includes(":")) throw new CliError(`invalid forward socket path ${JSON.stringify(socketPath)}: expected an absolute path without ":"`);
  return ["ssh", "-N", ...TUNNEL_OPTS, "-o", "StreamLocalBindUnlink=yes", "-L", `${socketPath}:${remoteHost}:${remotePort}`, alias];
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

/** Most bytes read from one ssh call's stdout or stderr; a node may not stream more at the laptop. */
export const MAX_OUTPUT_BYTES = 8 * 1024 * 1024;

/** Reads a stream as text, giving up (null) once it passes the cap. */
async function readCapped(stream: ReadableStream, cap: number, onOver: () => void): Promise<string | null> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > cap) { onOver(); void reader.cancel().catch(() => {}); return null; }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/** Runs `claude-manager <remote>` on the alias over ssh; TERM at the timeout, KILL 2 s later; output over the cap kills the call. Never rejects on a failed call. */
export async function runSsh(alias: string, remote: string[], opts: SshOpts, spawn: Spawn = bunSpawn): Promise<SshResult> {
  if (process.platform === "win32") throw new CliError("nodes: not supported on Windows yet");
  const argv = sshArgv(alias, remote);
  let p: ReturnType<Spawn>;
  try {
    p = spawn(argv, opts.stdin);
  } catch (e) {
    throw new CliError(`could not start ssh for ${alias} (${remote.slice(0, 2).join(" ")}): ${(e as Error).message}; is ssh installed?`);
  }
  let timedOut = false;
  let killTimer: ReturnType<typeof setTimeout> | undefined;
  const termTimer = setTimeout(() => {
    timedOut = true;
    p.kill("SIGTERM");
    killTimer = setTimeout(() => p.kill("SIGKILL"), KILL_GRACE_MS);
  }, opts.timeoutMs);
  const kill = () => p.kill("SIGKILL");
  try {
    const [stdout, stderr, code] = await Promise.all([readCapped(p.stdout, MAX_OUTPUT_BYTES, kill), readCapped(p.stderr, MAX_OUTPUT_BYTES, kill), p.exited]);
    if (stdout === null || stderr === null) {
      throw new CliError(`${alias}: ${remote.slice(0, 2).join(" ")} answered more than ${MAX_OUTPUT_BYTES / 1024 / 1024} MiB; call killed`);
    }
    return { code, stdout, stderr, timedOut, authFailed: code === 255 && /Permission denied/i.test(stderr) };
  } finally {
    clearTimeout(termTimer);
    clearTimeout(killTimer);
  }
}
