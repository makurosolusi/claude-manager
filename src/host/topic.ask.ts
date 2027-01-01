import type { Database } from "bun:sqlite";
import { explicitRef } from "../tasks/tasks.link.ts";
import { parentOf } from "../tasks/tasks.mirror.ts";
import { OPEN_STATUSES } from "../tasks/tasks.types.ts";
import type { UiEvent } from "./chat.events.ts";
import { isRefusal } from "./host.condense.turns.ts";

// The manager is asked to name the request when a note of its came without one (docs/plans/topic-every-bubble-t2764.md, decision 6).
// Only `message` events are its own words: a helper's lines are `worker` events (chat.events.ts).

export const NAME_IT = '[claude-manager] Your last note reached the owner without its request ("Topic not named"). Start every note with its [T-n], or [re:…] for a message of his that is no request, and keep it under 200 characters: Claude Code rewrites a longer note between steps and drops its marker. Begin the `description` of your next call with T-n too.';
/** One chat gets the line at most this often. */
export const ASK_EVERY_MS = 10 * 60_000;

type Message = Extract<UiEvent, { type: "message" }>;

const SAYS = ["description", "prompt", "message", "summary"] as const;
const CLOSES: ReadonlySet<string> = new Set(["mcp__cm__tasks_close", "mcp__cm__request_file"]);

/** Whether a call's input names a task. */
function callNames(name: string, input: unknown): boolean {
  const i = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const said = SAYS.map((k) => i[k]).filter((v) => typeof v === "string").join("\n");
  if ([explicitRef(said), parentOf(said)].some((ref) => ref && "id" in ref)) return true;
  return Number.isInteger(i.into) || Number.isInteger(i.task) || (CLOSES.has(name) && Array.isArray(i.ids) && i.ids.length > 0);
}

/** Whether the event says what it is about: its own markers, or a call that names a task. Pure. */
export const namesTopic = (ev: Message): boolean => !!ev.marks?.length || !!ev.refs?.length || ev.toolUses.some((t) => callNames(t.name, t.input));

/** Whether `managerId` has an open request of the owner's. */
export const hasOpenRequest = (db: Database, managerId: string): boolean =>
  !!db.query(`SELECT 1 FROM tasks WHERE manager_id = ? AND kind = 'request' AND source = 'owner' AND status IN (${OPEN_STATUSES.map(() => "?").join()}) LIMIT 1`)
    .get(managerId, ...OPEN_STATUSES);

export interface TopicAskDeps {
  openRequest: (managerId: string) => boolean;
  alert: (managerId: string, text: string) => void;
  /** ms. */
  now: () => number;
}

/**
 * Watches each chat's messages. Claude Code sends every block of a message as its own event with the same `msgId`, so a message is
 * judged only when the next one begins or the turn ends: its calls may still name the task.
 */
export function topicAsk(d: TopicAskDeps) {
  const open = new Map<string, { msgId: string; said: boolean; named: boolean }>();
  const asked = new Map<string, number>();

  const ask = (id: string): void => {
    const at = d.now();
    if (at - (asked.get(id) ?? -Infinity) < ASK_EVERY_MS || !d.openRequest(id)) return;
    d.alert(id, NAME_IT);
    asked.set(id, at);
  };

  return {
    see(id: string, ev: UiEvent): void {
      if (ev.type !== "message" && ev.type !== "turn_end") return;
      let msg = open.get(id);
      const done = msg && (ev.type === "turn_end" || ev.msgId !== msg.msgId) ? msg : undefined;
      if (done) {
        open.delete(id);
        msg = undefined;
      }
      if (ev.type === "message" && ev.error === undefined && !isRefusal(ev)) {
        msg ??= { msgId: ev.msgId, said: false, named: false };
        msg.said ||= !!ev.text.trim();
        msg.named ||= namesTopic(ev);
        open.set(id, msg);
      }
      if (done?.said && !done.named) ask(id);
    },
    drop(id: string): void {
      open.delete(id);
      asked.delete(id);
    },
  };
}
