import type { ManagerRow } from "../../server/managers.types.ts";
import { presenceOf } from "./bot.persona.ts";
import { managerStatus } from "./managers.status.ts";

/** What a sidebar item shows beside its label: how many, in which words, and whether work is running now (the dot pulses). */
export interface NavLive { count: number; word: string; pulse: boolean }

export interface NavLiveInput {
  managers: readonly ManagerRow[];
  now: number;
  /** Live browser sessions. */
  browser: number;
  /** Jobs that are active (scheduled or looping). */
  jobs: number;
}

/** Live count per nav path, left out at zero. Workspace = managers working now; Managers = working or waiting; Browser = live sessions; Jobs = active. */
export function navLive(i: NavLiveInput): Record<string, NavLive> {
  const presence = i.managers.map((m) => presenceOf(managerStatus(m, i.now, m.workers ?? 0).key));
  const working = presence.filter((p) => p === "working").length;
  const on = working + presence.filter((p) => p === "waiting").length;
  const all: Record<string, NavLive> = {
    "/workspace": { count: working, word: "working", pulse: true },
    "/managers": { count: on, word: "running", pulse: working > 0 },
    "/browser": { count: i.browser, word: "live", pulse: true },
    "/jobs": { count: i.jobs, word: "active", pulse: false },
  };
  return Object.fromEntries(Object.entries(all).filter(([, v]) => v.count > 0));
}
