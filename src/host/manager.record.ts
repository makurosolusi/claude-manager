import type { ConnStamp } from "../claude/connections.types.ts";
import type { PermissionMode } from "../policy/policy.types.ts";
import type { TurnError } from "./connection.types.ts";
import type { ModeBack, ModeTask } from "./task.mode.ts";
import type { WaitingOn } from "./waiting.on.ts";

// One manager session the host owns, as persisted in host/state.json; host.types.ts re-exports it with the verbs.

/** Manager lifecycle status (PLAN/10 §4.2). */
export type ManagerStatus = "starting" | "working" | "needs_you" | "waiting" | "suspended" | "stuck" | "exited";
/**
 * Why a manager's process ended (PLAN/10 §4.2). `missing-transcript` = a resume found no conversation (the UI offers
 * Restore from the vault).
 */
export type ExitReason =
  | "owner" | "reaped" | "crash" | "crash-loop" | "crash-unsafe" | "startup-failed" | "bg-session" | "host-restart" | "missing-transcript"
  /** Interrupted by the budget guard: spend reached the runaway ratio (PLAN/15). */
  | "budget"
  | "connection" // stopped to move to another Claude connection after a real failure; never a crash
  /** A restart of the session (connection, agent or mode switch) that starts the child again at once; never the owner's stop. */
  | "restart"
  /** A quiet chat the host put to sleep when it shut down. Nothing starts it but a message or the owner. */
  | "host-stop"
  /** The host interrupted a running turn (send-now, a host rule) and the child ended: not the owner's doing. */
  | "cut";

/** Who interrupted or stopped a turn. Only `owner` is a person (a dashboard, Telegram or CLI action by the owner). */
export type StopSource = "owner" | "budget" | "send-now" | "host" | "restart";
/** Who cut the turn and the rule that did it (`rule` is a short host text, never prompt or tool text). */
export interface CutBy { by: StopSource; rule?: string }

/** One manager session the host owns (PLAN/10 §4.2). */
export interface ManagerRecord {
  /** Claude session UUID (also the URL id). A fork gets its own, passed as `--session-id` next to `--fork-session`. */
  id: string;
  cwd: string;
  /** §7.4 key of the git root. */
  projectKey: string;
  /** Key of the project brain (`projectKeyOf(cwd)`, same as `projectKey`); the `brain.*` verbs take it. */
  brainKey: string;
  /** Main agent, default "manager". */
  agent: string;
  mode: "chat" | "terminal";
  pinned: boolean;
  /** Last status; kept in state.json so a restart knows who was `working`. */
  status: ManagerStatus;
  /** Found once after init. */
  transcriptPath: string | null;
  createdAt: string;
  lastEventAt: string | null;
  pid: number | null;
  exit: {
    code: number | null; signal: string | null; at: string; reason: ExitReason; detail?: string;
    /** `signed-out`: the child could not start because Claude is not signed in. `interrupted`: suspended mid-work, not by the owner. */
    problem?: "signed-out" | "interrupted";
    /** Who interrupted the turn before the child ended, when something did: a rule of the host, or a person (`owner`). */
    cut?: CutBy;
    /** `reason: "budget"` only: the pause is over (raised, switched off, a new day). The chat stays suspended until a send or Resume. */
    lifted?: true;
    /** `reason: "budget"` only: it was made to go on by itself after this cut, whether that worked or not. Never twice. */
    wentOn?: true;
    /** Open tasks when the watchdog found it still suspended (suspend.watch.ts); the status event carries the alert to Telegram. */
    stillOpen?: number;
  } | null;
  /** ISO times of crashes, pruned to the crash window; each earlier one was followed by a resume (automatic or the owner's). */
  restarts: string[];
  /** The entries of `restarts` that were a resume after a host restart (autopilot's boot wake), not a crash: the chat labels them as a restart, not a crash. */
  hostResumes?: string[];
  /** When the pending automatic crash resume fires (§7.3), for the UI countdown; unset when none is pending. */
  resumeAt?: string;
  /** When it last went on by itself after a spending pause (ms), for the chat's one line. */
  wentOnAt?: number;
  /** Session a `continue { mode: "fork" }` branched from. */
  forkedFrom?: string;
  /** The chat this one goes on from (chat.next.ts): its Claude session and title. */
  continuedFrom?: { session: string; title?: string };
  /** The chat whose work this one is about to get; gone once it was told (chat.next.ts). */
  takesOver?: string;
  /** The chat that goes on with this one's work. */
  continuedIn?: string;
  /** What `recover { note: true }` tells the manager: the crash or host-restart note of its last unplanned exit. */
  note?: string;
  /** `note` as it was when it held only the owner's own held turns; anything appended since makes the two differ. */
  ownerNote?: string;
  /** What it was last given to do, or what waits in `note`, is neither the owner's own words nor a follow-up of them: no lent mode for it (manager.lend.ts). */
  otherWork?: true;
  /** Uuids of unread turns folded into `note` whose stored images go with it (the note's turn carries them again); cleared with `note`. */
  noteImages?: string[];
  /**
   * The turns in `note` that a child ended without reading; cleared with `note`. `his`: how many are the owner's own words, `said` the
   * start of the first of those. `chars`: the length of `note` while it holds nothing else.
   */
  unread?: { uuids: string[]; his: number; said?: string; chars?: number };
  /** His messages waiting for a free place (start.line.ts); `seq`: the order across chats. `images`: stored under `uuid`. */
  line?: { seq: number; uuid: string; text: string; images?: true }[];
  /** While in `line`: how many chats start before this one. */
  waitsBefore?: number;
  /** His messages a chat was given and has not read (manager.takeback.ts), in the order sent, so every page lists them. `images`: how many. */
  waiting?: { uuid: string; text: string; images?: number }[];
  /** Owner-picked model: a tier alias ("haiku" | "sonnet" | "opus") or a full model id; unset = the role default (Opus for "manager"). */
  model?: string;
  /** A Workspace chat: the idle reaper pauses it after `workspaceIdleStopMin` instead of `hostIdleSuspendMin`. */
  workspace?: true;
  /** T-854: the owner's Central agent (one per host): thinks with him across every project and routes work to project managers; never edits a project itself. */
  central?: true;
  /** Owner-given display name (1-60 chars, trimmed); unset = the UI shows the project folder. */
  name?: string;
  /** Permanent identity "<machine> · <project folder>" (manager.label.ts), unique on this machine; set at creation or first load, never renamed. */
  label?: string;
  /** Short call name, unique on this device (manager.animals.ts): an animal at first (English by default), the owner may rename it. Addressed as <callName>@<project>. */
  callName?: string;
  /** Who chose `callName`: the host (a pool animal) or the owner (`callname` verb); unset on records from before this field. */
  callNameSource?: "auto" | "owner";
  /** Earlier auto call names (the Indonesian one before the English default); a call address with one still finds this manager. */
  aliases?: string[];
  /** Animal id of the avatar (emoji and colour come from the pool); kept when the owner renames the call name. */
  animal?: string;
  /** Owner-picked effort level (`ROLE_EFFORTS`); unset = Claude Code's own default. */
  effort?: string;
  /** The level Claude Code says the chat child really uses (`get_settings`); unset = it did not say. */
  effortNow?: string;
  /** The Claude session name claude-manager generated for it (session.name.ts); the dashboard ignores a custom title equal to it. */
  sessionName?: string;
  /** The chat's one title for every view (server/chat.title.ts), and the rank of its source (lower wins); never replaced by an empty or lower-ranked one. */
  title?: string;
  titleRank?: 1 | 2 | 3 | 4;
  /** Owner-picked permission mode (`permissionMode` verb); wins over the policy preset at the next spawn. */
  permissionMode?: PermissionMode;
  /** "Don't ask" lent for one task (task.mode.ts); `permissionMode` stays the chat's own mode. */
  modeTask?: ModeTask;
  /** How the last loan ended, for the chat's one line. */
  modeBack?: ModeBack;
  /** The live Claude session when `/clear` replaced it (the record `id` stays); resume and transcript lookup use it. */
  sessionId?: string;
  /** The sessions it left that way, each with the time it did: what they spent until then is still this chat's (budget.sessions.ts). */
  pastSessions?: Record<string, string>;
  /** A job run's own session: its child carries CLAUDE_MANAGER_UNATTENDED=1 (no push/deploy asks) and it is never pinned. */
  unattended?: boolean;
  /** Derived by the `list` and `status` verbs, never persisted: when a `suspended` manager stopped (its exit time); null otherwise. */
  suspendedSince?: string | null;
  /** Derived by the `list` and `status` verbs, never persisted: what a "waiting" manager waits on; null = unknown. */
  waitingOn?: WaitingOn | null;
  /** The Claude connection of the current (or last) child; whether its last turn ended without an error, else why. */
  conn?: ConnStamp;
  /** The entries this chat stays off because they refused its size: id, token fingerprint and when, oldest first. */
  sizeRefused?: { entry: string; fp: string | null; at: string }[];
  /** The connection the failover chose for this chat alone while it stays off a refusing one; the current pick is not it. */
  ownPick?: { entry: string; fp: string | null; at: string };
  lastTurnOk?: boolean;
  /** Its last turn answered another device's message (manager.message.ts): Drive wakes it again only after its next real turn. */
  afterMessage?: boolean;
  /** The owner stopped its last real turn: Drive holds until another real turn ends. A message turn leaves it as it was. */
  ownerStopHeld?: boolean;
  /** A message turn woke it after a host shutdown (`host-stop`): Drive holds until a real turn ends, as after his stop, but he did not stop it. */
  hostStopHeld?: true;
  lastError?: TurnError;
  /** Claude Code version of the current (or last) chat child, from its init; a host update reaches it only by a restart. */
  claudeVersion?: string;
}

/** Longest owner-given manager name (`rename`). */
export const MANAGER_NAME_MAX = 60;

/** When a suspended manager stopped (its exit time), else null: the `suspendedSince` the list and status verbs add. */
export const suspendedSince = (m: Pick<ManagerRecord, "status" | "exit">): string | null => (m.status === "suspended" && m.exit ? m.exit.at : null);
