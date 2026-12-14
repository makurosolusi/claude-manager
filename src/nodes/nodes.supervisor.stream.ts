import { cleanLine } from "./nodes.text.ts";
import type { Envelope } from "./nodes.types.ts";
import type { SetTimer, StreamChild } from "./nodes.supervisor.ts";

export const CONNECT_DEADLINE_MS = 20_000;
export const SILENCE_MS = 45_000;
export const BACKOFF_BASE_MS = 5_000;
export const BACKOFF_MAX_MS = 300_000;
export const JITTER = 0.2;
export const STABLE_MS = 60_000;
export const AUTH_RETRY_MS = 300_000;
export const TICK_MS = 10_000;
export const WAKE_GAP_MS = 30_000;
export const SEEN_WRITE_MS = 60_000;
export const ERR_MAX = 300;
const STDERR_MAX = 4096;
/** ssh reached the node but the shell has no claude-manager or no `nodes` command; a bare "not found" would also match a missing ssh key file. */
export const NO_NODES_CMD = /command not found|unknown command/i;

export const defaultSpawn = (argv: string[]): StreamChild => Bun.spawn(argv, { stdin: "pipe", stdout: "pipe", stderr: "pipe" }) as unknown as StreamChild;
export const defaultSetTimer: SetTimer = (fn, ms) => { const t = setTimeout(fn, ms); return () => clearTimeout(t); };

/** `min(5 s * 2^attempt, 5 min)` with +-20 % jitter from `random` in [0,1). */
export function backoffDelay(attempt: number, random: () => number): number {
  const base = Math.min(BACKOFF_BASE_MS * 2 ** attempt, BACKOFF_MAX_MS);
  return Math.round(base * (1 - JITTER + 2 * JITTER * random()));
}

/** One stream line as an envelope; throws when it is not a JSON object. */
export function parseEnvelope(line: string): Envelope {
  const env = JSON.parse(line) as Envelope;
  if (env === null || typeof env !== "object" || Array.isArray(env)) throw new Error("not an object");
  return env;
}

/** Reads a child's stderr to the end and keeps its last 4 KiB (the exit reason comes last; ssh warnings come first); never rejects. */
export async function slurp(stream: ReadableStream<Uint8Array>, log: (line: string) => void): Promise<string> {
  let out = "";
  const dec = new TextDecoder();
  try {
    const reader = stream.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      out = (out + dec.decode(value, { stream: true })).slice(-STDERR_MAX);
    }
  } catch (err) {
    log(`stderr read failed: ${(err as Error).message}`);
  }
  return out;
}

/** The cleaned last non-empty line of stderr. */
export const lastLine = (err: string): string => cleanLine(err.trim().split("\n").filter(Boolean).pop() ?? "", ERR_MAX);
