import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { maskText } from "../claude/secret.mask.ts";
import { superviseDir, type EpisodeLine } from "../supervise/episodes.log.ts";
import { ridOf } from "../verify/verify.types.ts";
import { readTrack, trackPath } from "../verify/verify.track.ts";
import type { TrackLine } from "../verify/verify.types.ts";
import { sharedTick } from "./lessons.shared.ts";
import { foldSpawnsTick } from "./lessons.spawn.ts";
import { emptyLessons, prune, readLessons, writeLessons } from "./lessons.store.ts";
import { type Lesson, type LessonKind, type LessonsFile, LESSON_TEXT_MAX } from "./lessons.types.ts";

// Host side: turns proven mistakes (`wrong` track lines) into short lessons per role and project. Text comes from a
// template and the claim kind only, never from a command, a report or a brief. Idempotent on the report id; a lesson
// is injected only once two different reports showed it (lessons.inject). Watchdog episodes are the second source (`learnFromLoops`, `learnFromWatch`).

const SRC_MAX = 20;
const claimText = (kind: string): string => `Your "${kind}" claim was contradicted by the transcript or a failing check before: run the ${kind} command yourself and report its real result, not a guess.`;

/** The lesson with `dedupe` in `items`, created (0 hits) when missing. */
function lessonFor(items: Lesson[], role: string, kind: LessonKind, dedupe: string, text: string, at: string): Lesson {
  let l = items.find((x) => x.dedupe === dedupe);
  if (!l) {
    l = { id: `l-${dedupe.replace(/\W+/g, "-")}`, role, kind, text: maskText(text).text.slice(0, LESSON_TEXT_MAX), dedupe, hits: 0, firstAt: at, lastAt: at, src: [], injected: 0 } satisfies Lesson;
    items.push(l);
  }
  return l;
}

/** One more hit from `ref` at `at`; a hit after the lesson was first injected also counts in `hitsAfter`. */
function addHit(l: Lesson, at: string, src: Lesson["src"][number]): void {
  l.hits++;
  if (l.injectedAt && at > l.injectedAt) l.hitsAfter = (l.hitsAfter ?? 0) + 1;
  l.lastAt = at > l.lastAt ? at : l.lastAt;
  l.src = [...l.src, src].slice(-SRC_MAX);
}

/** Folds the new `wrong` claims/check lines of one project into its file; returns the file and whether it changed. */
export function learnFromTrack(file: LessonsFile, lines: TrackLine[], now: number): { file: LessonsFile; changed: boolean } {
  const items = file.items.map((l) => ({ ...l, src: [...l.src] }));
  let cursor = file.cursor.track;
  let changed = false;
  for (const t of lines) {
    const at = Date.parse(t.at);
    if (!(at > file.cursor.track)) continue;
    cursor = Math.max(cursor, at);
    if (t.outcome !== "wrong" || !t.claim?.length) continue;
    for (const kind of t.claim) {
      const dedupe = `${t.role}|claim|${kind}`;
      if (items.find((x) => x.dedupe === dedupe)?.src.some((s) => s.ref === t.rid)) continue; // the same report seen again: no second hit
      addHit(lessonFor(items, t.role, "claim", dedupe, claimText(kind), t.at), t.at, { type: "track", ref: t.rid });
      changed = true;
    }
  }
  const pruned = prune(items, now);
  const out: LessonsFile = { v: 1, items: pruned, cursor: { ...file.cursor, track: cursor } };
  return { file: out, changed: changed || cursor !== file.cursor.track || pruned.length !== file.items.length };
}

const LOOP_TEXT = "You looped before (many steps with nothing new, or the same failure again): after two tries that fail the same way, write a new PLAN and change approach instead of repeating.";

/** Fixed text per watchdog episode kind that becomes a `watch` lesson (any step: the alert alone proves it). */
export const WATCH_TEXT: Record<string, string> = {
  overtime: "You ran far past your time estimate before: check the time cap against your EXPECT line and report PARTIAL with what is left instead of running on.",
  fulltest: "You ran the full test suite before when targeted tests would do: run only the tests of the changed files unless the brief orders the full suite.",
  reread: "You read the same files again and again before: read each file once, note the lines you need, and read only line ranges after that.",
  polling: "You polled or slept in a loop before: wait on one blocking command with a timeout instead of checking again and again.",
  "long-cmd": "A command of yours ran very long before: give it a timeout or run it in the background, and stop it when it will not finish.",
};

const isLoop = (e: EpisodeLine): boolean => e.kind === "loop" && e.step === "auto-stop";
const isWatch = (e: EpisodeLine): boolean => Object.hasOwn(WATCH_TEXT, e.kind);

/**
 * Folds the `kind` episodes of one project into its file. Template text only, one hit per report id (`ridOf(agentId)`)
 * and lesson, so a lesson is injected after two different workers showed it. The caller picks the project's episodes:
 * an episode line has the manager, not the project.
 */
function learnEpisodes(kind: "loop" | "watch", file: LessonsFile, lines: EpisodeLine[], now: number): { file: LessonsFile; changed: boolean } {
  const items = file.items.map((l) => ({ ...l, src: [...l.src] }));
  let changed = false;
  for (const e of lines) {
    if (!(kind === "loop" ? isLoop(e) : isWatch(e))) continue;
    const ref = ridOf(e.agentId);
    const dedupe = `${e.role}|${kind}|${e.kind}`;
    if (items.find((x) => x.dedupe === dedupe)?.src.some((s) => s.ref === ref)) continue;
    addHit(lessonFor(items, e.role, kind, dedupe, kind === "loop" ? LOOP_TEXT : WATCH_TEXT[e.kind]!, e.at), e.at, { type: "episode", ref });
    changed = true;
  }
  return { file: { ...file, items: prune(items, now) }, changed };
}

/** Loop auto-stops become the `loop` lesson. */
export const learnFromLoops = (file: LessonsFile, lines: EpisodeLine[], now: number) => learnEpisodes("loop", file, lines, now);
/** WATCH_TEXT episodes (any step) become one `watch` lesson per kind. */
export const learnFromWatch = (file: LessonsFile, lines: EpisodeLine[], now: number) => learnEpisodes("watch", file, lines, now);

/** Learns from every project's new track lines and writes the files that changed. Returns the projects written. */
export function learnAll(now = Date.now()): string[] {
  const byProject = new Map<string, TrackLine[]>();
  for (const t of readTrack()) if (t.project) byProject.set(t.project, [...(byProject.get(t.project) ?? []), t]);
  const written: string[] = [];
  for (const [project, lines] of byProject) {
    const file = readLessons(project) ?? emptyLessons();
    const r = learnFromTrack(file, lines, now);
    if (!r.changed) continue;
    writeLessons(project, r.file);
    written.push(project);
  }
  return written;
}

/** Most day files of the episode log a tick reads (the newest ones), and the most bytes of each. */
const EPISODE_DAYS = 7;
const EPISODE_FILE_MAX_BYTES = 2 * 1024 * 1024;

/** The newest EPISODE_DAYS day files of the episode log, oldest first. */
const episodeFiles = (): string[] => {
  const dir = superviseDir();
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((f) => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(f)).sort().slice(-EPISODE_DAYS).map((f) => join(dir, f));
};

const learned = (kind: string): boolean => kind === "loop" || Object.hasOwn(WATCH_TEXT, kind);

const parseEpisode = (raw: string): EpisodeLine | null => {
  try {
    const e = JSON.parse(raw) as EpisodeLine;
    return learned(e.kind) && typeof e.agentId === "string" ? e : null;
  } catch {
    return null; // a torn last line: the next tick reads it whole
  }
};

/** The loop and WATCH_TEXT episodes in `files` (a file over EPISODE_FILE_MAX_BYTES is skipped). */
function readEpisodes(files: string[]): EpisodeLine[] {
  const out: EpisodeLine[] = [];
  for (const path of files) {
    if (statSync(path).size > EPISODE_FILE_MAX_BYTES) continue;
    for (const raw of readFileSync(path, "utf8").split("\n")) {
      const e = raw ? parseEpisode(raw) : null;
      if (e) out.push(e);
    }
  }
  return out;
}

/** Folds the watchdog episodes into each project's lessons; `projectOf` maps a manager id to its lower-cased project key (undefined = unknown, skipped). */
export function learnEpisodesAll(lines: EpisodeLine[], projectOf: (managerId: string) => string | undefined, now = Date.now()): string[] {
  const byProject = new Map<string, EpisodeLine[]>();
  for (const e of lines) {
    const p = projectOf(e.key)?.toLowerCase();
    if (p) byProject.set(p, [...(byProject.get(p) ?? []), e]);
  }
  const written: string[] = [];
  for (const [project, eps] of byProject) {
    const loops = learnFromLoops(readLessons(project) ?? emptyLessons(), eps, now);
    const watch = learnFromWatch(loops.file, eps, now);
    if (!loops.changed && !watch.changed) continue;
    writeLessons(project, watch.file);
    written.push(project);
  }
  return written;
}

let lastSeen = 0;
let lastEpisodes = 0;

/** The host tick: folds new spawns into `injected`, then learns when the episodes or the track file changed since the last tick; a failure is logged, never thrown. */
export function lessonsTick(log: (line: string) => void, projectOf: (managerId: string) => string | undefined = () => undefined): void {
  try {
    foldSpawnsTick();
    sharedTick();
    const files = episodeFiles();
    const mtime = Math.max(0, ...files.map((f) => statSync(f).mtimeMs));
    if (mtime && mtime !== lastEpisodes) {
      learnEpisodesAll(readEpisodes(files), projectOf);
      lastEpisodes = mtime;
    }
    const path = trackPath();
    const m = existsSync(path) ? statSync(path).mtimeMs : 0;
    if (!m || m === lastSeen) return;
    learnAll();
    lastSeen = m;
  } catch (err) {
    log(`lessons: learning failed: ${err instanceof Error ? err.message : String(err)}`);
  }
}
