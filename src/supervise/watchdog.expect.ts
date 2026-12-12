import { CMD_CLASS_MS, DEFAULT_TIME_CAP_MIN, LONG_CMD_FACTOR, LONG_CMD_MIN_MS, ROLE_TIME_CAP_MIN } from "./watchdog.rules.ts";

// How long a worker, or one of its commands, is expected to take. Pure.

const MIN = 60_000;
const CAP_RE = /\btime cap:\s*(\d+(?:\.\d+)?)\s*(h|hours?|m|mins?|minutes?)\b/i;
const DOWNLOAD_RE = /\b(curl|wget|aria2c|rsync|scp|git (clone|fetch|pull|lfs)|docker (pull|build)|(npm|bun|pnpm|yarn|pip3?|uv|cargo|brew|apt(-get)?) (install|add|i)\b|huggingface-cli|hf download)/i;
const TEST_RE = /\b(bun (test|run (test|build|typecheck))|jest|vitest|pytest|go (test|build)|cargo (test|build)|npm (test|run)|tsc|make)\b/i;

/** A worker's own declared plan (`plan.declare.ts` parses PLAN/EXPECT from its first message): expected time and work tokens, already clamped. */
export interface DeclaredPlan { expectedMs?: number; tokens?: number; steps?: string[]; at?: string; replans?: number }

/** The `time cap: N min|h` a brief declares, in ms, or null. */
export function briefCapMs(brief: string | null | undefined): number | null {
  const m = brief ? CAP_RE.exec(brief) : null;
  if (!m) return null;
  const n = Number(m[1]) * (m[2]!.toLowerCase().startsWith("h") ? 60 : 1) * MIN;
  return n > 0 ? n : null;
}

/** Expected duration of a worker: a declared plan, else `time cap:` in its brief, else its role's default. */
export function expectedMs(role: string, brief?: string | null, plan?: DeclaredPlan | null): number {
  if (plan?.expectedMs && plan.expectedMs > 0) return plan.expectedMs;
  return briefCapMs(brief) ?? (ROLE_TIME_CAP_MIN[role] ?? DEFAULT_TIME_CAP_MIN) * MIN;
}

export type CmdClass = keyof typeof CMD_CLASS_MS;

/** A command's class: a download (network), a test or build, or other. */
export const cmdClass = (cmd: string): CmdClass => (DOWNLOAD_RE.test(cmd) ? "download" : TEST_RE.test(cmd) ? "test" : "other");

/** How long a command may run before it counts as a long command. */
export const longCmdMs = (cmd: string): number => Math.max(LONG_CMD_FACTOR * CMD_CLASS_MS[cmdClass(cmd)], LONG_CMD_MIN_MS);
