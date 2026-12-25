// The journey of one owner request, built on the host from tasks.db (T-606 group C). Plain data; the web card only renders it.

import type { WorkView } from "./work.state.ts";

/** `work.state` in the card's own words: failed is "stuck". */
export type JourneyState = "working" | "waiting" | "done" | "stuck" | "paused" | "next";
export type JourneyStepState = "done" | "now" | "checking" | "next" | "waiting" | "stuck";

export interface JourneyStep {
  title: string;
  state: JourneyStepState;
  /** The helper's name or role, when known. */
  who?: string;
  startedAt?: number;
  endedAt?: number;
  /** Why it is stuck or waiting. */
  why?: string;
}

export interface JourneyEvent {
  at: number;
  text: string;
  tone: "info" | "success" | "warning" | "danger";
  /**
   * The same sentence as a key and its params, for the page to word in its own language; absent from an older host.
   * `done {what}`, `checking {what}`, `bounced {what}`, `stuck {what}`, `started {who, what}` (`who`: Checker | Builder | Helper).
   * `approval {what}` (what = the tool) is the sixth template; it words `Journey.waiting`, so no event carries it.
   */
  say?: { key: string; what?: string; who?: string };
}

/** Time left in whole minutes from measured run times; `partial` = at least (some step has too few measured runs). */
export interface JourneyEta { minMin: number; maxMin: number; partial: boolean }

export interface Journey {
  requestId: number;
  title: string;
  /** The owner's own words (≤ ASKED_MAX characters). */
  asked: string;
  askedAt: number;
  state: JourneyState;
  /** He put it off (`until`: when it comes back) or kept it (`until` null); the page words it in place of the state. */
  held?: { until: number | null };
  /** What is going on and why (`requestState`); absent from an older host. */
  work?: WorkView;
  /** Its own steps; a request without any that has started is its own single step. */
  steps: JourneyStep[];
  done: number;
  total: number;
  /** null = no measured run times yet, or nothing is moving (waiting, paused, stuck). */
  eta: JourneyEta | null;
  /** What waits on the owner, in plain words. */
  waiting: string[];
  /** Newest first. */
  events: JourneyEvent[];
  updatedAt: number;
  /** Absent when it cannot be told: a helper or a model without a recorded price, or no message of his on it. */
  cost?: RequestCost;
  /** Host to dashboard server only. */
  costRefs?: CostRefs;
}

/** What a request cost so far, from the recorded prices of its helpers and of the turns that worked on it; `about` = some of it was shared with other work. */
export interface RequestCost { usd: number; helpers: number; about: boolean }

/** One of the owner's messages in the chat, and when it came. */
export interface MessageRef { uuid: string; at: number }

/**
 * Where a request's cost is recorded. The host knows whose work it was, the dashboard server has the prices: it puts `cost` in
 * place of these (`src/server/request.cost.ts`), and they never reach the page.
 */
export interface CostRefs {
  /** The chat's Claude sessions. */
  sessions: string[];
  /** Every helper once. */
  agentIds: string[];
  helpers: number;
  /** His messages in the chat from the first one filed on it, in order: the chat's turns count for it from each `own` one to the next. */
  messages: (MessageRef & { own: boolean })[];
  /** When the request was closed; the turn after that is not its own. */
  endedAt: number | null;
  /** A helper or a turn also worked on something else. */
  shared: boolean;
}

/** What became of one message: not filed yet, else the request's state; `checking` = finished, being checked. */
export type FateState = "unfiled" | "checking" | "cancelled" | JourneyState;
export interface MessageFate extends MessageRef { state: FateState; /** The request it was filed under; absent while unfiled. */ task?: number; costRefs?: CostRefs; cost?: RequestCost }

/** The newest messages the board carries a fate for. */
export const FATES_MAX = 50;

/** Measured run times of one role over the stats window. */
export interface RoleTime { runs: number; medianMs: number; p90Ms: number }

export const ASKED_MAX = 160;
export const JOURNEY_EVENTS_MAX = 30;
/** Live requests shown; a finished or closed request is never shown (the closing reply in the chat says it is done). */
export const JOURNEYS_OPEN_MAX = 6;
/** Open requests read to find the live ones (a request left open after its work finished is skipped). */
export const JOURNEYS_SCAN_MAX = 20;
/** A role needs this many measured runs before its time is not marked "at least". */
export const ETA_MIN_RUNS = 3;
