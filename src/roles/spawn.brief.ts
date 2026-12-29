import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { assertTestWriteSafe } from "../app.paths.ts";
import { masked } from "../verify/verify.label.ts";
import { beatDir, beatKey } from "../policy/heartbeat.ts";
import type { HookInput } from "../policy/policy.types.ts";

// SubagentStart carries no brief (spike S0), so PreToolUse(Agent) saves a masked copy and SubagentStart claims the oldest
// one for its role: FIFO per (session, role). Hooks only write this one small file; tool_input is never touched.

type Env = Record<string, string | undefined>;

/** A stashed brief older than this is no longer matched to a start. */
export const BRIEF_TTL_MS = 60_000;
/** Longest brief kept (it only feeds lesson matching). */
export const BRIEF_MAX_CHARS = 2000;
const SWEEP_MS = 10 * BRIEF_TTL_MS;
const MAX_PENDING = 16;
const SEP = "~";

const dirOf = (key: string) => join(beatDir(key), "briefs");
const roleName = (v: unknown): string => String(v ?? "").replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 40);
const stampOf = (name: string): number => Number(name.split(SEP)[1]?.slice(0, 14));
const list = (dir: string): string[] => {
  try {
    return readdirSync(dir);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw new Error(`list briefs ${dir}: ${(err as Error).message}`, { cause: err });
  }
};

/** PreToolUse on Agent|Task: saves {prompt, subagent_type, at} and, kept whole, `tell` (the way on trial, hook.rethink.ts); returns whether it did. */
export function stashBrief(input: HookInput, env: Env, now = Date.now(), tell?: string): boolean {
  if (input.tool_name !== "Agent" && input.tool_name !== "Task") return false;
  const ti = (input.tool_input && typeof input.tool_input === "object" ? input.tool_input : {}) as { prompt?: unknown; subagent_type?: unknown };
  const key = beatKey(input, env);
  if (!key || typeof ti.prompt !== "string" || typeof ti.subagent_type !== "string") return false;
  const dir = dirOf(key);
  const names = list(dir).sort();
  for (const n of names) if (now - stampOf(n) > SWEEP_MS || !Number.isFinite(stampOf(n))) rmSync(join(dir, n), { force: true });
  if (names.length >= MAX_PENDING) rmSync(join(dir, names[0]!), { force: true });
  const role = roleName(ti.subagent_type);
  const file = join(dir, `${role}${SEP}${String(now).padStart(14, "0")}${String(process.hrtime.bigint() % 1_000_000n).padStart(6, "0")}.json`);
  assertTestWriteSafe(file);
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeFileSync(file, JSON.stringify({ prompt: masked(ti.prompt.slice(0, BRIEF_MAX_CHARS)), subagent_type: ti.subagent_type, at: now, ...(tell ? { tell: masked(tell) } : {}) }), { mode: 0o600 });
  } catch (err) {
    throw new Error(`stash brief ${file}: ${(err as Error).message}`, { cause: err });
  }
  return true;
}

/** The prompt of `popStash`; null when there is none. */
export const popBrief = (key: string, role: string, now = Date.now()): string | null => popStash(key, role, now)?.prompt ?? null;

/** The oldest unclaimed stash for `role` within BRIEF_TTL_MS, claimed (removed) by an atomic rename; null when there is none. */
export function popStash(key: string, role: string, now = Date.now()): { prompt: string; tell: string } | null {
  const dir = dirOf(key);
  const mine = list(dir).filter((n) => n.startsWith(`${roleName(role)}${SEP}`) && n.endsWith(".json")).sort();
  for (const n of mine) {
    const from = join(dir, n);
    if (now - stampOf(n) > BRIEF_TTL_MS) {
      rmSync(from, { force: true });
      continue;
    }
    const claimed = `${from}.taken`;
    try {
      renameSync(from, claimed);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") continue; // a parallel start claimed it first
      throw new Error(`claim brief ${from}: ${(err as Error).message}`, { cause: err });
    }
    try {
      const { prompt, tell } = JSON.parse(readFileSync(claimed, "utf8")) as { prompt?: unknown; tell?: unknown };
      return typeof prompt === "string" ? { prompt, tell: typeof tell === "string" ? tell : "" } : null;
    } finally {
      rmSync(claimed, { force: true });
    }
  }
  return null;
}
