import type { Caller } from "../control/control.caller.ts";
import { toolError, toolOk, type McpTool } from "./mcp.server.ts";

// The `sleep` tool: a main manager turns the owner's sleep mode on, off or longer, within the limits of
// `assertAgentSleep` (managers scope, at most 24 h, a reason, a few changes an hour). Workers are denied by the hook.
// The app's code loads on the first call, so the server of a manager that never sleeps stays light.

const ACTIONS = ["status", "on", "extend", "off"] as const;

/** The state as one line, for `status` and after a change. */
async function describe(): Promise<string> {
  const [{ loadConfig }, { clockOf }] = await Promise.all([import("../config/config.store.ts"), import("../policy/policy.sleep.ts")]);
  const s = (await loadConfig()).policy?.sleep;
  if (!s) return "The owner is awake (sleep mode is off).";
  const by = s.by ? `, started by ${s.by === "cli" || s.by === "dashboard" ? "the owner" : s.by}` : "";
  return `Asleep until ${clockOf(s.until)}${by}${s.reason ? `. Reason: ${s.reason}` : ""}.`;
}

export function sleepTool(d: { managerId: string }): McpTool {
  const caller: Caller = { agent: true, id: d.managerId, by: `manager:${d.managerId}`.slice(0, 64) };
  return {
    name: "sleep",
    description:
      "The owner's sleep mode (managers keep working, and what would ask the owner is denied and queued). action status reads it. on starts it for you (default 8 h, at most 24 h; give for like 8h or until like 07:00) and extend lengthens a sleep a manager started; " +
      "off wakes it, any sleep. on, extend and off need a reason; at most 3 changes an hour. Only the owner may sleep longer, without an end, or cover every session. Never from a worker.",
    inputSchema: {
      type: "object",
      properties: {
        action: { enum: [...ACTIONS] }, for: { type: "string", description: "length, e.g. 90m or 8h" }, until: { type: "string", description: "HH:MM or an ISO time" },
        reason: { type: "string", maxLength: 200, description: "why, in one line; the owner sees it" },
      },
      required: ["action"],
    },
    async handler(args) {
      const action = String(args.action);
      if (!ACTIONS.includes(action as (typeof ACTIONS)[number])) return toolError(`sleep: unknown action "${action}". Use ${ACTIONS.join(", ")}.`);
      try {
        if (action === "status") return toolOk(await describe());
        const text = (k: string) => (typeof args[k] === "string" ? (args[k] as string) : undefined);
        const [{ changeSleep }, { sleepRoot }, { home }] = await Promise.all([import("../policy/sleep.control.ts"), import("../commands/policy.command.apply.ts"), import("../app.paths.ts")]);
        const reason = text("reason");
        const done = action === "off"
          ? await changeSleep({ action: "off", reason, caller })
          : await changeSleep({ action: "on", input: { until: text("until"), for: text("for"), projectDir: sleepRoot(home()), scope: "managers" }, reason, caller });
        return toolOk(`${await describe()}${done.notice ? ` ${done.notice}` : ""}`);
      } catch (err) {
        return toolError(`sleep: ${err instanceof Error ? err.message : String(err)}`);
      }
    },
  };
}
