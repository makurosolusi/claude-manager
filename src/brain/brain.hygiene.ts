// Daily brain upkeep: notes stale for 14 days are archived, near-duplicates with the same refs merge (the older stays) and
// open-task notes whose task refs (T-14) are all closed are marked done. All go through the history as one line that
// `undo` puts back, so nothing is lost.
// Written as the non-owner actor `hygiene` (history source "brain-update", session "hygiene"), never as the owner: applyOps then
// keeps the owner's notes, pinned notes and decisions (append-only for non-owners) out of reach, as `plan` already does.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { openTaskIds } from "./brain.context.ts";
import { withMemoryLock } from "./brain.global.store.ts";
import { applyOps } from "./brain.ops.ts";
import { taskRefs } from "./brain.pending.ts";
import { brainDir, ensureBrainDir } from "./brain.paths.ts";
import { staleIds } from "./brain.refs.ts";
import { nearDuplicate } from "./brain.score.ts";
import { listBrains, readBrain, writeBrain } from "./brain.store.ts";
import { BRAIN_SECTIONS, type ArchivedItem, type BrainItem, type BrainSectionId, type BrainView } from "./brain.types.ts";

const DAY_MS = 86_400_000;
export const STALE_ARCHIVE_DAYS = 14;
export const HYGIENE_SESSION = "hygiene";
const sameRefs = (a: BrainItem, b: BrainItem) => (a.refs ?? []).map((r) => r.p).sort().join(" ") === (b.refs ?? []).map((r) => r.p).sort().join(" ");
const num = (i: BrainItem) => Number(i.id.slice(1));

/** When each note was first seen stale, by id; kept beside the brain. */
type StaleSince = Record<string, string>;
const stateFile = (key: string) => join(brainDir(key), "hygiene.json");

function readState(key: string): StaleSince {
  try {
    return JSON.parse(readFileSync(stateFile(key), "utf8")) as StaleSince;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT" && !(err instanceof SyntaxError)) throw new Error(`read ${stateFile(key)}: ${(err as Error).message}`, { cause: err });
    return {}; // first run, or a torn file: start counting again
  }
}

export interface HygieneResult {
  archived: number;
  merged: number;
  /** Open-task notes marked done because every task they name is closed. */
  closed: number;
}

/**
 * Ids to archive (stale 14 days, not pinned, not the owner's), to merge away (a later copy of an older note with the same
 * refs) and to mark done (an open-task note whose T-refs are all closed; `open` null = no reliable snapshot, close nothing).
 */
function plan(view: BrainView, stale: StaleSince, now: number, open: Set<string> | null): { archive: Set<string>; merge: Set<string>; close: Set<string> } {
  const archive = new Set<string>();
  const merge = new Set<string>();
  for (const s of BRAIN_SECTIONS) {
    if (s === "decisions") continue; // append-only for anyone but the owner
    const items = [...view.sections[s]].sort((a, b) => num(a) - num(b));
    items.forEach((n, x) => {
      const since = Date.parse(stale[n.id] ?? "");
      if (!n.pinned && n.src !== "owner" && since && now - since >= STALE_ARCHIVE_DAYS * DAY_MS) archive.add(n.id);
      else if (!n.pinned && n.src !== "owner" && items.slice(0, x).some((o) => !merge.has(o.id) && !archive.has(o.id) && nearDuplicate(o.text, n.text) && sameRefs(o, n))) merge.add(n.id);
    });
  }
  const close = new Set<string>();
  for (const n of open ? view.sections.tasks : []) {
    const refs = taskRefs(n.text);
    if (!n.pinned && !archive.has(n.id) && !merge.has(n.id) && refs.length && refs.every((t) => !open!.has(t))) close.add(n.id);
  }
  return { archive, merge, close };
}

/** Hygiene for one project; `dryRun` counts without writing. */
export function hygieneOf(key: string, nowMs: number, dryRun = false): Promise<HygieneResult> {
  return withMemoryLock(() => {
    const view = readBrain(key);
    const now = new Date(nowMs).toISOString();
    const notes = BRAIN_SECTIONS.flatMap((s) => view.sections[s]);
    const stale = view.cwd ? staleIds(view.cwd, key, notes, { commits: true }) : new Set<string>();
    const prev = readState(key);
    const since: StaleSince = Object.fromEntries([...stale].map((id) => [id, prev[id] ?? now]));
    const { archive, merge, close } = plan(view, since, nowMs, openTaskIds());
    const gone = new Set([...archive, ...merge]);
    if (dryRun) return { archived: archive.size, merged: merge.size, closed: close.size };
    // What counts, and what is recorded, is what applyOps accepted: it refuses anything the actor may not remove.
    const done = new Set<string>();
    const finished = new Set<string>();
    if (gone.size || close.size) {
      const ops = [...[...gone].map((id) => ({ op: "remove" as const, id })), ...[...close].map((id) => ({ op: "done" as const, id }))];
      const res = applyOps(view, ops, { source: "update", session: HYGIENE_SESSION, now });
      for (const op of res.applied) {
        if (op.op === "remove") done.add(op.id);
        else if (op.op === "done") finished.add(op.id);
      }
      if (done.size || finished.size) {
        const rolled: ArchivedItem[] = BRAIN_SECTIONS.flatMap((s) => view.sections[s].filter((i) => done.has(i.id)).map((i) => ({ ...i, section: s as BrainSectionId })));
        writeBrain(key, res.brain, view.etag, { ts: now, source: "brain-update", session: HYGIENE_SESSION, trigger: "hygiene", ops: res.applied, inverse: res.inverse, rolled });
      }
    }
    ensureBrainDir(key);
    writeFileSync(stateFile(key), JSON.stringify(Object.fromEntries(Object.entries(since).filter(([id]) => !done.has(id)))));
    return { archived: [...archive].filter((id) => done.has(id)).length, merged: [...merge].filter((id) => done.has(id)).length, closed: finished.size };
  });
}

/** Hygiene for every project with a brain; one project failing is reported and does not stop the rest. */
export async function hygieneAll(nowMs: number, dryRun = false): Promise<HygieneResult> {
  const total = { archived: 0, merged: 0, closed: 0 };
  for (const { key } of listBrains()) {
    try {
      const r = await hygieneOf(key, nowMs, dryRun);
      total.archived += r.archived;
      total.merged += r.merged;
      total.closed += r.closed;
    } catch (err) {
      console.error(`housekeep: brain hygiene for ${key} skipped: ${(err as Error).message}`);
    }
  }
  return total;
}
