import type { Database } from "bun:sqlite";
import { existsSync, lstatSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { blobPath, rowsFor } from "../attachments/attachments.store.ts";
import { shotsDir } from "../browser/browser.paths.ts";
import { getTask, requestOf } from "../tasks/tasks.store.ts";
import type { Task } from "../tasks/tasks.types.ts";
import { SCREENSHOT_MAX_BYTES, type ScreenshotFile } from "../telegram/telegram.photo.file.ts";
import { projectHashOf, readShotNote } from "./proofs.shot.note.ts";

// The `before` of a proof whose manager gave none: an earlier shot of the same page, else the owner's own picture.

/** An earlier shot older than this, counted back from `after`, is no "before" of it. */
const SHOT_REACH_MS = 7 * 24 * 3_600_000;

export interface FoundBefore {
  file: ScreenshotFile;
  from: "shot" | "owner";
}

interface Search {
  db: Database;
  task: Task;
  after: ScreenshotFile;
  /** Pixels of `after`, as `<width>x<height>`. */
  size: string;
  read: (path: string) => ScreenshotFile;
  log: (line: string) => void;
}

/** The request a task is part of, else its parent, else itself. */
const rootOf = (db: Database, task: Task): Task => requestOf(db, task.id) ?? (task.parentId === null ? task : getTask(db, task.parentId) ?? task);

/** When the first helper run of the work began; with no run at all, when the work was filed. */
function workBegan(db: Database, root: Task): number {
  const r = db.query<{ at: number | null }, [number]>(`WITH RECURSIVE down(id) AS (SELECT ? UNION SELECT c.id FROM tasks c JOIN down ON c.parent_id = down.id)
    SELECT MIN(started_at) AS at FROM task_runs WHERE task_id IN (SELECT id FROM down)`).get(root.id)!;
  return r.at ?? root.createdAt;
}

function earlierShot(s: Search, root: Task): ScreenshotFile | null {
  const mine = readShotNote(s.after.real);
  const dir = shotsDir();
  // Every dev server is "local" in a page key, so the project tells two apps' "/" apart.
  const project = projectHashOf(s.task.project);
  if (mine?.project !== project || !existsSync(dir)) return null;
  const until = workBegan(s.db, root);
  const from = s.after.mtimeMs - SHOT_REACH_MS;
  const found = readdirSync(dir).filter((f) => f.endsWith(".png")).flatMap((f) => {
    const path = join(dir, f);
    const n = readShotNote(path);
    const fits = n && n.project === project && n.page === mine.page && n.size === s.size && (!mine.scheme || !n.scheme || n.scheme === mine.scheme) && n.at < until && n.at >= from;
    return fits ? [{ path, at: n.at }] : [];
  }).sort((a, b) => b.at - a.at);
  for (const { path, at } of found) {
    try {
      const file = s.read(path);
      if (file.real !== s.after.real && !Buffer.from(file.bytes).equals(s.after.bytes)) return { ...file, mtimeMs: at };
    } catch (err) {
      s.log(`proof: the earlier shot ${path} cannot be used: ${(err as Error).message}`);
    }
  }
  return null;
}

/** A stored chat image, read only when it is the plain file its name (its SHA-256) says it is. */
function blob(sha: string, mime: string, at: number): ScreenshotFile {
  const path = blobPath(sha);
  const st = lstatSync(path);
  if (!st.isFile() || st.size === 0 || st.size > SCREENSHOT_MAX_BYTES) throw new Error("not a readable file");
  const bytes = new Uint8Array(readFileSync(path));
  if (Bun.SHA256.hash(bytes, "hex") !== sha) throw new Error("its content changed");
  return { real: path, name: "your picture", mime, size: st.size, dev: st.dev, ino: st.ino, mtimeMs: at, bytes };
}

function ownerPicture(s: Search, root: Task): ScreenshotFile | null {
  const said = s.db.query<{ uuid: string; at: number }, [number]>(
    "SELECT msg_uuid AS uuid, at FROM task_inbox WHERE task_id = ? AND state IN ('filed','merged') ORDER BY at DESC, id DESC",
  ).all(root.id);
  const rows = rowsFor(said.map((m) => m.uuid));
  for (const m of said) {
    for (const r of [...(rows.get(m.uuid) ?? [])].reverse()) {
      try {
        const file = blob(r.sha, r.mime, m.at);
        if (!Buffer.from(file.bytes).equals(s.after.bytes)) return file;
      } catch (err) {
        s.log(`proof: a picture attached to T-${root.id} cannot be used: ${(err as Error).message}`);
      }
    }
  }
  return null;
}

/** The first source that has one; null when none does or the search fails, which is logged and never stops the share. */
export function findBefore(s: Search): FoundBefore | null {
  try {
    const root = rootOf(s.db, s.task);
    const shot = earlierShot(s, root);
    if (shot) return { file: shot, from: "shot" };
    const own = ownerPicture(s, root);
    if (own) return { file: own, from: "owner" };
    s.log(`proof: no earlier picture found for T-${s.task.id}, shared without one`);
  } catch (err) {
    s.log(`proof: looking for an earlier picture of T-${s.task.id} failed, shared without one: ${(err as Error).message}`);
  }
  return null;
}
