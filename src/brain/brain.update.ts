import { BRAIN_SECTIONS, BRAIN_TITLES, type BrainOp, type BrainSectionId } from "./brain.types.ts";

/*
 * BRAIN-UPDATE block format (PLAN/10 §7.4 step 2). The manager ends a turn with a fenced block whose info string is
 * BRAIN-UPDATE and whose body is JSON, either `{"ops":[...]}` or a bare array of ops:
 *
 *   ```BRAIN-UPDATE
 *   {"ops":[{"op":"add","section":"decisions","text":"Use Bun test","why":"already the runner"},
 *           {"op":"done","id":"b4"}, {"op":"update","id":"b2","text":"..."}, {"op":"remove","id":"b9"}]}
 *   ```
 *
 * Ops are `add` (section, text, why?), `update` (id, text, section?), `remove` / `done` (id, section?). `section` is a
 * section id (`goal`, `state`, ...) or its heading, case-insensitive. The last block in the text wins. Owner-only ops
 * (`pin`, `restore`) are never accepted from a model.
 */

const BLOCK = /```BRAIN-UPDATE[^\S\n]*\n([\s\S]*?)```/g;
const ID_OPS = new Set(["update", "remove", "done"]);

const nonEmpty = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0;

/** Maps a section id or heading (any case) to its id. */
export function toSectionId(v: unknown): BrainSectionId | null {
  if (typeof v !== "string") return null;
  const k = v.trim().toLowerCase();
  return BRAIN_SECTIONS.find((s) => s === k || BRAIN_TITLES[s].toLowerCase() === k) ?? null;
}

function toOp(raw: unknown): BrainOp | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  const section = o.section === undefined ? undefined : toSectionId(o.section);
  if (section === null) return null; // a given-but-unknown section invalidates the op
  if (o.op === "add") {
    if (!section || !nonEmpty(o.text)) return null;
    return { op: "add", section, text: o.text, ...(nonEmpty(o.why) ? { why: o.why } : {}), ...(o.global === true ? { global: true } : {}) };
  }
  if (typeof o.op !== "string" || !ID_OPS.has(o.op) || !nonEmpty(o.id)) return null;
  const at = section ? { section } : {};
  if (o.op === "update") return nonEmpty(o.text) ? { op: "update", id: o.id, text: o.text, ...at } : null;
  return { op: o.op as "remove" | "done", id: o.id, ...at };
}

/** Validates a model-written ops list (array or `{ops}`); invalid entries are dropped and counted. */
export function normalizeOps(raw: unknown): { ops: BrainOp[]; dropped: number } | null {
  const list = Array.isArray(raw) ? raw : (raw as { ops?: unknown } | null)?.ops;
  if (!Array.isArray(list)) return null;
  const ops = list.map(toOp).filter((o): o is BrainOp => o !== null);
  return { ops, dropped: list.length - ops.length };
}

/** Like `parseBrainUpdate` but also reports how many ops were dropped as invalid. */
export function parseBrainUpdateCounted(text: string): { ops: BrainOp[]; dropped: number } | null {
  const bodies = [...text.matchAll(BLOCK)].map((m) => m[1]!);
  const body = bodies[bodies.length - 1];
  if (body === undefined) return null;
  try {
    return normalizeOps(JSON.parse(body));
  } catch {
    return null; // malformed JSON in the block counts as no block
  }
}

/** The valid ops of the last BRAIN-UPDATE block in `text`, or null when there is no usable block. */
export const parseBrainUpdate = (text: string): BrainOp[] | null => parseBrainUpdateCounted(text)?.ops ?? null;
