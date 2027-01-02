import { readFileSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { appDir } from "../app.paths.ts";
import { writePrivateFile } from "../mod/mod.state.ts";
import { CLOSES, CONSEQUENCES, type DesktopNote } from "./desktop.types.ts";

// The open question or lost permission of Desktop, as a file: the host builds "Needs you" and cannot see the dashboard's
// memory (docs/plans/desktop-build-t2081.md section 8). For display only: nothing is ever answered from it.

/** A real note is a few hundred bytes; anything this big is not ours. */
const NOTE_MAX_BYTES = 64 * 1024;
const VERBS: ReadonlySet<unknown> = new Set<NonNullable<DesktopNote["verb"]>>(["click", "drag", "scroll", "type", "key", "fill", "hover", "draw", "set", "select", "pick", "choose", "window", "file", "clear"]);
const LEADS: ReadonlySet<unknown> = new Set([...CONSEQUENCES, ...CLOSES]);

const notePath = () => join(appDir(), "desktop", "note.json");

export function writeDesktopNote(note: DesktopNote): void {
  writePrivateFile(notePath(), `${JSON.stringify(note)}\n`);
}

export function clearDesktopNote(): void {
  rmSync(notePath(), { force: true });
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;
const strings = (o: Record<string, unknown>, ...keys: string[]) => keys.every((k) => typeof o[k] === "string");

function isNote(v: unknown): v is DesktopNote {
  if (!isObject(v) || (v.kind !== "ask" && v.kind !== "grant") || !strings(v, "id", "name", "app")) return false;
  if (v.agent !== null && !(isObject(v.agent) && strings(v.agent, "id", "name"))) return false;
  if (v.leads !== undefined && !LEADS.has(v.leads)) return false;
  return (v.verb === null || VERBS.has(v.verb)) && Number.isFinite(v.at);
}

/** The note, or null when there is none or the file is not a whole note of this shape. Throws when it cannot be read. */
export function readDesktopNote(): DesktopNote | null {
  const path = notePath();
  let text: string;
  try {
    if (statSync(path).size > NOTE_MAX_BYTES) return null;
    text = readFileSync(path, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw new Error(`read ${path}: ${(err as Error).message}`, { cause: err });
  }
  try {
    const note: unknown = JSON.parse(text);
    return isNote(note) ? note : null;
  } catch {
    return null; // not whole JSON: there is no note to show
  }
}
