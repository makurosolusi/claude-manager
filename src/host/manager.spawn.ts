import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { findTranscript } from "../managers/transcript.read.ts";
import { hookCommand } from "../policy/policy.hook.ts";
import { chatArgv } from "./chat.argv.ts";
import type { Exit } from "./chat.process.ts";
import { HOST_SESSION_ENV } from "./host.owned.ts";
import { ensureHostDir, hostDir } from "./host.paths.ts";
import type { ExitReason, ManagerRecord, ManagerStatus } from "./host.types.ts";

/** Per-manager MCP config (dir 0700, file 0600). */
export const mcpConfigPath = (id: string) => join(hostDir(), "mcp", `${id}.json`);
const MCP_ARGS = (id: string) => ["mcp", "serve", "--manager", id];

/** This binary (or the dev opt-in source run, same rule as the policy hook) running `mcp serve --manager <id>`. */
export const defaultMcpServer = (id: string) => hookCommand(process.execPath, false, MCP_ARGS(id));

/** Writes the `cm` MCP server config for one manager and returns its path. */
export function writeMcpConfig(id: string, server: (id: string) => { command: string; args: string[] } = defaultMcpServer): string {
  const path = mcpConfigPath(id);
  try {
    ensureHostDir();
    const dir = join(hostDir(), "mcp");
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    chmodSync(dir, 0o700);
    const { command, args } = server(id);
    writeFileSync(path, JSON.stringify({ mcpServers: { cm: { command, args } } }), { mode: 0o600 });
    chmodSync(path, 0o600); // the create mode doesn't apply to an existing file
  } catch (err) {
    throw new Error(`write MCP config for manager ${id} at ${path}: ${err instanceof Error ? err.message : String(err)}`, { cause: err });
  }
  return path;
}

/** Records where Claude Code wrote the session once it exists; true when `rec` changed (the caller persists). */
export function adoptTranscript(rec: ManagerRecord, find: (sessionId: string) => string | null = findTranscript): boolean {
  if (rec.transcriptPath !== null) return false;
  rec.transcriptPath = find(rec.id);
  return rec.transcriptPath !== null;
}

const DETAIL_MAX = 200;

/**
 * The record's `exit` and next status after a child ended. Our own stop (or an interrupt's SIGINT) suspends; anything
 * else is `exited` as `crash` / `bg-session` / `missing-transcript` until crash recovery reclassifies it. Pure.
 */
export function exitRecord(exit: Exit, stopReason: ExitReason | null, at: Date): { status: ManagerStatus; record: NonNullable<ManagerRecord["exit"]> } {
  const owner = stopReason ?? (exit.reason === "interrupted" ? "owner" : null);
  const firstErr = exit.stderrTail.trim().split("\n")[0] ?? "";
  return {
    status: owner ? "suspended" : "exited",
    record: {
      code: exit.code, signal: exit.signal, at: at.toISOString(),
      reason: owner ?? (exit.reason === "bg-session" || exit.reason === "missing-transcript" ? exit.reason : "crash"),
      detail: (firstErr ? `${exit.reason}: ${firstErr}` : exit.reason).slice(0, DETAIL_MAX),
    },
  };
}

/** The full child command and env for a new or resumed manager session (PLAN/10 §5.1). */
export function childLaunch(
  o: { claudeBin: string[]; id: string; agent: string; mode: "new" | "resume"; mcpConfig: string; env: Record<string, string | undefined> },
): { cmd: string[]; env: Record<string, string | undefined> } {
  return {
    cmd: [...o.claudeBin, ...chatArgv({ id: o.id, mode: o.mode, agent: o.agent, mcpConfig: o.mcpConfig })],
    env: { ...o.env, [HOST_SESSION_ENV]: o.id },
  };
}
