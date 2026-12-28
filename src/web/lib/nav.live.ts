import { words } from "../../lang/lang.ts";
import type { ManagerRow } from "../../server/managers.types.ts";
import { isRunning } from "./presence.menu.ts";
import { INBOX_PATH } from "./shell.routes.ts";

const SAY = words(
  { working: "working", live: "live", needsYou: (n: number) => (n === 1 ? "needs you" : "need you") },
  { working: "bekerja", live: "aktif", needsYou: () => "menunggu Anda" },
);

/** What a sidebar item shows beside its label: how many, in which words, and whether work is running now (the dot pulses). */
export interface NavLive { count: number; word: string; pulse: boolean }

export interface NavLiveInput {
  managers: readonly ManagerRow[];
  now: number;
  /** Live browser sessions. */
  browser: number;
  /** Conversations that need the owner (inbox.view.ts needsCount). */
  messages?: number;
  /** An agent is using the Mac. */
  desktop?: boolean;
}

/** Live count per nav path, left out at zero. Workspace = managers working now; Browser = live sessions; Inbox = conversations that need the owner (never feedback); Mouse & keyboard = one while an agent uses the Mac. Other pages show no running count. */
export function navLive(i: NavLiveInput): Record<string, NavLive> {
  const working = i.managers.filter((m) => isRunning(m, i.now)).length;
  const t = SAY();
  const all: Record<string, NavLive> = {
    "/workspace": { count: working, word: t.working, pulse: true },
    "/browser": { count: i.browser, word: t.live, pulse: true },
    "/desktop": { count: i.desktop ? 1 : 0, word: t.working, pulse: true },
    [INBOX_PATH]: { count: i.messages ?? 0, word: t.needsYou(i.messages ?? 0), pulse: false },
  };
  return Object.fromEntries(Object.entries(all).filter(([, v]) => v.count > 0));
}
