import type { ManagerRow } from "../../server/managers.types.ts";
import { isRunning, livePresence } from "./presence.menu.ts";

/** What a sidebar item shows beside its label: how many, in which words, and whether work is running now (the dot pulses). */
export interface NavLive { count: number; word: string; pulse: boolean }

export interface NavLiveInput {
  managers: readonly ManagerRow[];
  now: number;
  /** Live browser sessions. */
  browser: number;
  /** Jobs that are active (scheduled or looping). */
  jobs: number;
  /** Friends' messages that wait for the owner's review. */
  messages?: number;
}

/** Live count per nav path, left out at zero. Workspace = managers working now; Managers = working or waiting; Browser = live sessions; Jobs = active; Messages = waiting for review. */
export function navLive(i: NavLiveInput): Record<string, NavLive> {
  const working = i.managers.filter((m) => isRunning(m, i.now)).length;
  const on = working + i.managers.filter((m) => !isRunning(m, i.now) && livePresence(m, i.now) === "waiting").length;
  const all: Record<string, NavLive> = {
    "/workspace": { count: working, word: "working", pulse: true },
    "/managers": { count: on, word: "running", pulse: working > 0 },
    "/browser": { count: i.browser, word: "live", pulse: true },
    "/jobs": { count: i.jobs, word: "active", pulse: false },
    "/messages": { count: i.messages ?? 0, word: "waiting", pulse: false },
  };
  return Object.fromEntries(Object.entries(all).filter(([, v]) => v.count > 0));
}
