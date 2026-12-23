import type { Database } from "bun:sqlite";
import { withoutMarks } from "../attachments/picture.marks.ts";
import { upgradedGlobal } from "../brain/brain.global.store.ts";
import { readUsage } from "../brain/brain.global.read.ts";
import { layersFor } from "../brain/brain.inject.ts";
import { approvalOf } from "../brain/brain.profile.ts";
import { readBrain } from "../brain/brain.store.ts";
import { CliError } from "../cli.error.ts";
import type { HostHandlers } from "../host/host.socket.ts";
import type { ManagerRecord } from "../host/host.types.ts";
import { listJobs, MAX_LIMIT as JOBS_MAX } from "../jobs/job.store.ts";
import { redactSecrets } from "../policy/secret.redact.ts";
import { isPrivate as privateFolder } from "../projects/projects.private.ts";
import { sinceState } from "../since/since.away.ts";
import { plainTitle } from "../since/since.facts.ts";
import { INBOX_KEEP_MS } from "../tasks/tasks.types.ts";
import { act, alike, habitsIn, keyOf, NO_OFFERS, pick, type Offers } from "./habits.rules.ts";
import { SUGGESTION_ACTS, type HabitsVerbs, type OwnRule, type ScheduleSuggestion, type Suggestion } from "./habits.types.ts";

// The host side of the one quiet suggestion and of "Follows 3 of your rules". It reads what the app keeps already (his own messages,
// his schedules, his approved notes): no model call, nothing sent, no manager told. An old request is only text on his page.

const OFFERS_KEY = "habits";
const HIDE_ID = /^hide:[a-z]{2,20}$/;
const ID_MAX = 1000;

export interface HabitsDeps {
  /** tasks.db; null when it could not be opened: then nothing is suggested. */
  db: Database | null;
  managers: () => readonly Pick<ManagerRecord, "id" | "brainKey">[];
  /** Test seams. */
  now?: () => number;
  isPrivate?: (cwd: string) => boolean;
}

export function startHabits(d: HabitsDeps): { handlers: Pick<HostHandlers, keyof HabitsVerbs> } {
  const { db } = d;
  const now = d.now ?? Date.now;
  const isPrivate = d.isPrivate ?? privateFolder;
  const state = db && sinceState(db);
  const offers = (): Offers => { const text = state!.get(OFFERS_KEY); return text ? (JSON.parse(text) as Offers) : NO_OFFERS; };

  /** His own messages only: "backfill" rows are read from old chats, and the inbox holds nothing of jobs, helpers or other devices. */
  const asked = () => db!.query<{ text: string; at: number; cwd: string; state: string }, [number]>(
    "SELECT text, at, cwd, state FROM task_inbox WHERE channel IN ('web', 'telegram') AND state IN ('open', 'filed') AND at > ?").all(now() - INBOX_KEEP_MS)
    .filter((r) => redactSecrets(r.text) === r.text && !isPrivate(r.cwd))
    .map((r) => ({ at: r.at, text: withoutMarks(r.text), project: r.cwd, filed: r.state === "filed" }));

  async function schedules(): Promise<ScheduleSuggestion[]> {
    const habits = habitsIn(asked(), now());
    if (!habits.length) return [];
    const planned = (await listJobs({ limit: JOBS_MAX })).items.map((j) => keyOf(j.brief));
    return habits.filter((h) => !planned.some((k) => alike(k, h.key)))
      .map((h) => ({ id: h.key, kind: "schedule", title: plainTitle(h.text), rhythm: h.rhythm, weekday: h.weekday, at: h.at, project: h.project, brief: h.text }));
  }
  const candidates = async (hide: string | undefined): Promise<Suggestion[]> =>
    [...await schedules(), ...(hide && HIDE_ID.test(hide) ? [{ id: hide, kind: "hide" as const, widget: hide.slice("hide:".length) }] : [])];

  return {
    handlers: {
      "habits.get": async (a) => (state ? pick(offers(), await candidates(a?.unused === undefined ? undefined : `hide:${a.unused}`), now()) : null),
      "habits.act": async (a) => {
        if (typeof a?.id !== "string" || a.id.length > ID_MAX || !SUGGESTION_ACTS.includes(a.act)) throw new CliError(`send { id, act }, act one of ${SUGGESTION_ACTS.join(", ")}`);
        if (!state) return { ok: false };
        const list = a.act === "shown" ? await candidates(a.id) : [];
        const next = act(offers(), a.id, a.act, list, now()); // read after the wait: two pages at once
        if (next) state.set(OFFERS_KEY, JSON.stringify(next));
        return { ok: next !== null };
      },
      "habits.rules": (a): OwnRule[] => {
        const m = d.managers().find((x) => x.id === a?.managerId);
        if (!m) return [];
        // Only what the start of a chat really carries: a rule left out for room is not followed.
        return layersFor(readBrain(m.brainKey), upgradedGlobal(), readUsage(m.brainKey), now()).global.filter((i) => approvalOf(i).by === "owner").map((i) => ({ id: i.id, text: i.text }));
      },
    },
  };
}
