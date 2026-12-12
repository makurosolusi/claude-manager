import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { entries, readRange } from "../managers/subagent.read.ts";
import { beatDir, validBeatId, writeBeatFile } from "../policy/heartbeat.ts";
import { budgetFor } from "./budget.rules.ts";
import { briefCapMs, type DeclaredPlan } from "./watchdog.expect.ts";
import { DEFAULT_TIME_CAP_MIN, ROLE_TIME_CAP_MIN } from "./watchdog.rules.ts";

// What a worker promised in the first lines of its first message:
//   PLAN: <step 1>; <step 2>; <step 3>
//   EXPECT: <N> min, <N>k tokens
// Parsed deterministically from its own transcript, clamped, and kept host-side as heartbeat/<key>/<agentId>.plan.json.
// A missing or malformed plan is `null`: the role's defaults apply, as before.

const MIN = 60_000;
/** Bytes read from the start of the worker transcript, and characters of its first text searched. */
export const PLAN_READ_MAX_BYTES = 64 * 1024;
const TEXT_MAX = 2000;
const STEPS_MAX = 8;
const STEP_MAX = 120;
/** A plan may only tighten: its time stays within the role cap (or the brief cap), its tokens within the role budget. */
export const PLAN_MIN_MS = 5 * MIN;
export const PLAN_CAP_FACTOR = 1;
/** The smallest token budget a plan may declare; the largest is this factor times the role budget. */
export const PLAN_MIN_TOKENS = 20_000;
export const PLAN_TOKEN_FACTOR = 1;
/** Decisions remembered in memory; past it the map starts over (the plan file answers again). */
const DECIDED_MAX = 500;

const PLAN_RE = /^[ \t]*PLAN:[ \t]*(.+)$/im;
const EXPECT_RE = /^[ \t]*EXPECT:[ \t]*(.+)$/im;
const MIN_RE = /(\d+(?:\.\d+)?)\s*(?:min(?:ute)?s?|m)\b/i;
const TOK_RE = /(\d+(?:\.\d+)?)\s*k\s*(?:tokens?)?/i;

export interface RawPlan { steps: string[]; expectedMin?: number; tokens?: number }

/** The PLAN/EXPECT a text declares, or null when there is no usable EXPECT (steps alone do not judge anything). */
export function parseDeclared(text: string): RawPlan | null {
  const head = text.slice(0, TEXT_MAX);
  const exp = EXPECT_RE.exec(head)?.[1];
  if (!exp) return null;
  const min = MIN_RE.exec(exp)?.[1];
  const tok = TOK_RE.exec(exp)?.[1];
  const expectedMin = min ? Number(min) : undefined;
  const tokens = tok ? Math.round(Number(tok) * 1000) : undefined;
  if (!(expectedMin && expectedMin > 0) && !(tokens && tokens > 0)) return null;
  const steps = (PLAN_RE.exec(head)?.[1] ?? "").split(";").map((s) => s.trim().slice(0, STEP_MAX)).filter(Boolean).slice(0, STEPS_MAX);
  return { steps, ...(expectedMin && expectedMin > 0 ? { expectedMin } : {}), ...(tokens && tokens > 0 ? { tokens } : {}) };
}

/** The promise within bounds: time 5 min .. the role cap and never above the brief's `time cap:`; tokens up to the role budget. */
export function clampPlan(raw: RawPlan, role: string, brief: string | null | undefined, at: string): DeclaredPlan {
  const briefCap = briefCapMs(brief);
  const max = Math.min(PLAN_CAP_FACTOR * (ROLE_TIME_CAP_MIN[role] ?? DEFAULT_TIME_CAP_MIN) * MIN, briefCap ?? Infinity);
  return {
    steps: raw.steps, at, replans: 0,
    ...(raw.expectedMin ? { expectedMs: Math.min(Math.max(raw.expectedMin * MIN, PLAN_MIN_MS), max) } : {}),
    ...(raw.tokens ? { tokens: Math.min(Math.max(raw.tokens, PLAN_MIN_TOKENS), PLAN_TOKEN_FACTOR * budgetFor(role)) } : {}),
  };
}

/** The first assistant text of a worker transcript, from a bounded read of its start; null while it has said nothing. */
export function firstAssistantText(path: string): string | null {
  const { text } = readRange(path, "start", PLAN_READ_MAX_BYTES);
  for (const e of entries(text, false)) {
    if (e.type !== "assistant" || !Array.isArray(e.message?.content)) continue;
    const t = e.message.content.filter((b: { type?: string }) => b?.type === "text").map((b: { text?: unknown }) => String(b.text ?? "")).join("\n").trim();
    if (t) return t;
  }
  return null;
}

const planFile = (key: string, agentId: string) => join(beatDir(key), `${agentId}.plan.json`);
const decided = new Map<string, DeclaredPlan | null>();

function readPlanFile(path: string): DeclaredPlan | null {
  try {
    const v = JSON.parse(readFileSync(path, "utf8")) as DeclaredPlan | null;
    return v && typeof v === "object" ? v : null;
  } catch (err) {
    throw new Error(`read plan ${path}: ${(err as Error).message}`, { cause: err });
  }
}

/**
 * The worker's declared plan: read once from its transcript when it has its first text, written once to `<agentId>.plan.json`
 * and remembered. Returns null while it has said nothing, and for a missing or malformed plan. Throws with context on I/O errors.
 */
export function declarePlan(key: string, agentId: string, transcriptPath: string | null, role: string, brief: string | null, now = Date.now()): DeclaredPlan | null {
  const id = `${key}/${agentId}`;
  if (decided.has(id)) return decided.get(id)!;
  if (!validBeatId(key) || !validBeatId(agentId)) return null;
  const file = planFile(key, agentId);
  const remember = (p: DeclaredPlan | null) => {
    if (decided.size >= DECIDED_MAX) decided.clear();
    decided.set(id, p);
    return p;
  };
  if (existsSync(file)) return remember(readPlanFile(file));
  const text = transcriptPath ? firstAssistantText(transcriptPath) : null;
  if (text === null) return null;
  const raw = parseDeclared(text);
  const plan = raw ? clampPlan(raw, role, brief, new Date(now).toISOString()) : null;
  if (plan) writeBeatFile(key, `${agentId}.plan.json`, JSON.stringify(plan));
  return remember(plan);
}
