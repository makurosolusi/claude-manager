import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { appDir } from "../app.paths.ts";
import { HOST_SESSION_ENV } from "../host/host.owned.ts";
import { projectKeyOf } from "../host/pins.ts";
import { type Beat, validBeatId, workerHealth } from "../policy/heartbeat.ts";
import { readTeam } from "./statusline.team.ts";
import type { Facts, StatusLineStyle } from "./statusline.render.ts";

// What the status line reads besides stdin: small files other parts of claude-manager already wrote. Read only, and any
// file that is missing, big, odd or torn counts as unknown: this runs every few seconds in every session.

const MAX_BYTES = 1024 * 1024;
const MAX_BEATS = 200;
const BRAIN_SAVED_MS = 10 * 60_000;

type Obj = Record<string, unknown>;

/** A small JSON object file, or undefined. */
async function json(path: string): Promise<Obj | undefined> {
  try {
    const s = await stat(path);
    if (!s.isFile() || s.size > MAX_BYTES) return undefined;
    const v: unknown = JSON.parse(await readFile(path, "utf8"));
    return v && typeof v === "object" ? (v as Obj) : undefined;
  } catch {
    return undefined; // unknown: the item is left out, as the header says
  }
}

const names = async (dir: string): Promise<string[]> => (await readdir(dir).catch(() => [])).filter((n) => n.endsWith(".json") && !n.startsWith("_"));

async function workers(session: unknown, now: number): Promise<Pick<Facts, "workers" | "stalled">> {
  const key = process.env[HOST_SESSION_ENV] || session;
  if (!validBeatId(key)) return {};
  const dir = join(appDir(), "heartbeat", key);
  const files = await names(dir);
  if (files.length > MAX_BEATS) return {};
  const beats = (await Promise.all(files.map((f) => json(join(dir, f))))).filter((b) => b?.v === 1 && typeof b.ts === "number") as unknown as Beat[];
  const states = beats.map((b) => workerHealth(b, now).state);
  const stalled = states.filter((s) => s === "stalled").length;
  return { workers: stalled + states.filter((s) => s === "working" || s === "waiting-shell").length, stalled };
}

const alive = (pid: unknown): boolean => {
  if (!Number.isInteger(pid) || (pid as number) <= 0) return false;
  try {
    process.kill(pid as number, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
};

/** The running dashboards' entries (dashboard.registry.ts, whose own reader deletes junk); privacy when any of them has it on. */
async function dashboards(port: unknown): Promise<Pick<Facts, "dashboard" | "privacy">> {
  const dir = join(appDir(), "run", "dashboards");
  const live = (await Promise.all((await names(dir)).slice(0, MAX_BEATS).map((n) => json(join(dir, n))))).filter((e) => e && Number.isInteger(e.port) && alive(e.pid)) as Obj[];
  const hit = live.find((e) => e.port === port) ?? live[0];
  return { ...(hit ? { dashboard: `http://127.0.0.1:${hit.port as number}` } : {}), privacy: live.some((e) => e.privacy === true) };
}

const obj = (v: unknown): Obj => (v && typeof v === "object" ? (v as Obj) : {});

/** Pending requests in `policy-requests.json`. Host approvals live only in the host's memory, so they are not counted here. */
async function needYou(): Promise<number | undefined> {
  const list = (await json(join(appDir(), "policy-requests.json")))?.requests;
  return Array.isArray(list) ? list.filter((r) => obj(r).status === "pending").length : undefined;
}

async function brainSaved(cwd: unknown, now: number): Promise<boolean> {
  if (typeof cwd !== "string" || !cwd) return false;
  const at = (await json(join(appDir(), "brain", projectKeyOf(cwd), "meta.json")))?.lastCheckpointAt;
  const age = typeof at === "string" ? now - Date.parse(at) : NaN;
  return age >= 0 && age <= BRAIN_SAVED_MS;
}

/** Everything known now, and the style the owner chose (standard when none is recorded). */
export async function readFacts(input: unknown, now = Date.now()): Promise<{ facts: Facts; style: StatusLineStyle }> {
  const i = obj(input);
  const config = (await json(join(appDir(), "config.json"))) ?? {};
  const style: StatusLineStyle = obj(config.statusLine).mode === "minimal" ? "minimal" : "standard";
  const until = obj(obj(config.policy).sleep).until;
  const [w, d, need, saved, team] = await Promise.all([
    style === "standard" ? workers(i.session_id, now) : {}, dashboards(config.dashboardPort), needYou(),
    style === "standard" ? brainSaved(obj(i.workspace).project_dir ?? i.cwd, now) : false,
    readTeam(obj(i.agent).name),
  ]);
  const list = obj(config.divisions).list;
  return { style, facts: { ...w, ...d, divisions: 1 + (Array.isArray(list) ? list.length : 0), privacy: d.privacy || config.dashboardPrivacy === true, ...(typeof until === "string" ? { sleepUntil: until } : {}), needYou: need, brainSaved: saved, ...(team ? { team } : {}) } };
}
