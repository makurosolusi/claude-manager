import { applyOps } from "../brain/brain.ops.ts";
import { actorOfBy, sourceOf } from "../brain/brain.memory.ts";
import { worktreeOf } from "../brain/brain.names.ts";
import { BRAIN_KEY_RE } from "../brain/brain.paths.ts";
import { nearDuplicate } from "../brain/brain.score.ts";
import * as store from "../brain/brain.store.ts";
import { BRAIN_STALE_CODE } from "../brain/brain.store.ts";
import { BRAIN_SECTIONS, type BrainItem, type BrainOp, type BrainView } from "../brain/brain.types.ts";
import { CliError } from "../cli.error.ts";
import type { HostHandler, HostHandlers } from "./host.socket.ts";

// The `checkpoint` and `brain.*` host verbs. Writes go through `applyOps` as the caller (`by`; none = the
// owner's page) and one history line.

const invalidKey = (key: unknown) => new CliError(`no brain for key ${JSON.stringify(String(key).slice(0, 60))}`, 1, "not_found");

/** The `key` argument; a missing or malformed key is not_found (the REST layer turns it into 404). */
export const keyOf = (args: unknown): string => {
  const key = (args as { key?: unknown } | null)?.key;
  if (typeof key !== "string" || !BRAIN_KEY_RE.test(key)) throw invalidKey(key);
  return key;
};

/** Forward ops that turn `cur` into the owner's `sections` (moves = remove + add); 400 on a bad shape. */
export function diffOps(cur: BrainView, sections: unknown): BrainOp[] {
  if (!sections || typeof sections !== "object") throw new CliError("sections must be an object of section arrays");
  const next = sections as Record<string, unknown>;
  const old = new Map(BRAIN_SECTIONS.flatMap((s) => cur.sections[s].map((i) => [i.id, { s, i }] as const)));
  const seen = new Set<string>();
  const ops: BrainOp[] = [];
  for (const s of BRAIN_SECTIONS) {
    const items = next[s];
    if (!Array.isArray(items)) throw new CliError(`sections.${s} must be an array`);
    for (const raw of items as Partial<BrainItem>[]) {
      if (!raw || typeof raw.text !== "string") throw new CliError(`every item in ${s} needs a text`);
      const was = typeof raw.id === "string" ? old.get(raw.id) : undefined;
      if (!was || was.s !== s) {
        ops.push({ op: "add", section: s, text: raw.text });
        continue;
      }
      seen.add(was.i.id);
      if (raw.text !== was.i.text) ops.push({ op: "update", id: was.i.id, text: raw.text });
      if (typeof raw.pinned === "boolean" && raw.pinned !== !!was.i.pinned) ops.push({ op: "pin", id: was.i.id, pinned: raw.pinned });
    }
  }
  for (const id of old.keys()) if (!seen.has(id)) ops.push({ op: "remove", id });
  return ops;
}

/** The first error code along `err`'s cause chain ("write failed" when there is none). */
function errCode(err: unknown): string {
  for (let e = err as NodeJS.ErrnoException | undefined; e; e = e.cause as NodeJS.ErrnoException | undefined) if (typeof e.code === "string") return e.code;
  return "write failed";
}

/** The `ts` of the newest history line of `key`: the one the write just made (the host serializes brain writes). */
const lineTs = (key: string): string | null => store.readHistory(key, 1)[0]?.ts ?? null;

/** The verb handlers; `checkpoint` is the host's forced run for one manager. */
export function brainHandlers(d: { now: () => number; checkpoint: (managerId: string) => { queued: boolean; reason?: string } }): HostHandlers {
  const write = (key: string, ops: BrainOp[], by: string | undefined, etag?: string): BrainView => {
    const cur = store.readBrain(key);
    if (etag !== undefined && etag !== cur.etag) throw new CliError(`brain ${key} changed since it was read; reload and try again`, BRAIN_STALE_CODE, "conflict");
    const at = new Date(d.now()).toISOString();
    const who = sourceOf(actorOfBy(by));
    const res = applyOps(cur, ops, { ...who, now: at });
    if (res.rejected.length) throw new CliError(`brain ${key}: ${res.rejected.map((r) => r.reason).slice(0, 5).join("; ")}`);
    if (!res.applied.length) return cur;
    return store.writeBrain(key, res.brain, cur.etag,
      { ts: at, ...who, source: who.source === "owner" ? "owner" : "brain-update", ops: res.applied, inverse: res.inverse, ...(res.rolled.length ? { rolled: res.rolled } : {}) });
  };
  const item: HostHandler<"brain.item"> = (args) => {
    const key = keyOf(args);
    if (args.action === "undo") {
      if (typeof args.ts !== "string" || !args.ts) throw new CliError("ts must be a non-empty string");
      return store.undo(key, args.ts, new Date(d.now()), sourceOf(actorOfBy(args.by)).session);
    }
    if (args.action !== "pin" && args.action !== "unpin" && args.action !== "done") throw new CliError('action must be "pin", "unpin", "done" or "undo"');
    if (typeof args.id !== "string" || !args.id) throw new CliError("id must be a non-empty string");
    const cur = store.readBrain(key);
    if (!BRAIN_SECTIONS.some((s) => cur.sections[s].some((i) => i.id === args.id))) throw new CliError(`no brain item ${args.id}`, 1, "not_found");
    return write(key, [args.action === "done" ? { op: "done", id: args.id } : { op: "pin", id: args.id, pinned: args.action === "pin" }], args.by);
  };
  /** Restores the worktree's notes into the project as exact items under fresh ids, then removes them from the worktree. */
  const merge: HostHandler<"brain.merge"> = (args) => {
    const key = keyOf(args);
    const from = keyOf({ key: args.from });
    if (worktreeOf(from)?.parent !== key) throw new CliError(`brain ${from} is not a worker worktree of ${key}`);
    if (actorOfBy(args.by) !== "owner") throw new CliError("only the owner can merge a worktree's notes");
    const parent = store.readBrain(key);
    const wt = store.readBrain(from);
    let seq = parent.seq;
    const adds: BrainOp[] = [];
    let skipped = 0;
    for (const s of BRAIN_SECTIONS) {
      let index = parent.sections[s].length;
      for (const i of wt.sections[s]) {
        if (parent.sections[s].some((p) => nearDuplicate(p.text, i.text))) { skipped++; continue; }
        adds.push({ op: "restore", section: s, item: { ...i, id: `b${++seq}` }, index: index++ });
      }
    }
    const ids = BRAIN_SECTIONS.flatMap((s) => wt.sections[s].map((i) => i.id));
    const tsKey = adds.length ? (write(key, adds, undefined), lineTs(key)) : null;
    let tsFrom: string | null = null;
    try {
      if (ids.length) tsFrom = (write(from, ids.map((id) => ({ op: "remove", id }) as BrainOp), undefined), lineTs(from));
    } catch (err) {
      // A store error's message holds the file path; say only its code (a CliError's own message names no path).
      const why = err instanceof CliError ? err.message : errCode(err);
      console.warn(`brain merge: copied ${adds.length} notes into ${key} but could not empty ${from}: ${why}`);
      throw new CliError(`Copied ${adds.length} notes into the project but couldn't remove them from the worktree (${why}). Undo the copy, or delete the worktree's notes.${tsKey ? ` Copy ts: ${tsKey}` : ""}`);
    }
    return { moved: adds.length, skipped, ts: { key: tsKey, from: tsFrom } };
  };
  return {
    "brain.merge": merge,
    checkpoint: (args) => d.checkpoint(String((args as { managerId?: unknown })?.managerId ?? "")),
    "brain.get": (args) => store.readBrain(keyOf(args)),
    "brain.history": (args) => ({ items: store.readHistory(keyOf(args), typeof args.limit === "number" ? args.limit : undefined) }),
    "brain.put": (args) => {
      const key = keyOf(args);
      if (typeof args.etag !== "string") throw new CliError("etag must be a string");
      return write(key, diffOps(store.readBrain(key), args.sections), args.by, args.etag);
    },
    "brain.item": item,
  };
}
