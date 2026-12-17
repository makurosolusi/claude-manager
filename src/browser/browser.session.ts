import { readFileSync } from "node:fs";
import { join } from "node:path";
import { CliError } from "../cli.error.ts";
import type { Caller } from "../control/control.caller.ts";
import { auditBrowser, exitNote, hostPath } from "./browser.audit.ts";
import { captureThumb, isNavigation } from "./browser.history.ts";
import type { LedgerResult } from "./browser.ledger.ts";
import { closeSession, keepRelease } from "./browser.close.ts";
import { claimHandBack, handBackNote, isReadOnly, pausedMessage, PAUSED_EXIT } from "./browser.control.ts";
import type { BrowserDeps } from "./browser.deps.ts";
import { ensureDownloadsDir } from "./browser.downloads.ts";
import { buildLaunchArgs, downloadPathArgs, ensureLaunchConfig } from "./browser.launch.ts";
import { openedTitle, pageLine, pageState, renderObserved, withObserve } from "./browser.observe.ts";
import { batchCall, hiddenValues, isPasswordType, mask, parseTyping, passwordWarning } from "./browser.secret.ts";
import { parseVerb } from "./browser.verb.ts";
import { claimSession, readSession, readSessions, removeSession, updateSession, type StoredSession } from "./browser.registry.ts";

const DEFAULT_PROFILE = "default";
const DEFAULT_AGENT = "agent";
const MB = 1024 * 1024;
/** Memory one browser costs (measured ~600 MB, wave 0), with headroom. */
export const SESSION_MEM_BYTES = 700 * MB;
const MEM_SHARE = 0.5;
export const CAP_MIN = 2;
export const CAP_MAX = 8;
/** A session idle this long, and not under owner control, may be closed to make room for its owner's new one. */
export const AUTO_CLOSE_IDLE_MS = 2 * 60_000;

/** Most browsers at once: half the memory over 700 MB each, between 2 and 8. Not a setting. */
export const sessionCap = (totalMem: number): number => Math.min(CAP_MAX, Math.max(CAP_MIN, Math.floor((totalMem * MEM_SHARE) / SESSION_MEM_BYTES)));

export interface OpenOpts {
  url: string;
  profile?: string;
  task?: string;
  agent?: string;
  headed?: boolean;
  /** Set when the owner opens it from the dashboard: control is theirs from the start; `by` is who asked. */
  owner?: { by: string; login: boolean };
}

/** Where an owner-started session opens when no address is given; only the owner's open may use it. */
export const BLANK_URL = "about:blank";
/** The id part of owner-started sessions: b-owner-N. */
export const OWNER_KEY = "owner";

export interface ExecResult {
  code: number;
  out: string;
  err: string;
  /** The page title after a page-changing verb, so the caller need not ask again. */
  title?: string;
}

const failText = (r: { out: string; err: string }) => (r.err.trim() || r.out.trim() || "no output").split("\n")[0]!.slice(0, 300);

/** Accepts only http and https URLs (not file:, chrome:, javascript:); no host blocklist, localhost test pages are a real use. */
export function checkUrl(raw: string): URL {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new CliError(`not a URL: ${JSON.stringify(raw.slice(0, 100))}`);
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") throw new CliError(`only http and https URLs can be opened, not ${u.protocol}`);
  return u;
}

const sameOwner = (a: StoredSession, callerId: string | null) => (a.owner.callerId ?? null) === callerId;

/** Makes room under the cap: closes the caller's longest-idle eligible session, or refuses and lists the ids. */
async function makeRoom(callerId: string | null, cap: number, deps: BrowserDeps): Promise<void> {
  const live = readSessions();
  const now = deps.now();
  const idle = live
    .filter((s) => sameOwner(s, callerId) && s.control !== "owner" && now - s.lastBeat > AUTO_CLOSE_IDLE_MS)
    .sort((a, b) => a.lastBeat - b.lastBeat)[0];
  if (!idle) throw new CliError(`At most ${cap} browsers at once and none of yours is idle: ${live.map((s) => s.id).join(", ")}. Close one with \`claude-manager browser close <id>\`.`, 1, "conflict");
  await closeSession(idle, deps);
  auditBrowser({ verb: "close", decision: "allow", session: idle.id, profile: idle.profile, agent: idle.owner.agent, target: idle.url, callerId, note: "cap" });
}

/** The daemon pid agent-browser wrote for this session, null when there is no pid file. */
function readDaemonPid(id: string, deps: BrowserDeps): number | null {
  try {
    const n = Number.parseInt(readFileSync(join(deps.abHome(), `${id}.pid`), "utf8").trim(), 10);
    return Number.isInteger(n) && n > 0 ? n : null;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw new Error(`cannot read the daemon pid of ${id}: ${(e as Error).message}`);
  }
}

/** Launches the session (stealth flags, the profile, stream off, pid recorded) and returns its record; undoes it all if any step fails. */
export async function openSession(o: OpenOpts, caller: Caller, deps: BrowserDeps): Promise<StoredSession & { title?: string }> {
  const href = o.owner && o.url === BLANK_URL ? BLANK_URL : checkUrl(o.url).href;
  const profile = o.profile ?? DEFAULT_PROFILE;
  const agent = o.agent ?? caller.managerAgent ?? DEFAULT_AGENT;
  const cap = sessionCap(deps.totalMem());
  const now = deps.now();
  const make = (id: string): StoredSession => ({
    id, owner: { callerId: o.owner ? null : caller.id, agent, task: o.task ?? "" }, profile, clone: null, streamPort: null, daemonPid: null,
    // `acting` stays set until the launch and its `stream disable` are done: a dashboard viewer that turned the stream on
    // meanwhile waits for it and turns it on again (wave 1 acceptance bug A); a takeover waits for it like for any verb.
    createdAt: now, lastBeat: now, lastAction: "open", acting: now, url: href === BLANK_URL ? BLANK_URL : hostPath(href), control: "agent", attention: null, headed: !!o.headed,
    ...(o.owner && { control: "owner" as const, controlBy: `dashboard:${o.owner.by}`, ownerSince: now, startedBy: "owner" as const, attached: null, login: o.owner.login }),
  });
  // The cap check and the claim are one locked step; if full, make room (a slow close, outside the lock) and claim again.
  // The owner's open never closes an agent's browser to make room: it is refused with the open ids instead.
  const key = o.owner ? OWNER_KEY : caller.id;
  let rec = claimSession(key, make, cap);
  if (!rec && !o.owner) {
    await makeRoom(caller.id, cap, deps);
    rec = claimSession(key, make, cap);
  }
  if (!rec) throw new CliError(`At most ${cap} browsers at once: ${readSessions().map((s) => s.id).join(", ")}. Close one with \`claude-manager browser close <id>\`.`, 1, "conflict");
  const sid = rec.id;
  let held: Awaited<ReturnType<BrowserDeps["profiles"]["acquireProfile"]>>;
  try {
    held = await deps.profiles.acquireProfile(profile, sid);
  } catch (e) {
    removeSession(sid);
    throw e instanceof CliError ? e : new CliError(`cannot use profile ${profile}: ${(e as Error).message}`);
  }
  let title: string | undefined;
  try {
    ensureLaunchConfig();
    const launch = [...buildLaunchArgs({ session: sid, profileDir: held.dir, chrome: await deps.chrome(), headed: !!o.headed }), ...downloadPathArgs(ensureDownloadsDir(sid))];
    const opened = await deps.run([...launch, "open", href]);
    if (opened.code !== 0) throw new CliError(`could not open ${rec.url}: ${failText(opened)}`);
    title = openedTitle(opened.out);
    // The stream is on from launch on a random loopback port (wave 0, S3); only a viewer turns it on.
    const off = await deps.run(["--session", sid, "stream", "disable"]);
    if (off.code !== 0) throw new CliError(`could not turn off the live stream of ${sid}: ${failText(off)}`);
  } catch (e) {
    await undoOpen(sid, held, deps, e);
    throw e;
  }
  keepRelease(sid, () => held.release());
  const done = updateSession(sid, (r) => {
    r.clone = held.clone;
    r.warning = held.warning ?? null;
    r.daemonPid = readDaemonPid(sid, deps);
    r.acting = null;
  });
  const thumb = await captureThumb(sid, deps.now(), deps);
  auditBrowser({ verb: "open", decision: "allow", session: sid, profile, agent, target: rec.url, callerId: caller.id, thumb });
  return { ...(done ?? rec), ...(title && { title }) };
}

/** Undoes a failed open: close the session, free the profile, and always drop the session file, even if the close or release throws. */
async function undoOpen(id: string, held: { release(): Promise<void> | void }, deps: BrowserDeps, cause: unknown): Promise<void> {
  try {
    await deps.run(["--session", id, "close"]);
    await held.release();
  } catch (cleanup) {
    throw new Error(`open of ${id} failed (${(cause as Error).message}) and so did the cleanup: ${(cleanup as Error).message}`);
  } finally {
    removeSession(id);
  }
}

/**
 * Runs one agent-browser verb in a session. Read-only verbs (snapshot, get, screenshot) always run; any other verb exits
 * 75 while the owner has control. The first command after a hand-back starts with the one "Owner used this browser" note.
 * A verb that changes the page runs with `--observe` and prints the page line and what changed (browser.observe.ts).
 */
export async function execVerb(id: string, argv: string[], caller: Caller, deps: BrowserDeps, secret?: string): Promise<ExecResult> {
  const rec = readSession(id);
  if (!rec) return { code: 1, out: "", err: `no browser session ${id}; list them with \`claude-manager browser list\`` };
  const parsed = parseVerb(argv);
  if (parsed.sessions.some((s) => s !== id)) return { code: 1, out: "", err: `--session must be ${id} here; use the session you opened` };
  const verb = parsed.verb;
  // Typed text (fill, type) travels on stdin through `batch`, never on argv, and is masked in everything we return.
  const typing = parseTyping(parsed, secret);
  if (secret !== undefined && !typing) throw new CliError("--secret-env and --secret-stdin work with fill and type only");
  const readOnly = parsed.known && isReadOnly(verb);
  const audit = (decision: "allow" | "deny", note?: string, result?: LedgerResult, thumb?: string | null) =>
    auditBrowser({ verb, decision, session: id, profile: rec.profile, agent: rec.owner.agent, target: rec.url, callerId: caller.id, note, result, thumb });
  // Check the control and mark the verb as running in one locked step, so a takeover cannot slip in between.
  const stamp = deps.now();
  let paused = false;
  const marked = updateSession(id, (s) => {
    if (readOnly) return;
    if (s.control === "owner") paused = true;
    else s.acting = stamp;
  });
  if (!marked) return { code: 1, out: "", err: `browser session ${id} was closed` };
  if (paused) {
    audit("deny", "paused");
    return { code: PAUSED_EXIT, out: "", err: pausedMessage(id) };
  }
  try {
    const handBackMs = claimHandBack(id);
    const note = handBackMs === null ? "" : `${handBackNote(handBackMs, (await pageState(id, deps)).url ?? rec.url)}\n`;
    const password = typing && secret === undefined ? isPasswordType((await deps.run(["--session", id, "get", "attr", typing.selector, "type"])).out) : false;
    const argv = withObserve(parsed.rest, verb, parsed.verbAt);
    const observe = argv !== parsed.rest;
    let r: ExecResult;
    if (typing) {
      const call = batchCall(id, typing, observe);
      const raw = await deps.run(call.argv, call.stdin);
      const hide = hiddenValues(typing, secret !== undefined, password);
      r = { code: raw.code, out: mask(raw.out, hide), err: mask(raw.err, hide) };
      if (password) r.err = `${r.err.trim() ? `${r.err.trim()}\n` : ""}${passwordWarning(typing.selector)}`;
    } else {
      r = await deps.run(["--session", id, ...argv]);
    }
    const state = r.code === 0 && !readOnly ? await pageState(id, deps) : null;
    const url = state ? (state.url ?? rec.url) : null;
    if (observe && state && r.code === 0) r.out = renderObserved(r.out, pageLine(url!, state.title), [verb, typing?.selector ?? argv[parsed.verbAt + 1]].filter((w) => w && !w.startsWith("-")).join(" "));
    updateSession(id, (s) => {
      s.lastBeat = deps.now();
      s.lastAction = verb;
      if (url) s.url = url;
    });
    const thumb = r.code === 0 && !readOnly && isNavigation(verb, rec.url, url) ? await captureThumb(id, deps.now(), deps) : null;
    audit("allow", r.code === 0 ? (secret === undefined ? undefined : "secret") : exitNote(r.code), r.code === 0 ? "ok" : "error", thumb);
    return { code: r.code, out: note + r.out, err: r.err, title: state?.title ?? undefined };
  } finally {
    if (!readOnly) updateSession(id, (s) => void (s.acting === stamp && (s.acting = null)));
  }
}

/** Closes one session on the caller's say; false when there is no such session. */
export async function closeById(id: string, caller: Caller, deps: BrowserDeps): Promise<boolean> {
  const rec = readSession(id);
  if (!rec) return false;
  await closeSession(rec, deps);
  auditBrowser({ verb: "close", decision: "allow", session: id, profile: rec.profile, agent: rec.owner.agent, target: rec.url, callerId: caller.id });
  return true;
}

/** Closes every session this caller opened; returns their ids. */
export async function closeMine(caller: Caller, deps: BrowserDeps): Promise<string[]> {
  const mine = readSessions().filter((s) => sameOwner(s, caller.id));
  for (const s of mine) await closeById(s.id, caller, deps);
  return mine.map((s) => s.id);
}
