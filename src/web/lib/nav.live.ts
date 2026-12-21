import type { ManagerRow } from "../../server/managers.types.ts";
import { isRunning } from "./presence.menu.ts";
import { INBOX_PATH } from "./shell.routes.ts";

/** What a sidebar item shows beside its label: how many, in which words, and whether work is running now (the dot pulses). */
export interface NavLive { count: number; word: string; pulse: boolean }

export interface NavLiveInput {
  managers: readonly ManagerRow[];
  now: number;
  /** Live browser sessions. */
  browser: number;
  /** Friends' messages that wait for the owner's review. */
  messages?: number;
  /** New feedback reports (the local count), added to the Inbox. */
  feedback?: number;
}

/** Live count per nav path, left out at zero. Workspace = managers working now; Browser = live sessions; Messages = waiting for review. Other pages show no running count. */
export function navLive(i: NavLiveInput): Record<string, NavLive> {
  const working = i.managers.filter((m) => isRunning(m, i.now)).length;
  const all: Record<string, NavLive> = {
    "/workspace": { count: working, word: "working", pulse: true },
    "/browser": { count: i.browser, word: "live", pulse: true },
    [INBOX_PATH]: { count: (i.messages ?? 0) + (i.feedback ?? 0), word: "waiting", pulse: false },
  };
  return Object.fromEntries(Object.entries(all).filter(([, v]) => v.count > 0));
}
