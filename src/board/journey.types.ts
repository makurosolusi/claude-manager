// The journey of one owner request, built on the host from tasks.db (T-606 group C). Plain data; the web card only renders it.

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
}

/** Time left in whole minutes from measured run times; `partial` = at least (some step has too few measured runs). */
export interface JourneyEta { minMin: number; maxMin: number; partial: boolean }

export interface Journey {
  requestId: number;
  title: string;
  /** The owner's own words (≤ ASKED_MAX characters). */
  asked: string;
  askedAt: number;
  state: "working" | "waiting" | "done" | "stuck";
  steps: JourneyStep[];
  done: number;
  total: number;
  /** null = no measured run times yet. */
  eta: JourneyEta | null;
  /** What waits on the owner, in plain words. */
  waiting: string[];
  /** Newest first. */
  events: JourneyEvent[];
  updatedAt: number;
}

/** Measured run times of one role over the stats window. */
export interface RoleTime { runs: number; medianMs: number; p90Ms: number }

export const ASKED_MAX = 160;
export const JOURNEY_EVENTS_MAX = 30;
/** Open requests and recently done requests shown. */
export const JOURNEYS_OPEN_MAX = 3;
export const JOURNEYS_DONE_MAX = 2;
/** A done request stays on the card this long. */
export const JOURNEY_DONE_KEEP_MS = 24 * 60 * 60_000;
/** A role needs this many measured runs before its time is not marked "at least". */
export const ETA_MIN_RUNS = 3;
