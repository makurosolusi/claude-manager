import type { ProxyNet } from "./toolbox.proxy";

/** What one tool script may reach. Everything not granted here is refused by the operating system. */
export interface ToolGrant {
  project: "none" | "read" | "change";
  /** Outbound web requests through the run's own proxy, to `hosts` only. Refused on Linux for now. */
  network: boolean;
  /** `name` (port 443) or `name:port`; at least one when `network`. */
  hosts?: string[];
}

export interface ToolRunInput {
  /** Absolute path of the script (.ts, .js or .sh), inside `toolDir`. */
  entry: string;
  /** The tool's own code, read only. */
  toolDir: string;
  /** The only folder the tool may always write; its HOME and TMPDIR. */
  workDir: string;
  /** Needed when `grant.project` is not "none". */
  projectDir?: string;
  args: string[];
  stdin?: string;
  grant: ToolGrant;
  timeoutMs: number;
  /** Bytes kept of stdout and of stderr, each. */
  maxOutput: number;
  /** Aborting ends the run. */
  signal?: AbortSignal;
}

export type RefusedReason = "cannot-confine" | "already-confined" | "bad-input" | "cancelled";

export type ToolRunResult =
  /** `survivors`: pids of this run that could not be ended, normally none. */
  | { kind: "ran"; exitCode: number; stdout: string; stderr: string; truncated: boolean; timedOut: boolean; ms: number; survivors: number[] }
  | { kind: "refused"; reason: RefusedReason; detail: string };

/** Whether confinement was proven to hold on this computer. */
export type CheckResult = { ok: true } | { ok: false; reason: "cannot-confine" | "already-confined"; why: string };

/** The folders of one confined run, all canonical (symlinks resolved). */
export interface ConfineSpec {
  /** The program that runs .ts/.js scripts. */
  runtime: string;
  toolDir: string;
  workDir: string;
  projectDir?: string;
  grant: ToolGrant;
  /** The port of the run's proxy, when `grant.network`. */
  proxyPort?: number;
  /** A file only this run's sandbox may read, to find its processes again (macOS). */
  mark?: string;
  /** Extra places nothing may write, and folders that may not be moved or removed. */
  lock?: string[];
  keep?: string[];
}

export interface SpawnOptions {
  cwd: string;
  env: Record<string, string>;
  stdin: Uint8Array | "ignore";
  stdout: "pipe";
  stderr: "pipe";
  /** Its own process group, so the whole tree can be killed. */
  detached: true;
}
export interface Spawned {
  pid: number;
  exited: Promise<number>;
  stdout: ReadableStream<Uint8Array>;
  stderr: ReadableStream<Uint8Array>;
}
export type SpawnFn = (argv: string[], options: SpawnOptions) => Spawned;

export interface ToolboxDeps {
  spawn: SpawnFn;
  platform: NodeJS.Platform;
  runtime: string;
  now: () => number;
  /** Where `bwrap` is, on Linux. */
  findBwrap: () => string | null;
  /** Ends the processes still confined under a mark; returns those that would not end. */
  sweep: (mark: string) => Promise<number[]>;
  /** How the proxy looks names up and connects. */
  net: ProxyNet;
}
