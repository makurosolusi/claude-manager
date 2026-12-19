import { hidden } from "../machine/process.group.ts";
import { closeSync, openSync, readSync, statSync } from "node:fs";
import { claudeArgv } from "../claude/claude.bin.ts";
import { CliError } from "../cli.error.ts";
import { QUIET_RESUME_MS, type AgentEntry } from "../managers/outside.sessions.ts";
import { findTranscript as findDefault, isSafeSessionId } from "../managers/transcript.read.ts";

// Continue here / Fork here (PLAN/10 §6.5): checks before the registry adopts an outside session, and `claude agents`.

export const AGENTS_TIMEOUT_MS = 3000;
/** How long the registry's `adopt` waits for a resume to be refused at startup (bg session) before it returns. */
export const CONTINUE_PROBE_MS = 2000;
/** Only the head of the transcript is read for its `cwd`. */
const HEAD_BYTES = 64 * 1024;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** `<bin> agents --json`; throws with the cause when it is missing, slow, fails or prints something else. */
export async function runAgents(bin: string[]): Promise<AgentEntry[]> {
  const proc = Bun.spawn([...claudeArgv(bin), "agents", "--json"], { stdout: "pipe", stderr: "ignore", stdin: "ignore", timeout: AGENTS_TIMEOUT_MS, ...hidden() });
  const [text, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
  if (code !== 0) throw new Error(`exit ${code ?? proc.signalCode}`);
  const v = JSON.parse(text) as unknown;
  const list = Array.isArray(v) ? v : isObject(v) && Array.isArray(v.agents) ? v.agents : null;
  if (!list) throw new Error("expected a JSON array");
  return list as AgentEntry[];
}

/** `cwd` of the first transcript entry that has one, within the first 64 KiB; null when none does. */
export function transcriptCwd(path: string): string | null {
  const fd = openSync(path, "r");
  try {
    const buf = Buffer.alloc(HEAD_BYTES);
    const head = buf.subarray(0, readSync(fd, buf, 0, HEAD_BYTES, 0)).toString("utf8");
    for (const line of head.split("\n")) {
      let e: unknown;
      try {
        e = JSON.parse(line);
      } catch {
        continue; // blank, or the line cut at HEAD_BYTES
      }
      if (isObject(e) && typeof e.cwd === "string" && e.cwd) return e.cwd;
    }
    return null;
  } finally {
    closeSync(fd);
  }
}

/** When the transcript was last appended to (its mtime: Claude Code writes an entry per event). */
const lastWriteMs = (path: string): number => {
  try {
    return statSync(path).mtimeMs;
  } catch (err) {
    throw new CliError(`session transcript ${path}: ${(err as Error).message}`, 1, "not_found");
  }
};

export interface ContinueDeps {
  /** `claude agents --json`; null when it is unavailable (then only the bg-session refusal at spawn guards a resume). */
  agents: () => Promise<AgentEntry[] | null>;
  findTranscript?: (sessionId: string) => string | null;
}

/**
 * The cwd to continue `sessionId` in: `cwd` if given, else the transcript's. 404 not a UUID or no transcript; 409 a
 * resume of a session `claude agents` lists (alive or busy: two writers); 400 no cwd. The registry checks the cwd.
 */
export async function continueCwd(sessionId: string, mode: "resume" | "fork", cwd: string | undefined, d: ContinueDeps): Promise<string> {
  const path = isSafeSessionId(sessionId) ? (d.findTranscript ?? findDefault)(sessionId) : null;
  if (!path) throw new CliError(`session ${sessionId} not found`, 1, "not_found");
  if (mode === "resume") {
    const agents = await d.agents();
    const alive = agents?.find((a) => a?.sessionId === sessionId && !a.guessed);
    if (alive) {
      const proc = alive.id ? ` (${alive.id})` : "";
      throw new CliError(`This session is still ${alive.status ?? "running"} in another claude process${proc}. Close it there first, or use Fork to copy it into a new manager.`, 1, "conflict");
    }
    // Without `claude agents` nothing proves the session is idle, so the server applies the same quiet rule as the list.
    if (!agents && Date.now() - lastWriteMs(path) < QUIET_RESUME_MS) {
      throw new CliError("can't confirm the session is idle; use Fork, or wait until it has been quiet for 10 minutes", 1, "conflict");
    }
  }
  const where = cwd ?? transcriptCwd(path);
  if (!where) throw new CliError(`cwd: session ${sessionId} doesn't record one; pass cwd`);
  return where;
}
