import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { maskText } from "../claude/secret.mask.ts";
import { superviseDir, type EpisodeLine } from "../supervise/episodes.log.ts";
import { ridOf } from "../verify/verify.types.ts";
import { readTrack, trackPath } from "../verify/verify.track.ts";
import type { TrackLine } from "../verify/verify.types.ts";
import { emptyLessons, prune, readLessons, writeLessons } from "./lessons.store.ts";
import { type Lesson, type LessonsFile, LESSON_TEXT_MAX } from "./lessons.types.ts";

// Host side: turns proven mistakes (`wrong` track lines) into short lessons per role and project. Text comes from a
// template and the claim kind only, never from a command, a report or a brief. Idempotent on the report id; a lesson
// is injected only once two different reports showed it (lessons.inject). Loop episodes are the second source (`learnFromLoops`).

const SRC_MAX = 20;
const claimText = (kind: string): string => `Your "${kind}" claim was contradicted by the transcript or a failing check before: run the ${kind} command yourself and report its real result, not a guess.`;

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
      let l = items.find((x) => x.dedupe === dedupe);
      if (l?.src.some((s) => s.ref === t.rid)) continue; // the same report seen again: no second hit
      if (!l) {
        l = { id: `l-${dedupe.replace(/\W+/g, "-")}`, role: t.role, kind: "claim", text: maskText(claimText(kind)).text.slice(0, LESSON_TEXT_MAX), dedupe, hits: 0, firstAt: t.at, lastAt: t.at, src: [], injected: 0 } satisfies Lesson;
        items.push(l);
      }
      l.hits++;
      l.lastAt = t.at > l.lastAt ? t.at : l.lastAt;
      l.src = [...l.src, { type: "track" as const, ref: t.rid }].slice(-SRC_MAX);
      changed = true;
    }
  }
  const pruned = prune(items, now);
  const out: LessonsFile = { v: 1, items: pruned, cursor: { track: cursor } };
  return { file: out, changed: changed || cursor !== file.cursor.track || pruned.length !== file.items.length };
}

const LOOP_TEXT = "You looped before (many steps with nothing new, or the same failure again): after two tries that fail the same way, write a new PLAN and change approach instead of repeating.";

/**
 * Folds the loop episodes (one line per loop the watchdog caught) of one project into its file. Template text only, one
 * hit per report id (`ridOf(agentId)`), so a lesson is injected after two different workers looped. The caller picks the
 * project's episodes: an episode line has the manager, not the project.
 */
export function learnFromLoops(file: LessonsFile, lines: EpisodeLine[], now: number): { file: LessonsFile; changed: boolean } {
  const items = file.items.map((l) => ({ ...l, src: [...l.src] }));
  let changed = false;
  for (const e of lines) {
    if (e.kind !== "loop" || e.step !== "auto-stop") continue;
    const ref = ridOf(e.agentId);
    const dedupe = `${e.role}|loop|loop`;
    let l = items.find((x) => x.dedupe === dedupe);
    if (l?.src.some((s) => s.ref === ref)) continue;
    if (!l) {
      l = { id: `l-${dedupe.replace(/\W+/g, "-")}`, role: e.role, kind: "loop", text: maskText(LOOP_TEXT).text.slice(0, LESSON_TEXT_MAX), dedupe, hits: 0, firstAt: e.at, lastAt: e.at, src: [], injected: 0 } satisfies Lesson;
      items.push(l);
    }
    l.hits++;
    l.lastAt = e.at > l.lastAt ? e.at : l.lastAt;
    l.src = [...l.src, { type: "episode" as const, ref }].slice(-SRC_MAX);
    changed = true;
  }
  return { file: { ...file, items: prune(items, now) }, changed };
}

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

const parseLoop = (raw: string): EpisodeLine | null => {
  try {
    const e = JSON.parse(raw) as EpisodeLine;
    return e.kind === "loop" && typeof e.agentId === "string" ? e : null;
  } catch {
    return null; // a torn last line: the next tick reads it whole
  }
};

/** The loop episodes in `files` (a file over EPISODE_FILE_MAX_BYTES is skipped). */
function readLoopEpisodes(files: string[]): EpisodeLine[] {
  const out: EpisodeLine[] = [];
  for (const path of files) {
    if (statSync(path).size > EPISODE_FILE_MAX_BYTES) continue;
    for (const raw of readFileSync(path, "utf8").split("\n")) {
      const e = raw.includes('"loop"') ? parseLoop(raw) : null;
      if (e) out.push(e);
    }
  }
  return out;
}

/** Folds the loop episodes into each project's lessons; `projectOf` maps a manager id to its lower-cased project key (undefined = unknown, skipped). */
export function learnLoopsAll(lines: EpisodeLine[], projectOf: (managerId: string) => string | undefined, now = Date.now()): string[] {
  const byProject = new Map<string, EpisodeLine[]>();
  for (const e of lines) {
    const p = projectOf(e.key)?.toLowerCase();
    if (p) byProject.set(p, [...(byProject.get(p) ?? []), e]);
  }
  const written: string[] = [];
  for (const [project, eps] of byProject) {
    const r = learnFromLoops(readLessons(project) ?? emptyLessons(), eps, now);
    if (!r.changed) continue;
    writeLessons(project, r.file);
    written.push(project);
  }
  return written;
}

let lastSeen = 0;
let lastEpisodes = 0;

/** The host tick: learns when the track file or the loop episodes changed since the last tick; a failure is logged, never thrown. */
export function lessonsTick(log: (line: string) => void, projectOf: (managerId: string) => string | undefined = () => undefined): void {
  try {
    const files = episodeFiles();
    const mtime = Math.max(0, ...files.map((f) => statSync(f).mtimeMs));
    if (mtime && mtime !== lastEpisodes) {
      learnLoopsAll(readLoopEpisodes(files), projectOf);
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
