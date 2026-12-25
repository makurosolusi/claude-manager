import { chmodSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { assertTestWriteSafe } from "../app.paths.ts";
import { realPath } from "../storage/path.real.ts";
import { refuseLink, toolboxDir } from "./store.paths.ts";
import type { ToolboxReach } from "./store.types.ts";

// The CLI cannot prove who called it; the hook can. It leaves one permit per allowed command and the host claims it once.
// The caller's identity comes from the permit only, never from the command line or the environment.

export const PERMIT_TTL_MS = 60 * 60_000;
export const PERMIT_VERBS = ["run", "test", "propose", "review", "need"] as const;
export type PermitVerb = (typeof PERMIT_VERBS)[number];

export interface Permit {
  v: 1;
  session: string;
  managerId: string;
  agentId?: string;
  agentType?: string;
  cwd: string;
  verb: PermitVerb;
  id?: string;
  version?: number;
  sha256?: string;
  reach?: ToolboxReach;
  argvHash: string;
  at: string;
  /** Left for a call the policy did not allow outright, so a prompt may still refuse it: dropped at the same agent's next later shell call if nobody claimed it. */
  asked?: true;
}

const permitsDir = () => join(toolboxDir(), ".permits");

/** Hash of the words after `tools`, so a permit fits only the command the hook judged. */
export const argvHash = (words: string[]): string => new Bun.CryptoHasher("sha256").update(JSON.stringify(words)).digest("hex");

/** An asked permit's file name starts with its caller, so dropping one reads no file. */
const askedPrefix = (session: string, agentId?: string) => `asked-${argvHash([session, agentId ?? ""]).slice(0, 16)}-`;

/**
 * Asked permits younger than this stay: the hooks of parallel shell calls run within moments of each other, before any of
 * them claims. Limit: after a refused prompt, a new call within this time leaves that permit for the call after it.
 */
export const ASKED_BATCH_MS = 5000;

/** Removes one agent's asked permits from before this batch that nobody claimed: the owner said no, or the command never started. */
export function dropAsked(session: string, agentId?: string, now = Date.now()): void {
  refuseLink(toolboxDir());
  const dir = permitsDir();
  refuseLink(dir);
  const prefix = askedPrefix(session, agentId);
  for (const name of unlessGone(() => readdirSync(dir)) ?? []) {
    if (!name.startsWith(prefix) || !name.endsWith(".json")) continue;
    const file = join(dir, name);
    const info = unlessGone(() => lstatSync(file));
    if (!info || now - info.mtimeMs <= ASKED_BATCH_MS) continue;
    assertTestWriteSafe(file);
    rmSync(file, { force: true });
  }
}

export function writePermit(permit: Permit): void {
  refuseLink(toolboxDir());
  const dir = permitsDir();
  refuseLink(dir);
  const file = join(dir, `${permit.asked ? askedPrefix(permit.session, permit.agentId) : ""}${crypto.randomUUID()}.json`);
  assertTestWriteSafe(file);
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    chmodSync(dir, 0o700);
    // Renamed into place, so a claim never reads a half-written permit.
    writeFileSync(`${file}.tmp`, JSON.stringify(permit), { mode: 0o600, flag: "wx" });
    renameSync(`${file}.tmp`, file);
  } catch (err) {
    throw new Error(`write toolbox permit ${file}: ${(err as Error).message}`, { cause: err });
  }
}

const isText = (v: unknown): v is string => typeof v === "string" && v !== "";

/** The permit a file holds; null when it is a link, not a plain file, or not a whole permit. */
function readPermit(file: string): Permit | null {
  if (!lstatSync(file).isFile()) return null;
  let p: Partial<Permit> | null;
  try {
    p = JSON.parse(readFileSync(file, "utf8"));
  } catch (err) {
    if (err instanceof SyntaxError) return null;
    throw err;
  }
  const whole = !!p && p.v === 1 && isText(p.session) && isText(p.managerId) && isText(p.cwd) && isText(p.argvHash)
    && PERMIT_VERBS.includes(p.verb as PermitVerb) && Number.isFinite(Date.parse(p.at ?? ""))
    // A run, test or review carries which tool was judged, or the host would not know what it may start or judge.
    && (p.verb === "propose" || p.verb === "need" || (isText(p.id) && Number.isSafeInteger(p.version) && isText(p.sha256) && !!p.reach));
  return whole ? (p as Permit) : null;
}

/** The folder as the file system names it: a CLI's `process.cwd()` has its links resolved. */
function folder(path: string): string {
  try {
    return realPath(path);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return path;
    throw new Error(`resolve permit folder ${path}: ${(err as Error).message}`, { cause: err });
  }
}

/** Null when another claimer removed the file meanwhile. */
function unlessGone<T>(fn: () => T): T | null {
  try {
    return fn();
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
}

/**
 * Takes the newest live permit for `hash` given in the folder `cwd`: an atomic rename, so of two claims one wins.
 * Expired and broken files are removed on the way.
 */
export function claimPermit(hash: string, cwd: string, now = Date.now()): Permit | null {
  const here = folder(cwd);
  refuseLink(toolboxDir());
  const dir = permitsDir();
  refuseLink(dir);
  const live: { file: string; at: number }[] = [];
  for (const name of unlessGone(() => readdirSync(dir)) ?? []) {
    const file = join(dir, name);
    assertTestWriteSafe(file);
    // Leftovers of a crash (.tmp, .taken) age by their own time.
    if (!name.endsWith(".json")) {
      const info = unlessGone(() => lstatSync(file));
      if (info && now - info.mtimeMs > PERMIT_TTL_MS) rmSync(file, { force: true });
      continue;
    }
    const permit = unlessGone(() => readPermit(file));
    if (!permit || now - Date.parse(permit.at) > PERMIT_TTL_MS) rmSync(file, { force: true });
    else if (permit.argvHash === hash && folder(permit.cwd) === here) live.push({ file, at: Date.parse(permit.at) });
  }
  for (const { file } of live.sort((a, b) => b.at - a.at)) {
    const taken = `${file}.taken`;
    if (unlessGone(() => (renameSync(file, taken), true)) === null) continue;
    try {
      const permit = readPermit(taken);
      if (permit?.argvHash === hash) return permit;
    } finally {
      rmSync(taken, { force: true });
    }
  }
  return null;
}
