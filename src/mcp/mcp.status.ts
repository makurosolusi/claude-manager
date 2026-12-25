import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { appDir } from "../app.paths.ts";
import { HOST_SESSION_ENV } from "../host/host.owned.ts";
import { readBeats, workerHealth, type WorkerState } from "../policy/heartbeat.ts";
import { toolError, toolOk, type McpTool } from "./mcp.server.ts";

/** Context fill (percent) from the marker the heartbeat hooks keep (`heartbeat/<key>/_context.json`), else null. */
export function contextPct(key: string): number | null {
  const file = join(appDir(), "heartbeat", key, "_context.json");
  if (!existsSync(file)) return null;
  try {
    const pct = (JSON.parse(readFileSync(file, "utf8")) as { pct?: unknown }).pct;
    return typeof pct === "number" ? pct : null;
  } catch (err) {
    throw new Error(`context marker ${file} unreadable: ${err instanceof Error ? err.message : String(err)}`, { cause: err });
  }
}

/** Most going and finished workers one answer lists: a session's beats pile up, the answer must not. */
const GOING_MAX = 25;
const ENDED_MAX = 10;
const TOOL_CHARS = 40;

interface Worker { id: string; type: string; state: WorkerState; idleMin: number; lastTool: string | null }

const finished = (w: Worker) => w.state === "done" || w.state === "ended";
const newestFirst = (a: Worker, b: Worker) => a.idleMin - b.idleMin;

/** Those still going and the last ended ones; `moreGoing` and `more` count the rest. Over the cap, stalled ones stay: they need action. */
function trim(all: Worker[]) {
  const sorted = [...all].sort(newestFirst);
  const going = sorted.filter((w) => !finished(w));
  const ended = sorted.filter(finished);
  const kept = [...going].sort((a, b) => Number(b.state === "stalled") - Number(a.state === "stalled")).slice(0, GOING_MAX).sort(newestFirst);
  const moreGoing = going.length - kept.length;
  const more = ended.length - Math.min(ended.length, ENDED_MAX);
  return { workers: [...kept, ...ended.slice(0, ENDED_MAX)], ...(moreGoing ? { moreGoing } : {}), ...(more ? { more } : {}) };
}

/** The `status` tool: this manager's workers by beat health, and how full its context is. Reads files, not the host. */
export function statusTool(d: { managerId: string }): McpTool {
  return {
    name: "status",
    description: "Your workers' health from their heartbeats (state, minutes idle, last tool) and your context fill percent. Shows those still going and the last 10 ended. Works when the host is down.",
    inputSchema: { type: "object", properties: {} },
    async handler() {
      const key = process.env[HOST_SESSION_ENV] || d.managerId;
      const now = Date.now();
      try {
        const workers = [...readBeats(key)].map(([id, b]) => {
          const h = workerHealth(b, now);
          return { id, type: b.type, state: h.state, idleMin: Math.floor(h.idleMs / 60_000), lastTool: b.tool?.slice(0, TOOL_CHARS) ?? null };
        });
        return toolOk(JSON.stringify({ ...trim(workers), contextPct: contextPct(key) }));
      } catch (err) {
        return toolError(`status failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    },
  };
}
