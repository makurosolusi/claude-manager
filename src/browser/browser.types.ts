import type { BreakSite } from "../web/lib/break.site.ts";
import type { PermissionName } from "./browser.permissions.text.ts";

/**
 * The saved profile of the owner's short videos. Private: agents cannot use it, and no page address, title, thumbnail
 * or history row of a session on it is ever kept.
 */
export const VIDEO_PROFILE = "video";

/** Who holds the browser right now. */
export type Control = "agent" | "owner";

/** Who opened a session: an agent with `browser open`, or the owner from the dashboard (New browser, Log in). */
export type StartedBy = "agent" | "owner";

/** The one agent using an owner-started session; the first agent to run a verb on it claims it. */
export interface AttachedAgent {
  callerId: string | null;
  agent: string;
}

/** The agent that opened a session ("owner" with a null callerId when the owner started it). */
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
  /** The page title, from the agent's last step or the live stream; absent in older files. */
  title?: string;
  control: Control;
  attention: string | null;
  headed: boolean;
  /** Absent in files written before v2: read it as "agent". */
  startedBy?: StartedBy;
  /** Owner-started sessions only: the agent attached to it; null or absent while none is. */
  attached?: AttachedAgent | null;
  /** True for a "Log in to a profile" session: closing it (Done) records the profile's lastLoginAt. */
  login?: boolean;
  /** Set only on the owner's short-video session: the site it is on (never the page he watches). */
  videoSite?: BreakSite;
  /** The element the agent last acted on (page CSS pixels), for the manager cursor on the live view. */
  cursor?: BrowserCursor | null;
  /** A risky action held for the owner's yes (browser.gate.ts); null or absent when none is. */
  gate?: BrowserGate | null;
  /** What the owner last pointed at in the live view, told to the agent on its next command. */
  pointed?: OwnerPoint | null;
  /** What a site on the page wants to use and the owner has not answered yet; null or absent when nothing. */
  ask?: BrowserAsk | null;
  /** Why an allowed site still gets no camera, microphone or location (the computer refuses or waits). */
  deviceNote?: string | null;
}

/** A site's question for the owner (src/server/browser.permissions.ts); `computer` is the machine the browser runs on. */
export interface BrowserAsk {
  id: string;
  origin: string;
  wants: PermissionName[];
  at: number;
  computer: string;
}

/** The box of the element an action targets and a short label ("click Sign in"). */
export interface BrowserCursor {
  x: number;
  y: number;
  w: number;
  h: number;
  label: string;
  at: number;
}

/** One held action: `key` is verb plus selector; the owner's answer is null until given. */
export interface BrowserGate {
  key: string;
  verb: string;
  name: string;
  at: number;
  answer: "yes" | "no" | null;
  answeredAt?: number;
  /** When the witness (browser.ordered.ts) last began to judge it: only a newer message of his brings the witness back. */
  judgedAt?: number;
  /** The step and its page in the witness's words, and the chat whose agent was held: kept with his answer (host/owner.steps.ts), never shown. */
  about?: { chat: string; does: string; place: string };
}

/** "button "Sign in"": role and accessible name, never an input value. */
export interface OwnerPoint {
  text: string;
  at: number;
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
