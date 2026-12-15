/** Who holds the browser right now. */
export type Control = "agent" | "owner";

/** The agent that opened a session. */
export interface SessionOwner {
  callerId: string | null;
  agent: string;
  task: string;
}

/** One browser session; one JSON file each under browserDir()/sessions. */
export interface SessionRec {
  id: string;
  owner: SessionOwner;
  profile: string;
  /** Clone directory name when the profile was busy, else null. */
  clone: string | null;
  streamPort: number | null;
  /** Pid of the agent-browser daemon, for the exact-pid fallback kill; never matched by name. */
  daemonPid: number | null;
  createdAt: number;
  lastBeat: number;
  lastAction: string;
  /** Host and path only, no query. */
  url: string;
  control: Control;
  attention: string | null;
  headed: boolean;
}

/** A Chrome found on this machine. */
export interface ChromeInfo {
  path: string;
  /** Full version, e.g. "131.0.6778.86". */
  version: string;
  major: number;
}

/** Whether the launch looks like a real Chrome: off when none was found. */
export type Stealth = "on" | "off";

/** Inputs to the launch argv. */
export interface LaunchOpts {
  session: string;
  profileDir: string;
  chrome: ChromeInfo | null;
  /** True only for `browser login`. */
  headed?: boolean;
  /** Overrides process.platform when deriving the user agent (tests). */
  platform?: string;
}
