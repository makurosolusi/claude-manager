import { readFileSync } from "node:fs";
import { join } from "node:path";
import { appDir } from "../app.paths.ts";
import { writeWorkersJson } from "../host/workers.unsafe.ts";
import { parseFront } from "./apps.parse.ts";
import { spawnRunner, type Runner } from "./system.stats.ts";

/** Which app was in front and when, as the host saw it once a minute: `lastFront` maps an app's ASN to its last time in front. */
export interface AppActivity { since: number; last: number; lastFront: Record<string, number> }

/** How often the host samples the front app. */
export const APPS_SAMPLE_MS = 60_000;
/** An app unseen in front for this long is forgotten. */
const FORGET_MS = 24 * 3_600_000;
/** A gap longer than this between samples (host down, laptop asleep) hides what happened: history restarts rather than guess. */
const MAX_GAP_MS = 5 * APPS_SAMPLE_MS;

export const activityPath = () => join(appDir(), "machine", "app-activity.json");

const isTimes = (v: unknown): v is Record<string, number> => !!v && typeof v === "object" && Object.values(v).every((t) => typeof t === "number");

/** The stored activity, or null when there is none yet or the file isn't ours (the advisor then suggests nothing). */
export function readActivity(path = activityPath()): AppActivity | null {
  try {
    const v = JSON.parse(readFileSync(path, "utf8")) as Partial<AppActivity> | null;
    return v && typeof v.since === "number" && typeof v.last === "number" && isTimes(v.lastFront) ? { since: v.since, last: v.last, lastFront: v.lastFront } : null;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT" || err instanceof SyntaxError) return null;
    throw new Error(`read app activity: ${(err as Error).message}`, { cause: err });
  }
}

/** Records the front app now. macOS only; an unreadable answer records nothing. Returns whether the front app was read. */
export async function sampleFront(now: number, opts: { run?: Runner; platform?: string; path?: string } = {}): Promise<boolean> {
  if ((opts.platform ?? process.platform) !== "darwin") return false;
  const path = opts.path ?? activityPath();
  const asn = parseFront(await (opts.run ?? spawnRunner)(["lsappinfo", "front"]));
  const old = readActivity(path);
  const fresh = old !== null && now - old.last <= MAX_GAP_MS;
  const lastFront = Object.fromEntries(Object.entries(fresh ? old.lastFront : {}).filter(([, t]) => now - t < FORGET_MS));
  if (asn) lastFront[asn] = now;
  writeWorkersJson(path, { since: fresh ? old.since : now, last: now, lastFront } satisfies AppActivity);
  return asn !== null;
}
