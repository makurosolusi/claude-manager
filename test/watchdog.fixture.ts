import { appendFileSync } from "node:fs";
import type { WorkerView } from "../src/host/workers.types.ts";
import type { EpisodeLine } from "../src/supervise/episodes.log.ts";
import type { LadderDeps } from "../src/supervise/watchdog.ladder.ts";

// Shared fakes for the watchdog tests: transcript lines, worker views and recording ladder deps. All times are fake.

export const T0 = Date.parse("2026-12-12T10:00:00Z"); // test-only
export const MIN = 60_000;
export const MID = "aaaaaaaa-0000-4000-8000-00000000cafe"; // test-only

const iso = (ms: number) => new Date(ms).toISOString();
let n = 0;

/** A Bash call line (and, unless `open`, its result line) of a worker transcript at `at`. */
export function bashLines(cmd: string, at: number, opts: { open?: boolean; name?: string; tokens?: number } = {}): string {
  const id = `toolu_${++n}`;
  const name = opts.name ?? "Bash";
  const input = name === "Bash" ? { command: cmd } : name === "Edit" ? { file_path: cmd } : {};
  const usage = { input_tokens: opts.tokens ?? 10, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 0 };
  const call = { type: "assistant", timestamp: iso(at), message: { id: `msg_${n}`, model: "claude-sonnet-5", content: [{ type: "tool_use", id, name, input }], usage } };
  const res = { type: "user", timestamp: iso(at + 1000), message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: "ok", is_error: false }] } };
  return `${JSON.stringify(call)}\n${opts.open ? "" : `${JSON.stringify(res)}\n`}`;
}

export const append = (path: string, text: string) => appendFileSync(path, text);

export const view = (o: Partial<WorkerView> = {}): WorkerView => ({
  taskId: "task-1", agentId: "ag1aaaaaaa", type: "coder", description: "d", status: "running", by: null, startedAt: iso(T0), lastTool: null,
  unsafe: false, transcriptPath: null, ...o,
});

export interface Recorder {
  alerts: { managerId: string; agentId: string; text: string }[];
  notes: string[];
  drains: string[];
  undrains: string[];
  stops: string[];
  owner: string[];
  episodes: EpisodeLine[];
  logs: string[];
  idle: boolean;
  acted: boolean;
  failAlert: boolean;
}

/** Ladder deps that record every call; flip `idle`, `acted` or `failAlert` on the recorder between ticks. */
export function recorder(): { r: Recorder; deps: LadderDeps } {
  const r: Recorder = { alerts: [], notes: [], drains: [], undrains: [], stops: [], owner: [], episodes: [], logs: [], idle: false, acted: false, failAlert: false };
  const deps: LadderDeps = {
    alert: (managerId, agentId, text) => {
      if (r.failAlert) throw new Error("disk full");
      r.alerts.push({ managerId, agentId, text });
      return `al-${r.alerts.length}`;
    },
    idle: () => r.idle,
    note: async (_id, text) => void r.notes.push(text),
    drain: (_id, agentId, kind) => void r.drains.push(`${agentId}:${kind}`),
    undrain: (_id, agentId) => void r.undrains.push(agentId),
    stopTask: async (_id, taskId) => void r.stops.push(taskId),
    notifyOwner: async (_id, title) => void r.owner.push(title),
    mark: () => 0,
    acted: () => r.acted,
    episode: (line) => void r.episodes.push(line),
    log: (line) => void r.logs.push(line),
  };
  return { r, deps };
}
