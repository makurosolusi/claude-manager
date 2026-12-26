import { readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { upgradedGlobal } from "../brain/brain.global.store.ts";
import { HYGIENE_SESSION } from "../brain/brain.hygiene.ts";
import { budgetUse } from "../brain/brain.inject.ts";
import { readLearn } from "../brain/brain.learn.owner.ts";
import { archivedIn } from "../brain/brain.ops.ts";
import { listBrains, readBrain, readHistory } from "../brain/brain.store.ts";
import type { BrainHistoryLine } from "../brain/brain.types.ts";
import { lessonsPath, prune, readLessons } from "../lessons/lessons.store.ts";
import type { Lesson } from "../lessons/lessons.types.ts";
import { readTrack } from "../verify/verify.track.ts";
import type { TrackLine } from "../verify/verify.types.ts";
import { LEARN_WINDOW_DAYS, type LearningStats } from "./learn.types.ts";

// The Learning card's numbers (T-510 task D): is the manager getting smarter? Each trend compares the last LEARN_WINDOW_DAYS
// days with the same span before. Read-only, no model call; it reads `_learn.json`, the lessons files, the track record, the
// brains and their history. Fields later tasks add (a lesson's `injectedAt`/`hitsAfter`) are optional: absent reads as null.

const WINDOW_MS = LEARN_WINDOW_DAYS * 24 * 3600_000;
/** History lines read per brain (newest first): enough for the archive and two weeks of clean-ups. */
const HISTORY_LINES = 500;
/** History ops that tidy a note (a clean-up's merge is an update plus removes). */
const TIDY_OPS = new Set(["update", "remove", "done"]);

/** A lesson with the fields task C adds; both optional until it lands. */
type LessonSeen = Lesson & { injectedAt?: string; hitsAfter?: number };

const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));
/** 0 = this window, 1 = the one before, -1 = older or in the future. */
const windowOf = (iso: string, now: number): number => {
  const age = now - Date.parse(iso);
  return age >= 0 && age < WINDOW_MS ? 0 : age >= WINDOW_MS && age < 2 * WINDOW_MS ? 1 : -1;
};

function ownerStats(now: number): LearningStats["owner"] {
  const captured = readLearn().captured;
  const global = upgradedGlobal();
  const has = (list: { id: string }[] | undefined, id: string) => !!list?.some((i) => i.id === id);
  const inWindow = (w: number) => captured.filter((c) => windowOf(c.at, now) === w);
  const ours = captured.filter((c) => c.scope === "global");
  return {
    captured: inWindow(0).length,
    repeats: inWindow(0).filter((c) => c.repeats > 1).length,
    repeatsPrev: inWindow(1).filter((c) => c.repeats > 1).length,
    activeGlobal: ours.filter((c) => has(global?.items, c.id)).length,
    waiting: ours.filter((c) => has(global?.candidates, c.id)).length,
  };
}

/** Every lessons file in the lessons folder (none when the folder is missing). */
function allLessons(now: number): LessonSeen[] {
  const dir = dirname(lessonsPath("x"));
  let names: string[];
  try {
    names = readdirSync(dir).filter((n) => n.endsWith(".json"));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw new Error(`list lessons ${dir}: ${msg(err)}`, { cause: err });
  }
  return names.flatMap((n) => prune(readLessons(n, join(dir, n))?.items ?? [], now)).filter((l) => !l.droppedAt);
}

function lessonStats(now: number): LearningStats["lessons"] {
  const items = allLessons(now);
  const given = items.filter((l) => typeof l.injectedAt === "string");
  const reported = items.filter((l) => typeof l.hitsAfter === "number");
  return {
    active: items.length,
    injected: items.reduce((n, l) => n + (l.injected ?? 0), 0),
    hitsAfter: reported.length ? reported.reduce((n, l) => n + l.hitsAfter!, 0) : null,
    recurRate: given.length ? given.filter((l) => (l.hitsAfter ?? 0) > 0).length / given.length : null,
  };
}

/** Share of reports in window `w` whose claims held: a report counts once, wrong if any check found it wrong (as `trackLevel`). */
function accuracy(lines: readonly TrackLine[], now: number, w: number): { acc: number | null; n: number } {
  const wrong = new Map<string, boolean>();
  for (const t of lines) {
    if (t.source === "status" || t.outcome === "format" || windowOf(t.at, now) !== w) continue;
    wrong.set(t.rid, (wrong.get(t.rid) ?? false) || t.outcome === "wrong");
  }
  const n = wrong.size;
  return { acc: n ? [...wrong.values()].filter((x) => !x).length / n : null, n };
}

function workerStats(now: number): LearningStats["workers"] {
  const lines = readTrack();
  const cur = accuracy(lines, now, 0);
  return { acc: cur.acc, accPrev: accuracy(lines, now, 1).acc, n: cur.n };
}

/** Notes a clean-up (the hygiene actor, which consolidation also writes as) tidied in this window. */
const tidied = (lines: readonly BrainHistoryLine[], now: number): number =>
  lines.filter((l) => l.session === HYGIENE_SESSION && windowOf(l.ts, now) === 0).reduce((n, l) => n + (l.ops ?? []).filter((o) => TIDY_OPS.has(o.op)).length, 0);

function brainStats(now: number): LearningStats["brain"] {
  const global = upgradedGlobal();
  const rows = listBrains(); // newest first
  let live = global?.items.length ?? 0;
  let archived = global?.archived?.length ?? 0;
  let merged14d = 0;
  for (const row of rows) {
    const brain = readBrain(row.key);
    const history = readHistory(row.key, HISTORY_LINES);
    live += Object.values(row.counts).reduce((n, c) => n + c, 0);
    archived += archivedIn(history, brain).length;
    merged14d += tidied(history, now);
  }
  const newest = rows[0] ? budgetUse(readBrain(rows[0].key), now, global) : null;
  return {
    live,
    injectedChars: newest ? newest.global.used + newest.project.used : null,
    budgetChars: newest ? newest.global.max + newest.project.max : null,
    archived,
    merged14d,
  };
}

/** The Learning card's numbers at `now`. Throws with the part that failed. */
export function learningStats(now = new Date()): LearningStats {
  const t = now.getTime();
  const part = <T>(name: string, fn: () => T): T => {
    try {
      return fn();
    } catch (err) {
      throw new Error(`learning stats (${name}): ${msg(err)}`, { cause: err });
    }
  };
  return {
    at: now.toISOString(),
    owner: part("owner", () => ownerStats(t)),
    lessons: part("lessons", () => lessonStats(t)),
    workers: part("workers", () => workerStats(t)),
    brain: part("brain", () => brainStats(t)),
  };
}
