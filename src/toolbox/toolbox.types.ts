/** What one tool script may reach. Everything not granted here is refused by the operating system. */
export interface ToolGrant {
  project: "none" | "read" | "change";
  /**
   * Outbound network, not this computer: macOS refuses loopback and the computer's own addresses (other machines on the
   * LAN stay reachable). Linux cannot separate them (`--share-net`): a granted tool reaches every server on this computer.
   */
  network: boolean;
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
}

export type RefusedReason = "cannot-confine" | "already-confined" | "bad-input";

export type ToolRunResult =
  | { kind: "ran"; exitCode: number; stdout: string; stderr: string; truncated: boolean; timedOut: boolean; ms: number }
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
}
