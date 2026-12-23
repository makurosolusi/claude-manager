import { useEffect, useState } from "react";
import type { SessionDetail } from "../../server/dashboard.types.ts";
import type { DivisionsResponse, DivisionView, PoolAgent } from "../../server/divisions.types.ts";
import type { WorkerStatus, WorkerView } from "../../host/workers.types.ts";
import { getJson, isNotFound } from "./api.client.ts";
import { modelChip } from "./divisions.team.ts";
import { jobOf } from "./divisions.view.ts";
import { botName } from "./bot.persona.ts";
import type { ToolCall } from "./managers.model.ts";
import type { TranscriptAgentCall } from "../../managers/transcript.read.ts";
import { startVisiblePoll } from "./poll.visible.ts";

// The team behind a Workspace chat: which division it runs, its bots and what each is doing. Pure helpers plus one hook;
// every number comes from data the dashboard already has (the divisions snapshot, the host's worker list, the synced session).

/** How often the bots' spend is read again while the page is visible (it comes from the background sync), in ms. */
export const TEAM_SPEND_POLL_MS = 30_000;

/** A bot's state in plain words. */
export type BotState = "idle" | "working" | "paused" | "done" | "stopped" | "failed";
const STATE_OF: Record<WorkerStatus, BotState> = { running: "working", stopping: "working", paused: "paused", stopped: "stopped", completed: "done", failed: "failed" };
/** A worker status in the Team view's words. */
export const botStateOf = (s: WorkerStatus): BotState => STATE_OF[s];

/** One bot of the team as the Team view and the faces row show it. */
export interface Bot {
  name: string;
  /** The name people call it ("Cody"); the Team card and list use it, as Running does. */
  nickname?: string;
  /** One-line purpose: the preset's tagline, else the agent's description. */
  job: string;
  /** The model it ran on in this chat, else its pinned model or tier. */
  model: string;
  state: BotState;
  /** Its latest worker in this chat (the running one first): the task, start time and the Stop/Resume target. */
  worker?: WorkerView;
  /** Spend in this chat so far; undefined until the background sync has seen it. */
  spendUsd?: number;
}

/** The division a chat's agent runs: `manager` is the Default division, `<id>-manager` that division; plain Claude has none. */
export const teamOf = (agent: string, items: readonly DivisionView[]): DivisionView | undefined => items.find((d) => d.agent === agent);

/** The worker that speaks for a role: a live one first, else the most recently started. */
function latestOf(type: string, workers: readonly WorkerView[]): WorkerView | undefined {
  const mine = workers.filter((w) => w.type === type);
  return mine.find((w) => w.status === "running" || w.status === "stopping" || w.status === "paused") ?? mine.toSorted((a, b) => b.startedAt.localeCompare(a.startedAt))[0];
}

/** Spend and models per agent type in one session, from the synced session detail. */
export function spendByType(detail: Pick<SessionDetail, "agents"> | undefined): Record<string, { usd: number; models: string[] }> {
  const out: Record<string, { usd: number; models: string[] }> = {};
  for (const a of detail?.agents ?? []) {
    if (!a.agent_type) continue;
    const cur = (out[a.agent_type] ??= { usd: 0, models: [] });
    cur.usd += a.cost_usd;
    cur.models = [...new Set([...cur.models, ...a.models])];
  }
  return out;
}

/** The roster in order, plus any other agent type a worker ran as in this chat; each with its live state, model and spend. */
export function botsOf(d: Pick<DivisionView, "roster">, pool: readonly PoolAgent[], workers: readonly WorkerView[] | null, spend: Record<string, { usd: number; models: string[] }>): Bot[] {
  const list = workers ?? [];
  const names = [...d.roster, ...new Set(list.map((w) => w.type).filter((t) => !d.roster.includes(t)))];
  return names.map((name) => {
    const p = pool.find((x) => x.name === name);
    const worker = latestOf(name, list);
    const s = spend[name];
    return {
      name, nickname: botName(name, pool), job: p ? jobOf(p) : "", worker,state: worker ? STATE_OF[worker.status] : "idle", spendUsd: s?.usd,
      model: s?.models.at(-1) ?? modelChip({ model: p?.model ?? null, tier: p?.tier ?? null, builtin: p?.kind === "builtin" }),
    };
  });
}

/** Workers running right now (the faces row above the composer). */
export const workingNow = (workers: readonly WorkerView[] | null): WorkerView[] => (workers ?? []).filter((w) => w.status === "running" || w.status === "stopping");

/** What the manager handed over in an Agent/Task call: the bot (its sub-agent type), the task in its own words and the worker's
 *  own name when the call gave one ("wkr-tester-qa-01"). Null for any other tool. */
export function delegationOf(t: Pick<ToolCall, "name" | "input">): { bot: string; task: string; worker?: string } | null {
  if (t.name !== "Agent" && t.name !== "Task") return null;
  const i = (t.input && typeof t.input === "object" ? t.input : {}) as Record<string, unknown>;
  const worker = typeof i.name === "string" && i.name ? i.name : undefined;
  return { bot: typeof i.subagent_type === "string" && i.subagent_type ? i.subagent_type : "general-purpose", task: typeof i.description === "string" ? i.description : "", ...(worker ? { worker } : {}) };
}

const ABS_PATH = /(?<![\w.~:/-])(?:~|[A-Za-z]:)?(?:[\\/][^\s\\/'"`]+){2,}/g;
/** A task line for display: in privacy mode each absolute or home path keeps only its last part ("…/hero.tsx"); URLs stay whole. */
export const taskText = (text: string, hidePaths: boolean | undefined): string =>
  hidePaths === false ? text : text.replace(ABS_PATH, (p) => (/^(?:~|[A-Za-z]:)?[\\/]/.test(p) ? `…/${p.split(/[\\/]/).at(-1)}` : p));

/**
 * Cards for a reloaded chat's earlier hand-offs (transcript Agent/Task calls), by call id: each matched to the host's worker by
 * call id, else (a terminal chat's workers carry no call id) the newest call of a type to that type's running worker. An
 * unmatched call ended before this list began: it shows as done.
 */
/** The newest running worker of a type that no call id names (a terminal chat's). */
const newestRunning = (type: string, workers: readonly WorkerView[]): WorkerView | undefined =>
  workers.filter((w) => w.type === type && !w.toolUseId && STATE_OF[w.status] === "working").toSorted((a, b) => b.startedAt.localeCompare(a.startedAt))[0];

export function earlierCalls(items: readonly { agents?: readonly TranscriptAgentCall[] }[], workers: readonly WorkerView[] | null): Map<string, { call: ToolCall; worker?: WorkerView }> {
  const calls = items.flatMap((m) => m.agents ?? []);
  const newest = new Map(calls.map((c) => [c.input.subagent_type || "general-purpose", c.id] as const));
  const out = new Map<string, { call: ToolCall; worker?: WorkerView }>();
  for (const c of calls) {
    const bot = c.input.subagent_type || "general-purpose";
    const worker = workers?.find((w) => w.toolUseId === c.id)
      ?? (newest.get(bot) === c.id ? newestRunning(bot, workers ?? []) : undefined);
    out.set(c.id, { call: { id: c.id, name: "Agent", input: c.input, status: "done" }, ...(worker ? { worker } : {}) });
  }
  return out;
}

/** Working bots first (the busiest news on top), the rest in roster order. */
export const workingFirst = (bots: readonly Bot[]): Bot[] => [...bots.filter((b) => b.state === "working"), ...bots.filter((b) => b.state !== "working")];

/** Context left in percent (0-100) from the share used; null while the host has not reported one. */
export const contextLeft = (usedPct: number | null | undefined): number | null => (usedPct === null || usedPct === undefined ? null : Math.max(0, Math.min(100, Math.round(100 - usedPct))));

/**
 * Reads a chat's synced session detail now, then again every TEAM_SPEND_POLL_MS while the page is visible (the poll itself
 * never calls on start, so without the first read the spend would read "no spend yet" for a whole interval). Returns the stop.
 */
export function startSpendPoll(sessionId: string, onDetail: (d: SessionDetail) => void, fetchJson: typeof getJson = getJson, poll: typeof startVisiblePoll = startVisiblePoll): () => void {
  let alive = true;
  // A chat the sync has not ingested yet is a 404: no spend to show yet, which the Team view says.
  const load = () => fetchJson<SessionDetail>(`/api/sessions/${encodeURIComponent(sessionId)}`).then((d) => { if (alive) onDetail(d); }, (e: unknown) => { if (!isNotFound(e)) throw e; });
  load().catch((e: unknown) => console.warn(`team spend unavailable for session ${sessionId}: ${e instanceof Error ? e.message : String(e)}`));
  const stop = poll(load, TEAM_SPEND_POLL_MS);
  return () => { alive = false; stop(); };
}

/** The divisions snapshot and this chat's synced session detail (spend per bot); the detail is polled while the page is visible. */
export function useTeamData(sessionId: string | undefined, enabled: boolean): { divisions?: DivisionsResponse; spend: ReturnType<typeof spendByType> } {
  const [divisions, setDivisions] = useState<DivisionsResponse>();
  const [detail, setDetail] = useState<SessionDetail>();
  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    getJson<DivisionsResponse>("/api/divisions").then((d) => alive && setDivisions(d), (e: unknown) => console.warn(`team unavailable: ${(e as Error).message}`));
    return () => { alive = false; };
  }, [enabled]);
  useEffect(() => {
    if (!enabled || !sessionId) return;
    return startSpendPoll(sessionId, setDetail);
  }, [enabled, sessionId]);
  return { divisions, spend: spendByType(detail) };
}
