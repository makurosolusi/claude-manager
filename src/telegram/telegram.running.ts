import type { UiEvent } from "../host/chat.events.ts";

/** The longest piece of the running turn's prompt quoted in the ack and the watchdog lines. */
const DOING_MAX = 80;

export interface RunningTurns {
  /** Remembers what a manager's running turn was started by: a prompt that is not a tracked owner message; a turn end clears it. */
  note(managerId: string, ev: UiEvent): void;
  /** The running turn's prompt (shortened) and when it started; undefined when idle or unknown. */
  of(managerId: string): { text: string; at: number } | undefined;
}

/** Creates the tracker; `isOwnMessage(uuid)` tells a tracked owner message apart from the prompt that started a turn. */
export function createRunning(now: () => number, isOwnMessage: (uuid: string) => boolean): RunningTurns {
  const running = new Map<string, { text: string; at: number }>();
  return {
    note(managerId, ev) {
      if (ev.type === "turn_end") running.delete(managerId);
      else if (ev.type === "user" && !isOwnMessage(ev.uuid)) {
        const text = ev.text.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim().slice(0, DOING_MAX);
        if (text) running.set(managerId, { text, at: now() });
      }
    },
    of: (managerId) => running.get(managerId),
  };
}
