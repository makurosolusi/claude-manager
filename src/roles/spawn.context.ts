import { appendFileSync, closeSync, constants, mkdirSync, openSync, renameSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { appDir, assertTestWriteSafe } from "../app.paths.ts";
import { projectKeyOf } from "../host/pins.ts";
import { beatDir, beatKey, validBeatId } from "../policy/heartbeat.ts";
import type { HookInput } from "../policy/policy.types.ts";
import { lessonsPicked, matchedIds, withShared } from "../lessons/lessons.inject.ts";
import { readLessons } from "../lessons/lessons.store.ts";
import { isSharedRole, SHARED_CAP_CHARS, SHARED_KEY } from "../lessons/lessons.types.ts";
import { packBlock } from "../pack/pack.inject.ts";
import { PACK_CAP_CHARS } from "../pack/pack.types.ts";
import { toolOffer } from "../toolbox/offer.ts";
import { popStash } from "./spawn.brief.ts";

// What a worker is told when it starts (SubagentStart `additionalContext`): identity, then a small context pack, the
// lessons that fit its brief and the shared tools that fit it. Read-only and fail-open: any error, or running past the budget, leaves identity alone.

type Env = Record<string, string | undefined>;

/** Wall-clock budget for the extra context; checked between steps. */
export const SPAWN_BUDGET_MS = 1500;
/** Lessons text cap (pack + lessons stay under ~900 chars). */
export const LESSONS_CAP_CHARS = 400;
const LOG_MAX_BYTES = 1024 * 1024;

export interface SpawnDeps {
  clock?: () => number;
  pack?: (file: string, cap: number) => string;
  lessons?: (project: string, role: string, brief: string, cap: number) => { text: string; ids: string[]; matched?: string[] };
}

/** The lessons of this project (a shared role: also the shared ones) that fit the brief, within `cap` chars, and their ids. */
function lessonsSection(project: string, role: string, brief: string, cap: number) {
  const shared = isSharedRole(role) ? readLessons(SHARED_KEY) : null;
  const file = withShared(role, readLessons(project), shared);
  return { ...lessonsPicked(file, role, brief, cap), ...(shared && brief ? { matched: matchedIds(file, role, brief) } : {}) };
}

/** Creates the per-agent marker; false when this agent already started (a second SubagentStart adds nothing). */
function claimFirstStart(key: string, agentId: string): boolean {
  const path = join(beatDir(key), `${agentId}.ctx`);
  assertTestWriteSafe(path);
  const open = () => openSync(path, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY, 0o600);
  try {
    try {
      closeSync(open());
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
      mkdirSync(beatDir(key), { recursive: true, mode: 0o700 });
      closeSync(open());
    }
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw new Error(`mark spawn ${path}: ${(err as Error).message}`, { cause: err });
  }
}

/** `<appDir>/packs/spawn.jsonl`; the previous one is `<path>.1`. */
export const spawnLogPath = (): string => join(appDir(), "packs", "spawn.jsonl");

/** One line per spawn to the spawn log (sizes and lesson ids, no text); rolled once at LOG_MAX_BYTES. */
function logSpawn(line: Record<string, unknown>): void {
  const path = spawnLogPath();
  assertTestWriteSafe(path);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  try {
    if (statSync(path).size > LOG_MAX_BYTES) renameSync(path, `${path}.1`);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
  }
  appendFileSync(path, `${JSON.stringify(line)}\n`, { mode: 0o600 });
}

/** The SubagentStart text for a worker: `identity` alone unless this is the agent's first start and the extras fit the budget. */
export function spawnContext(input: HookInput, env: Env, identity: string, deps: SpawnDeps = {}): string {
  const clock = deps.clock ?? (() => performance.now());
  const t0 = clock();
  const key = beatKey(input, env);
  const agentId = input.agent_id;
  if (!key || !validBeatId(agentId)) return identity;
  const role = typeof input.agent_type === "string" ? input.agent_type : "";
  let pack = "";
  let lessons = "";
  let lessonIds: string[] = [];
  let matched: string[] | undefined;
  let offer = "";
  // The way on trial (hook.rethink.ts) is an order, not an extra: no budget, unknown project or failing step below drops it.
  let told = identity;
  try {
    if (!claimFirstStart(key, agentId)) return identity;
    const stashed = popStash(key, role);
    if (stashed?.tell) told = `${identity}\n${stashed.tell}`;
    const cwd = typeof input.cwd === "string" && input.cwd ? input.cwd : env.CLAUDE_PROJECT_DIR;
    const project = cwd ? projectKeyOf(cwd) : "";
    const over = () => clock() - t0 > SPAWN_BUDGET_MS;
    if (project) {
      pack = (deps.pack ?? packBlock)(join(appDir(), "packs", `${project}.json`), PACK_CAP_CHARS).slice(0, PACK_CAP_CHARS);
      const brief = stashed?.prompt ?? "";
      const cap = isSharedRole(role) ? SHARED_CAP_CHARS : LESSONS_CAP_CHARS;
      const picked = over() ? { text: "", ids: [] } : (deps.lessons ?? lessonsSection)(project, role, brief, cap);
      lessons = picked.text.slice(0, cap);
      lessonIds = lessons ? picked.ids : [];
      matched = lessons ? picked.matched : undefined;
      offer = over() ? "" : toolOffer(cwd!, role);
    }
    const ms = Math.round(clock() - t0);
    if (over()) {
      pack = lessons = offer = "";
      lessonIds = [];
      matched = undefined;
    }
    // Lesson ids only (never text): the host tick folds them into each lesson's `injected` (lessons.spawn).
    logSpawn({ at: new Date().toISOString(), project, role, agentId, chars: { identity: identity.length, ...(told === identity ? {} : { rethink: told.length - identity.length - 1 }), pack: pack.length, lessons: lessons.length, ...(offer ? { offer: offer.length } : {}) }, ...(lessonIds.length ? { lessonIds } : {}), ...(matched ? { matchedIds: matched } : {}), ms });
  } catch (err) {
    process.stderr.write(`claude-manager hook subagent-start: context pack left out (${(err as Error).message.slice(0, 300)})\n`);
    return told;
  }
  return [told, pack, lessons, offer].filter(Boolean).join("\n");
}
