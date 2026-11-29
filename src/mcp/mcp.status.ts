import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { appDir } from "../app.paths.ts";
import { HOST_SESSION_ENV } from "../host/host.owned.ts";
import { readBeats, workerHealth } from "../policy/heartbeat.ts";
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

/** The `status` tool: this manager's workers by beat health, and how full its context is. Reads files, not the host. */
export function statusTool(d: { managerId: string }): McpTool {
  return {
    name: "status",
    description: "Your workers' health from their heartbeats (state, minutes idle, last tool) and your context fill percent. Works when the host is down.",
    inputSchema: { type: "object", properties: {} },
    async handler() {
      const key = process.env[HOST_SESSION_ENV] || d.managerId;
      const now = Date.now();
      try {
        const workers = [...readBeats(key)].map(([id, b]) => {
          const h = workerHealth(b, now);
          return { id, type: b.type, state: h.state, idleMin: Math.floor(h.idleMs / 60_000), lastTool: b.tool ?? null };
        });
        return toolOk(JSON.stringify({ workers, contextPct: contextPct(key) }));
      } catch (err) {
        return toolError(`status failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    },
  };
}
