import type { DriveActiveFrame, DriveResultFrame } from "../host/drive.types.ts";
import type { Warning } from "../host/health.ts";
import type { HostEvent, ManagerRecord } from "../host/host.types.ts";
import type { BoardSummary } from "../board/board.types.ts";
import type { OutsideSession } from "../managers/outside.sessions.ts";
import type { ShellInfo } from "./workspace.shells.ts";
import type { ShellHint } from "./workspace.shells.hints.ts";
import type { BrowserSessionView } from "./browser.api.ts";
import type { SeenView } from "./browser.seen.hub.ts";
import type { LedgerRow } from "../browser/browser.ledger.ts";
import type { BrowserClip } from "../voice/voice.types.ts";
import type { KeysEvent, KeySign } from "./keys.types.ts";
import type { Versions } from "./topics.ts";
import type { OutsideAction } from "../shortcuts/shortcuts.defaults.ts";
import type { AtOnceItem } from "../voice/at.once.types.ts";

// REST and WebSocket contract of /api/managers* and /api/approvals* (PLAN/10 §12).

/** One manager as the list shows it (the host record, status included). */
export type ManagerRow = ManagerRecord & {
  /** True when `cwd` no longer exists on disk (the folder was moved or deleted); absent otherwise. */
  cwdMissing?: true;
  /** Workers of this manager whose heartbeat went silent (never ended ones); absent on a bare record. */
  stalledWorkers?: number;
  /** Workers of this manager that still run, by their heartbeats; absent on a bare record. */
  workers?: number;
  /** Name of the division this manager runs for (its agent is `<id>-manager`); absent for Default and a plain agent. */
  division?: string;
  /** One-line Work board summary (host `list`); absent when the host could not build it. */
  board?: BoardSummary;
  /** Its session runs in another process (the owner resumed it in a terminal) while the host holds no child: that process's live state. */
  outside?: Pick<OutsideSession, "status" | "lastTs" | "workers">;
  /** Archived in the Workspace a moment ago: it closes once the Undo time is over (workspace.chats.closing.ts), and the Workspace lists it no more. */
  closing?: true;
};

/** GET /api/managers/divisions: what the start forms and pool rows need to name divisions. Default is implicit and not listed. */
export interface DivisionChoices {
  divisions: { id: string; name: string; roster: string[] }[];
  /** Division id set as default for the `cwd` asked about (`default` allowed); absent when none or no `cwd`. */
  projectDefault?: string;
}

/** GET /api/managers. `max` is `hostMaxManagers`. */
export interface ManagersList {
  managers: ManagerRow[];
  others: OutsideSession[];
  max: number;
  /** Host-level warnings from `ping` (state-corrupt, orphans-stopped); each is dismissed with POST /api/managers/host/dismiss. */
  hostHealth?: Warning[];
  /** When the running host started (its uptime); absent from older dashboards. */
  hostStartedAt?: string;
  /** The owner ran `host stop`; the UI shows "Host stopped by you" and never auto-starts. */
  hostStoppedByOwner?: true;
}

/** Where the UI sends the owner for a health action the host can't run (§7.5): a dashboard route or a CLI hint. */
export type HealthLink = { href: string } | { cli: string };

/** A health warning; `link` is set when `primaryAction.verb` is not a host verb. */
export type HealthItem = Warning & { link?: HealthLink };

/** GET /api/managers/:id: the host's status view with health links added. */
export interface ManagerDetail {
  manager: ManagerRow;
  events: unknown[];
  openCalls: unknown[];
  approvals: unknown[];
  health: HealthItem[];
  /** `crashMaxResumes`, the M of the chat's "Restarted after crash · N/M". */
  crashMax: number;
}

/** 503 body when the host can't be reached; the UI's one button calls POST /api/managers/host. */
export interface HostDownBody {
  error: string;
  action: "start-host";
  hostStoppedByOwner?: true;
}

/** Client → server WebSocket frames. `sub`/`unsub` also accept the long names. */
export type ClientFrame =
  /** `page`: this page load, the same after a reconnect; a page loaded before an update sends none. */
  | { type: "hello"; token?: string | null; page?: string }
  | { type: "sub" | "subscribe"; id: string }
  | { type: "unsub" | "unsubscribe"; id: string }
  | { type: "ping" }
  /** Terminal viewing (v0.6.2): the server answers `pty.snapshot`, then `pty` chunks. */
  | { type: "tsub"; id: string; cols?: number; rows?: number }
  | { type: "tunsub"; id: string }
  /** Keyboard bytes, base64. tin/tresize/tkey need input rights (loopback, or `terminalInput: "paired"`) and a writable dashboard. */
  | { type: "tin"; id: string; data: string }
  | { type: "tresize"; id: string; cols: number; rows: number }
  | { type: "tkey"; id: string; take: boolean }
  /** Workspace web shells (phase 4): `shin` is base64 ≤64 KiB, `shresize` counts from the size holder only (`claim` takes the hold); `fsub` is a project id from /api/workspace/roots. */
  | { type: "shsub"; id: string; /** This page reports what it has drawn (`shack`), so it is skipped while it is behind instead of cut off. */ acks?: true }
  | { type: "shunsub"; id: string }
  /** The page has drawn this many raw bytes of the shell more. */
  | { type: "shack"; id: string; bytes: number }
  | { type: "shin"; id: string; data: string }
  | { type: "shresize"; id: string; cols: number; rows: number; claim?: true }
  | { type: "fsub" | "funsub"; root: string }
  /**
   * Browser live view: `thumb` ≤1 fps, `stage` up to 30 fps (15 off loopback), `maxFps` lowers that (1-30). One stage
   * per socket: a new stage turns the old one into a thumb. At most 2 frames go unacked per viewer (`back`).
   */
  | { type: "bsub"; id: string; mode?: "thumb" | "stage"; maxFps?: number }
  | { type: "bunsub"; id: string }
  /** The viewer drew bframe `seq` (cumulative). With no ack for 5 s the server sends again anyway. */
  | { type: "back"; id: string; seq: number }
  /** Page input, relayed only while the owner holds control (else 409); input rights as for terminals (else 403). */
  | { type: "binput"; id: string; event: BrowserInputEvent }
  /** Navigate the page (input rights and the owner in control, as binput); `goto` needs an http(s) `url` (≤2048). One at a time per session. Answered with bnavres. */
  | { type: "bnav"; id: string; action: "back" | "forward" | "reload" | "goto"; url?: string }
  /** Wave 3, same rights as binput, each answered with one bopres. Switch to, open or close a tab (`tab` = tN; switch needs it, close defaults to the current one). */
  | { type: "btab"; id: string; action: "switch" | "new" | "close"; tab?: string }
  /** Copy the page's selection: the sender alone gets bclip, then bopres. */
  | { type: "bcopy"; id: string }
  /** Answer the open JS dialog: accept (with `text` for a prompt, ≤10k, sent literally) or dismiss. */
  | { type: "bdialog"; id: string; accept: boolean; text?: string }
  /** The owner's pane size in CSS pixels: the page is resized to it (clamped 500-1440 x 300-900, debounced) while the owner holds control. */
  | { type: "bresize"; id: string; w: number; h: number }
  /** Take over (`take: true`) or hand back the browser. */
  | { type: "bcontrol"; id: string; take: boolean }
  /** The owner closed the page's file chooser without picking (same rights as binput); answer it with POST /api/browser/sessions/:id/upload instead. */
  | { type: "bchooser"; id: string; cancel: true }
  /** Drive (T-838): the tab got focus or changed visibility; and its answer to a `drive` op (only taken from the tab it went to). */
  | DriveActiveFrame
  | DriveResultFrame
  | VoiceFrame
  | LinkFrame;

/**
 * The voice keys of a laptop, for the pages it has open here through its tunnel (voice.outside.linked.ts); only on a `?link=keys` socket.
 * `n` counts the events up from 1. `browser`: a browser on the laptop is connected to its end of the tunnel, asked after `tabs` was that;
 * null: it could not find out.
 */
export type LinkFrame = { type: "vlink"; n: number; ev: KeysEvent } | { type: "vlink"; browser: boolean | null; tabs: number };

/** What the laptop is told: show this sign, open the dashboard at its end of the tunnel, or how it stands here. `n`: the last event seen;
 *  `busy`: an earlier press still runs; `tabs` goes up whenever a page comes or goes at that port; `ago`: ms since a page was used, null = never. */
export type LinkedFrame =
  | { type: "vlink"; sign: KeySign }
  | { type: "vlink"; open: true }
  | { type: "vlink"; n: number; busy: boolean; tabs: number; pages: { mic: boolean; talk: boolean; ago: number | null }[] };

/**
 * Spoken replies (voice.relay.ts). `vpage`: sound can play in this page, it is on screen, the owner just used it, a conversation runs in it.
 * `on`: sound is switched on (or that conversation takes clips); `paused`: he paused it there; `reading`: a player there is active. Sent again
 * when one changes and on every new line. `ago`: ms since that input (a page on a new line tells of an earlier one). `asks`: it speaks only
 * with a lease; an earlier build does not say so. `hand`: he just pressed Go on here. Only on a new line, for a server that has just started:
 * `fresh`, its lease still runs; `have`, the clips it is not done with; `done`, the ids of the last ones it is done with.
 * `mic`: a dictation runs here (absent otherwise); only the voice keys pressed in another app read it, never who reads a reply.
 * `vclip`: a clip this page was given started, or is done with (played, skipped or dropped).
 * `vask`: may it speak? Answered by `vmay` with the same `n`. `vbye`: it is silent and gives the voice back.
 * `vkeyed`: what a `vkey` press did here, and again whenever that changes. `on`: the microphone is open; `paused`: a conversation that
 * waits; `off`: nothing runs; `blocked`: it could not start; `none`: nothing here takes it. `say`: that in the user's words, for the sign.
 * `vears`: he pressed Pause or Go on here while the computer from which he watches this screen reads (voice.ears.page.ts).
 */
export type VoiceFrame =
  | { type: "vpage"; audio: boolean; visible: boolean; input: boolean; ago?: number; talk: boolean; on?: boolean; paused?: boolean; reading?: boolean; asks?: true; hand?: true; mic?: true; fresh?: boolean; have?: ({ type: "voice"; base?: number } & BrowserClip)[]; done?: string[] }
  | { type: "vclip"; id: string; state: "start" | "end" }
  | { type: "vask"; n: number }
  | { type: "vbye" }
  | { type: "vears"; do: "pause" | "go" }
  | { type: "vkeyed"; press: string; state: "on" | "paused" | "off" | "blocked" | "none"; say?: string };

/** The computer from which this screen is watched reads a reply, or he paused it there. `name`: that computer. */
export interface EarsSign { state: "speaking" | "paused"; name: string; managerId?: string }

const MOVES = ["moveToBeginningOfLine", "moveToEndOfLine", "moveWordLeft", "moveWordRight", "moveToBeginningOfDocument", "moveToEndOfDocument"] as const;
/** Editing commands a key event may carry (Chrome's names). Paste is not one: it goes as input_insert_text. */
export const BROWSER_KEY_COMMANDS = ["selectAll", "copy", "cut", "undo", "redo", ...MOVES, ...MOVES.map((m) => `${m}AndModifySelection` as const)] as const;
export type BrowserKeyCommand = (typeof BROWSER_KEY_COMMANDS)[number];

/**
 * One page input event, in agent-browser's stream shape. Modifiers: 1 Alt, 2 Ctrl, 4 Meta, 8 Shift. Wheel: `mouseWheel`
 * with deltaX/deltaY. A shortcut: `rawKeyDown` with `windowsVirtualKeyCode` and `commands` (e.g. ["selectAll"]).
 * Paste: `input_insert_text` (≤10k characters). `input_text` is the v1 paste (one keyDown per character upstream).
 */
export type BrowserInputEvent =
  | { type: "input_mouse"; eventType: "mousePressed" | "mouseReleased" | "mouseMoved" | "mouseWheel"; x: number; y: number; button?: "left" | "middle" | "right" | "none"; clickCount?: number; deltaX?: number; deltaY?: number; modifiers?: number }
  | { type: "input_keyboard"; eventType: "keyDown" | "rawKeyDown" | "keyUp" | "char"; key: string; code?: string; text?: string; windowsVirtualKeyCode?: number; modifiers?: number; commands?: BrowserKeyCommand[] }
  | { type: "input_insert_text"; text: string }
  | { type: "input_text"; text: string };

/** One tab of a browser session (`id` is agent-browser's tN). */
export interface BrowserTab {
  id: string;
  title: string;
  url: string;
  active: boolean;
}

/** The browser client frame types. */
export const BROWSER_FRAMES = ["bsub", "bunsub", "back", "binput", "bnav", "btab", "bcopy", "bdialog", "bresize", "bcontrol", "bchooser"] as const;
export type BrowserFrame = Extract<ClientFrame, { type: (typeof BROWSER_FRAMES)[number] }>;

/** The terminal client frame types. */
export const TERM_FRAMES = ["tsub", "tunsub", "tin", "tresize", "tkey"] as const;
export type TermFrame = Extract<ClientFrame, { type: (typeof TERM_FRAMES)[number] }>;

/** The shell and file-watch client frame types. */
export const SHELL_FRAMES = ["shsub", "shunsub", "shack", "shin", "shresize", "fsub", "funsub"] as const;
export type ShellFrame = Extract<ClientFrame, { type: (typeof SHELL_FRAMES)[number] }>;

/** Server → client frames: every HostEvent as is, plus these. */
export type ServerFrame =
  | HostEvent
  /** A spoken clip for the page that reads it aloud. `elsewhere`: another page does, this one only shows it. `again`: shown before, on its way to a new reader; `base` is then what its `seq` was lowered by. */
  | ({ type: "voice"; elsewhere?: true; again?: true; base?: number } & BrowserClip)
  /** The answer to `vask`: it may speak for `ms` from the moment it asked; 0: another page has the reply, it drops it. */
  | { type: "vmay"; n: number; ms: number }
  /** Another page speaks (or no longer does), so Space and Esc stop it from here too. */
  | { type: "vplaying"; on: boolean }
  /** This page is the one that reads, and he does not hear it: its computer's screen is watched from another one (or no longer). */
  | { type: "vunheard"; on: boolean }
  /** What the computer from which this screen is watched does with the replies, for the sign of this page; `idle` ends it. */
  | ({ type: "vears" } & (EarsSign | { state: "idle" }))
  /** Another page took over what this one was reading, or it was stopped while the line was down: it drops it, without telling the host. */
  | { type: "vdrop" }
  /** A voice key heard while another app is in front (shortcuts.defaults.ts), for the one page that acts on it: pressed or released. `lost`: end whatever runs now. */
  | { type: "vkey"; press: string; action: OutsideAction; down: boolean; lost?: true }
  /** The sign of that press still shows; a page that hears no more beats ends what an outside key began. */
  | { type: "vbeat"; press: string }
  /** The sentences the app said at once for that manager, all of them (at.once.store.ts). */
  | { type: "atonce"; managerId: string; items: AtOnceItem[] }
  | LinkedFrame
  | { type: "health"; managerId: string; health: HealthItem[] }
  /** `you`: the server-derived keyboard identity of this connection, `loopback#<tag>` (one per socket) or the device id. */
  /** `own`: the page is on this computer, for sounds only, never access or trust; absent = the connection does not say (or an older server). */
  | { type: "ready"; you: string; own?: boolean }
  | { type: "pong" }
  /** Sent after `ready` and after data changes: counters only (topics.ts), never content. */
  | ({ type: "changed" } & Versions)
  | { type: "revoked" }
  | { type: "error"; managerId?: string; status?: number; error: string }
  /** A refused terminal action (`id` = the manager): 400 bad frame, 403 no input rights, else the host's status (503 host down). */
  | { type: "terror"; id: string; error: string; status: number }
  | { type: "sh.snapshot"; id: string; data: string; cols: number; rows: number }
  | { type: "sh.size"; id: string; cols: number; rows: number; holder: "you" | "other" | null }
  | { type: "sh.data"; id: string; data: string }
  | { type: "sh.exit"; id: string; code: number | null; signal: string | null }
  | { type: "sh.hint"; id: string; hint: ShellHint }
  | { type: "sh.list"; root: string; items: ShellInfo[] }
  /** A refused shell or watch action (`id` = the shell id, or the root for fsub): 400 bad frame, 403 no rights, 404 unknown. */
  | { type: "sherror"; id: string; error: string; status: number }
  /** Paths (relative, ≤200) that changed under the subscribed root; `overflow` when there were more. */
  | { type: "fs"; root: string; paths: string[]; overflow?: true }
  /** One JPEG frame (base64) of a browser session, `w`x`h` its page size; ack it with `back {id, seq}` once drawn. `seq` rises per session, across stream reconnects. `app`: the program in it, only for the Mac's screen. */
  | { type: "bframe"; id: string; seq: number; data: string; w: number; h: number; app?: string | null }
  /**
   * The page state of a watched session, sent to its viewers on change and on joining. `url` (and each tab's) is the full
   * URL only for a socket with input rights, else host and path. `stream`: connecting, live, or ended (a berror follows).
   */
  | { type: "bstate"; id: string; url: string; tabs: BrowserTab[]; stream: "connecting" | "live" | "ended"; loading: boolean }
  /**
   * Every browser session on this machine, sent to each socket whenever the list changes; `seen` = browsers we did not
   * start (never closed automatically; starter null = Unknown), `seenError` = the last process scan's failure,
   * `cap` = the most browsers at once on this machine.
   */
  | { type: "bevent"; sessions: BrowserSessionView[]; seen?: SeenView[]; seenError?: string | null; cap?: number }
  /**
   * New ledger rows of a watched session, at most once a second, to its viewers. `from` is the position (`n`) of the first
   * row; a page that has rows up to some other `from`, or gets `reset`, loads the list again (a dropped or oversized batch).
   */
  | { type: "bstep"; id: string; from: number; rows: (LedgerRow & { n: number })[]; reset?: true }
  /** The outcome of a bnav; `error` is one short line. While it runs, bstate carries loading: true. */
  | { type: "bnavres"; id: string; ok: boolean; error?: string }
  /** The page's selected text (≤100k characters), only to the socket that sent bcopy. */
  | { type: "bclip"; id: string; text: string }
  /** A JS dialog (confirm, prompt, beforeunload) the page waits on, or `closed`: sent to viewers with input rights while the owner holds control. */
  | { type: "bdialog"; id: string; kind: "alert" | "confirm" | "prompt" | "beforeunload"; message: string; prompt?: string }
  | { type: "bdialog"; id: string; closed: true }
  /** The page opened a file chooser (`multiple`: it takes several files), or `closed` (answered, cancelled, page navigated, owner let go): to viewers with input rights while the owner holds control. */
  | { type: "bchooser"; id: string; multiple: boolean }
  | { type: "bchooser"; id: string; closed: true }
  /** How many files the session's downloads folder holds, to viewers with input rights: on joining and when it changes. */
  | { type: "bdownloads"; id: string; count: number }
  /** The outcome of a btab, bcopy, bdialog or bresize, to its sender; `error` is one short line. */
  | { type: "bopres"; id: string; op: "tab" | "copy" | "dialog" | "resize"; ok: boolean; error?: string }
  /** A refused browser action: 400 bad frame, 403 no input rights, 404 no session, 409 owner not in control, 429 backed up, 502 stream failed. */
  | { type: "berror"; id: string; error: string; status: number };

/** WebSocket close codes (§12). */
export const WS_CLOSE = { badHello: 4401, revoked: 4403, tooSlow: 4408 } as const;
