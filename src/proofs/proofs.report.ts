import type { Database } from "bun:sqlite";
import { extname } from "node:path";
import type { UiEvent } from "../host/chat.events.ts";
import type { HostEvent } from "../host/host.event.types.ts";
import { fenceAfter, sectionsOf, type TopicMark } from "../managers/topic.mark.ts";
import { canonKey } from "../tasks/tasks.samefolder.ts";
import { getTask } from "../tasks/tasks.store.ts";
import type { TasksHost } from "../tasks/tasks.sync.ts";
import { taskRef } from "../tasks/tasks.types.ts";
import { expandHome, readScreenshot } from "../telegram/telegram.photo.file.ts";
import { splitPaths } from "../web/lib/chat.paths.ts";
import { replyPictures, type PictureWords } from "../web/lib/picture.words.ts";
import { addProof } from "./proofs.host.ts";
import { CAPTION_MAX } from "./proofs.types.ts";

// The pictures a manager's report names under a T-n become proofs of that task when its turn ends, so finished screen work
// keeps them without a `proof_share` call. No model call and no message; a failure costs one log line, never the turn.

const PROOF_FILE = /\.(?:png|jpe?g|webp|mp4|webm|gif)$/i;
const VIDEO = /\.(?:mp4|webm|gif)$/i;
export const BLOCK_PROOFS_MAX = 6;
const BEFORE = /\b(?:before|sebelum(?:nya)?)\b/i;
const AFTER = /\b(?:after|sesudah(?:nya)?|setelah)\b/i;

export interface Shot { path: string; words: PictureWords }
export interface Planned { before?: Shot; after: Shot }

/** The picture and video paths of a block, each once, with their words; quoted and fenced lines are not the report's own. */
export function picturesIn(block: string): Shot[] {
  let fence: string | undefined;
  const own: string[] = [];
  for (const line of block.split("\n")) {
    const inside = fence;
    fence = fenceAfter(line, fence);
    if (!inside && !fence && !line.trimStart().startsWith(">")) own.push(line);
  }
  const { words } = replyPictures(block);
  const paths = splitPaths(own.join("\n")).flatMap((p) => (p.kind === "path" && PROOF_FILE.test(p.path) ? [p.path] : []));
  return [...new Set(paths)].map((path) => ({ path, words: words.get(path) ?? {} }));
}

const labelled = (s: Shot, label: RegExp, other: RegExp): boolean => !VIDEO.test(s.path) && label.test(s.words.title ?? "") && !other.test(s.words.title ?? "");
/** What a title says apart from its before/after label. */
const subject = (title = ""): string => title.replace(BEFORE, "").replace(AFTER, "").replace(/^[\s:,()\-–—]+|[\s:,()\-–—]+$/g, "");

/** A "before" picture joins the "after" one of the same subject, else the next one left; the rest stand alone. */
export function pairUp(shots: readonly Shot[]): Planned[] {
  const afters = shots.filter((s) => labelled(s, AFTER, BEFORE));
  const pairs = new Map<Shot, Shot>();
  for (const before of shots.filter((s) => labelled(s, BEFORE, AFTER))) {
    const free = afters.filter((a) => !pairs.has(a));
    const after = free.find((a) => subject(a.words.title).toLowerCase() === subject(before.words.title).toLowerCase()) ?? free[0];
    if (after) pairs.set(after, before);
  }
  const paired = new Set(pairs.values());
  return shots.flatMap((s) => (paired.has(s) ? [] : [pairs.has(s) ? { before: pairs.get(s)!, after: s } : { after: s }]));
}

/** The picture's title and explanation; a pair drops the before/after label. `name`: the block's, when it has no words. */
function captionOf(plan: Planned, name: string): string {
  const { title, explain } = plan.after.words;
  const head = plan.before ? subject(title) : (title ?? "");
  // A cut title is the start of its explanation, which then holds all the words.
  const said = head.endsWith("…") && explain ? explain : [head, explain].filter(Boolean).join(" - ");
  return (said || name).slice(0, CAPTION_MAX);
}

export interface ReportProofDeps {
  db: Database;
  host: Pick<TasksHost, "list">;
  now: () => number;
  log: (line: string) => void;
  /** True while the manager answers a message from another device: nothing it says then is kept. */
  otherDevice: (managerId: string) => boolean;
}

interface Said { text: string; marks: readonly TopicMark[] }

/** Follows each manager's turn; `settled` resolves once every finished turn's pictures are dealt with. */
export function reportProofs(d: ReportProofDeps): { onEvent(e: HostEvent): void; settled(): Promise<void> } {
  const turns = new Map<string, Said[]>();
  let queue = Promise.resolve();
  /** The chats under their project's own key, as the tasks hold it; `addProof` checks the same one. */
  const host: ReportProofDeps["host"] = { list: () => d.host.list().map((m) => ({ ...m, projectKey: canonKey(d.db, m.projectKey, m.cwd) })) };

  /** What `task_proofs.source` says was handed in, by this or by `proof_share`: each file's hash, and "after:before" for a pair. */
  const keptOn = (task: number): Set<string> =>
    new Set(d.db.query<{ source: string | null }, [number]>("SELECT source FROM task_proofs WHERE task_id = ?").all(task).flatMap((r) => {
      const [after, before] = r.source?.split(":") ?? [];
      return [after, before, after && before ? `${after}:${before}` : ""].filter((k): k is string => !!k);
    }));

  async function keep(managerId: string, id: number, block: string): Promise<void> {
    const shots = picturesIn(block);
    if (!shots.length) return;
    const m = host.list().find((x) => x.id === managerId);
    const task = getTask(d.db, id);
    if (!m || !task || task.project !== m.projectKey) return d.log(`proofs: the report of manager ${managerId} names ${taskRef(id)}, which is not a task of its project; no picture kept`);
    const skipped = (err: unknown) => d.log(`proofs: a picture in the report of manager ${managerId} was not kept on ${taskRef(id)}: ${(err as Error).message}`);
    const hashes = new Map<Shot, string>();
    for (const s of shots) {
      try {
        const file = readScreenshot(expandHome(s.path) ?? "", [], { video: VIDEO.test(extname(s.path)), projects: [m.cwd], log: d.log });
        hashes.set(s, Bun.SHA256.hash(file.bytes, "hex"));
      } catch (err) {
        skipped(err);
      }
    }
    const heading = /^#{1,4}[ \t]+(.+?)[ \t#\r]*$/m.exec(block.split("\n")[0]!)?.[1];
    const kept = keptOn(id);
    // The limit is taken before the kept ones drop out, so the same report read again adds nothing.
    for (const plan of pairUp(shots.filter((s) => hashes.has(s))).slice(0, BLOCK_PROOFS_MAX)) {
      const after = hashes.get(plan.after)!;
      // Two names for the same bytes are one picture, not a pair.
      const before = plan.before && hashes.get(plan.before) !== after ? plan.before : undefined;
      // A pair is a repeat only as that same pair: its "before" may well be an earlier proof's picture.
      const key = before ? `${after}:${hashes.get(before)!}` : after;
      if (kept.has(key)) continue;
      for (const k of [key, after, ...(before ? [hashes.get(before)!] : [])]) kept.add(k);
      // A "before" kept alone is itself the earlier state: an "earlier" picture searched for it would be a wrong pair.
      const alone = labelled(plan.after, BEFORE, AFTER) ? { before: "none" } : {};
      try {
        await addProof({ ...d, host }, { managerId, task: id, after: plan.after.path, ...(before ? { before: before.path } : alone), caption: captionOf({ before, after: plan.after }, heading ?? task.title) });
      } catch (err) {
        skipped(err);
      }
    }
  }

  return {
    onEvent(e) {
      if (e.type !== "ev" || d.otherDevice(e.managerId)) return;
      const id = e.managerId;
      const ev = e.ev as UiEvent;
      if (ev.type === "message" && ev.error === undefined && ev.marks?.length) {
        turns.set(id, [...(turns.get(id) ?? []), { text: ev.text, marks: ev.marks }]);
      } else if (ev.type === "turn_end") {
        const said = turns.get(id);
        turns.delete(id);
        if (!said) return;
        for (const s of said) {
          for (const block of sectionsOf(s.text, s.marks)) {
            if (block.id === undefined) continue;
            queue = queue.then(() => keep(id, block.id!, block.text)).catch((err: unknown) => d.log(`proofs: reading the report of manager ${id} about ${taskRef(block.id!)} failed: ${(err as Error).message}`));
          }
        }
      }
    },
    settled: () => queue,
  };
}
