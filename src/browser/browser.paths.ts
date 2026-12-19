import { join } from "node:path";
import { appDir } from "../app.paths.ts";

/** Profile names: lowercase letters, digits, "-" and "_", 1 to 32 chars, starting with a letter or digit. */
export const PROFILE_NAME_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;
const CALLER_PART_LEN = 8;
const ANON_ID_LEN = 4;

/** Root of all browser state: appDir()/browser. */
export const browserDir = () => join(appDir(), "browser");
/** Where the pinned agent-browser binary lives. */
export const binDir = () => join(browserDir(), "bin");
/** One JSON file per session lives here. */
export const sessionsDir = () => join(browserDir(), "sessions");
/** Browsers we did not start, found by the process scan (browser.seen.ts); kept out of sessions/ so reap never closes them. */
export const seenDir = () => join(browserDir(), "seen");
/** Named Chrome profile directories. */
export const profilesDir = () => join(browserDir(), "profiles");
/** Clones of busy profiles, deleted on close. */
export const clonesDir = () => join(profilesDir(), ".clones");
/** Screenshots saved by `browser shot`. */
export const shotsDir = () => join(browserDir(), "shots");
/** Ledger and thumbnails, one folder per session; kept after the session closes until retention drops it. */
export const historyDir = () => join(browserDir(), "history");
/** Folder of rows that belong to no session (a refused call). */
export const NO_SESSION_DIR = "_none";
const HISTORY_ID_RE = /^b-[a-z0-9]{1,8}-\d+$/;
/** True for a folder name history may hold: a session id or the no-session folder. */
export const isHistoryName = (name: string) => name === NO_SESSION_DIR || HISTORY_ID_RE.test(name);
/** The history folder of a session id (or the no-session folder); any other name is mapped to the no-session folder, so nothing can escape historyDir(). */
export const historySessionDir = (id: string) => join(historyDir(), HISTORY_ID_RE.test(id) ? id : NO_SESSION_DIR);
/** profiles.json: profile metadata, no secrets. */
export const profilesFile = () => join(browserDir(), "profiles.json");
/** detection.json: the last stealth check. */
export const detectionFile = () => join(browserDir(), "detection.json");

/** Our empty agent-browser config, loaded with --config so the owner's own config files have no say. */
export const agentBrowserConfigPath = () => join(browserDir(), "agent-browser.config.json");

/** Path of the agent-browser binary for `version`; versioned so a pin bump never overwrites a running binary. */
export const agentBrowserPath = (version: string) => join(binDir(), `agent-browser-${version}${process.platform === "win32" ? ".exe" : ""}`);

/** Directory of the named profile; throws on a name that could escape profilesDir(). */
export function profileDir(name: string): string {
  if (!PROFILE_NAME_RE.test(name)) throw new Error(`invalid profile name ${JSON.stringify(name)}: use [a-z0-9][a-z0-9_-], at most 32 characters`);
  return join(profilesDir(), name);
}

const randomId = (len: number) => Math.random().toString(36).slice(2, 2 + len).padEnd(len, "0");

/**
 * Session id b-<callerId8>-<n>. A caller with no id (callerOf can return null) gets a random 4-char part, so two
 * anonymous CLI calls with the same counter do not collide.
 */
export function sessionId(callerId: string | null | undefined, n: number, rand: (len: number) => string = randomId): string {
  const part = (callerId ?? "").toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, CALLER_PART_LEN) || rand(ANON_ID_LEN);
  return `b-${part}-${n}`;
}
