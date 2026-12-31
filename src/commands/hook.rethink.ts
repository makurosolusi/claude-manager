import { hostCallOnce } from "../host/host.once.ts";
import { beatKey } from "../policy/heartbeat.ts";
import type { HookInput, PolicyResult } from "../policy/policy.types.ts";
import { LIGHT_FIRST_RULE, type RethinkCheckArgs } from "../rethink/rethink.verbs.ts";

// The hook's question to the host before a manager starts a coder or debugger, or sends an ended worker back to work. Loaded
// for those calls only (`asksRethink` in hook.command.ts). The host decides; no answer in time means the call goes ahead.

/** Audit row and rule id of the denial; one for light work names its own rule. */
const RETHINK_ROW = "verify";
const RETHINK_RULE = "rethink.hold";
/** Longest wait for the host; an ordinary answer takes a few ms. */
const RETHINK_WAIT_MS = 1500;
/** The task line and the way named in a brief stand near its top; the host drops a line over 1 MiB. */
const TEXT_MAX = 100_000;

const text = (v: unknown): string => (typeof v === "string" ? v.slice(0, TEXT_MAX) : "");

function question(input: HookInput, managerId: string): RethinkCheckArgs {
  const ti = (input.tool_input && typeof input.tool_input === "object" ? input.tool_input : {}) as Record<string, unknown>;
  return input.tool_name === "SendMessage"
    ? { managerId, to: text(ti.to), message: text(ti.message) }
    : { managerId, role: text(ti.subagent_type), brief: text(ti.prompt), description: text(ti.description) };
}

/** `result`: the denial. `tell`: what the fresh worker is told at its start (spawn.brief.ts keeps it). Rejects when the host gives no answer. */
export async function rethinkCheck(input: HookInput, env: Record<string, string | undefined>): Promise<{ result?: PolicyResult; tell?: string }> {
  const managerId = beatKey(input, env);
  if (!managerId) return {};
  const answer = await hostCallOnce<{ held?: unknown; rule?: unknown; tell?: unknown } | null>({ verb: "rethink.check", args: question(input, managerId) }, { timeoutMs: RETHINK_WAIT_MS });
  if (typeof answer?.held === "string" && answer.held) return { result: { decision: "deny", row: RETHINK_ROW, cap: null, rule: answer.rule === LIGHT_FIRST_RULE ? LIGHT_FIRST_RULE : RETHINK_RULE, reason: answer.held } };
  return typeof answer?.tell === "string" && answer.tell ? { tell: answer.tell } : {};
}
