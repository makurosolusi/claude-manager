// Warnings he closed: kept by chat and code (the words may change), until the warning itself is gone.
import { useEffect, useState } from "react";
import type { HealthItem } from "../../server/managers.types.ts";
import { dismissedMark } from "./dismissed.ts";

/** Where the chat stands still the warning is the way on, so it stays: these codes, and every error. */
const STAYS = new Set([
  "message-unsent", "crash-loop", "crash-unsafe", "crash-resuming", "crashed", "startup-failed", "host-restart", "bg-session", "missing-transcript", "session-missing",
  "connection-waiting", "connection-failed-terminal", "budget-paused",
]);
export const isClosable = (h: Pick<HealthItem, "code" | "severity">): boolean => h.severity !== "error" && !STAYS.has(h.code);

/** `since` names the episode, where the warning has one: the next time it happens it is not the closed one. */
const nameOf = (chat: string, h: HealthItem): string => `${chat} ${h.code}${h.facts?.since ? ` ${String(h.facts.since)}` : ""}`;

/** The oldest beyond this many are forgotten. */
const KEPT_MAX = 100;
const mark = dismissedMark("browser", "cm.health.closed");
/** Stands in when the browser keeps nothing (storage blocked). */
let held: string[] = [];

function read(): string[] {
  const raw = mark.get();
  if (raw === null) return held;
  try {
    const list: unknown = JSON.parse(raw);
    return Array.isArray(list) ? (list as string[]) : [];
  } catch {
    return []; // an unreadable list means nothing is closed
  }
}
function write(list: string[]): void {
  held = list.slice(-KEPT_MAX);
  mark.set(JSON.stringify(held));
}

/**
 * `health` must be all of the chat's warnings, read from a loaded chat: one that is missing from it is forgotten, so it
 * shows again the next time it happens.
 */
export function useClosedHealth(chat: string, health: readonly HealthItem[]) {
  const [, redraw] = useState(0);
  const names = health.map((h) => nameOf(chat, h)).join("\n");
  useEffect(() => {
    const present = new Set(names.split("\n"));
    const list = read();
    const kept = list.filter((x) => !x.startsWith(`${chat} `) || present.has(x));
    if (kept.length !== list.length) write(kept);
  }, [chat, names]);
  const closed = new Set(read());
  return {
    shows: (h: HealthItem): boolean => !isClosable(h) || !closed.has(nameOf(chat, h)),
    close: (code: string): void => {
      const item = health.find((h) => h.code === code);
      if (!item) return;
      const name = nameOf(chat, item);
      write([...read().filter((x) => x !== name), name]);
      redraw((n) => n + 1);
    },
  };
}
