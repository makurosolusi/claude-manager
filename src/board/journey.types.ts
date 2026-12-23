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
}

/** Measured run times of one role over the stats window. */
export interface RoleTime { runs: number; medianMs: number; p90Ms: number }

export const ASKED_MAX = 160;
export const JOURNEY_EVENTS_MAX = 30;
/** Live requests shown; a finished or closed request is never shown (the closing reply in the chat says it is done). */
export const JOURNEYS_OPEN_MAX = 3;
/** Open requests read to find the live ones (a request left open after its work finished is skipped). */
export const JOURNEYS_SCAN_MAX = 20;
/** A role needs this many measured runs before its time is not marked "at least". */
export const ETA_MIN_RUNS = 3;
