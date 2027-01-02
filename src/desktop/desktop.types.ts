export const DESKTOP_ID = "b-desktop-1";
export const ASK_MS = 600_000, YES_MS = 120_000, QUIET_MS = 5_000, IDLE_MS = 120_000, TEXT_MAX = 2_000, NODES_MAX = 160;
export type Which = "ax" | "screen";
export type Grants = Record<Which, boolean>;
export type Rect = { x: number; y: number; w: number; h: number }; // global points
export type Display = Rect & { id: number; pxW: number; pxH: number };
/** on: a checkbox, switch or radio button, null when mixed; enabled only when false. */
export interface Node { ref: number; role: string; name: string; frame: Rect; secure: boolean; on?: boolean | null; enabled?: boolean }
/** view: what the picture shows, in global points, and its size in pixels. same: picture and list are as in the look its agent was shown before. */
export interface Snap { id: string; app: string; bundleId: string; windowId: number; title: string; display: Display; nodes: Node[]; view?: { frame: Rect; px: [number, number] }; image?: string; same?: true }
/** The window a look was made of. */
export type Shown = Pick<Snap, "bundleId" | "windowId">;
/** No window is this one: for who was told that there is none to read, or whose steps left it open. */
export const UNSEEN: Shown = { bundleId: "", windowId: -1 };
export type Point = { ref: number } | { px: [number, number] }; // px: pixel in the snap's image
export type Kind = "button" | "link" | "field" | "checkbox" | "radio" | "menu" | "tab" | "row" | "image" | "text";
/** nth counts from 1 in reading order; starts: the name may go on after this. */
export interface Named { name: string; kind?: Kind; nth?: number; starts?: true }
/** What a step does with the thing it names: of several with that name, those that can take it go first. */
export type For = "press" | "fill" | "set" | "pick" | "text" | "scroll";
export type Hold = "shift" | "alt" | "cmd" | "ctrl";
export type Box = [x: number, y: number, w: number, h: number];
export type Edge = "top" | "bottom" | "left" | "right";
/** The places of macOS itself, which belong to no window. */
export type Zone = "menubar" | "dock" | "desktop" | "notifications";
/** Where a step works. A window by its title, starts and nth as in Named, or by the program that has only this one. */
export type Place = { at: "window"; title: string; starts?: true; nth?: number } | { at: Zone };
/** A place the helper has found. */
export interface On { at: Place["at"]; pid: number; windowId: number }
export type WindowOp = "move" | "size" | "fill" | "left" | "right" | "min" | "full" | "close";
/** The program whose panel has the keys, such as Spotlight, over the one in front. */
export interface Owner { pid: number; app: string; bundleId: string }
/** A program and its window. */
export interface Front { pid: number; app: string; bundleId: string; title: string; windowId: number; owner?: Owner }
/**
 * What a Dock icon, an item in a stack of the Dock or the chosen row of Spotlight opens, or what an Open window would; a folder opens in Finder. In Finder, also on the desktop: the item clicked twice, or the
 * selected ones for cmd+o, cmd+down and a menu item. runs: one of them is a program that cannot be named, a script, an installer or has no ending; `app`
 * is then that item's name. category: LSApplicationCategoryType of the program. All of it is part of the hash.
 */
export interface Opens { kind: "program" | "folder" | "file" | "other"; app?: string; bundleId?: string; category?: string; runs?: true }
export type Act =
  // ms: the button is held that long.
  | { verb: "click"; snap: string; at: Point; button?: "left" | "right" | "middle"; count?: 1 | 2 | 3; ms?: number; hold?: Hold[] }
  // pauseMs: the wait at the end, before the button is let go.
  | { verb: "drag"; snap: string; at: Point; to: Point; pauseMs?: number; hold?: Hold[] }
  // One of three: by dx,dy, to an edge, or until the thing with that name is in view.
  | ({ verb: "scroll"; snap: string; at: Point; hold?: Hold[] } & ({ dx: number; dy: number } | { edge: Edge } | { until: Named }))
  | { verb: "type"; snap: string; text: string }
  | { verb: "key"; snap: string; keys: string; times?: number; ms?: number } // "cmd+shift+s"; pressed `times` over, or held `ms`
  | { verb: "hover"; snap: string; at: Point }
  // text may be "". later: set by a list whose next step fills too, never by an agent: so many fields wait already for the second look they get together.
  | { verb: "fill"; snap: string; at: Point; text: string; later?: number }
  | { verb: "set"; snap: string; at: Point; value: string } // "7", "-1.5", "40%", "2026-12-31", "14:30" or "2026-12-31 14:30"
  // mark: the text, with `end` up to the end of the first `end` after it. before, after: only the caret, next to it. nth counts from 1.
  | { verb: "select"; snap: string; at: Point; text: string; end?: string; nth?: number; mode: "mark" | "before" | "after" }
  | { verb: "pick"; snap: string; at: Point; rows: string[] } // exactly these rows, or the one value of a pop-up
  | { verb: "choose"; snap: string; path: string[] } // menus from the menu bar down; a part that ends with "…" may go on after it
  // The window at work. x, y: its top left corner in points of the whole screen, for move; w, h: for size.
  | { verb: "window"; snap: string; op: WindowOp; x?: number; y?: number; w?: number; h?: number }
  // Answers the Open or Save window in front. path: whole, from / or ~/ as written; for the helper, the question and the agent only: never log, store or show it elsewhere.
  | { verb: "file"; snap: string; path: string }
  // With at: points (as Rect) from the top left corner of that element; without: pixels of the snap's picture. Fractions allowed.
  | { verb: "draw"; snap: string; at?: Point; strokes: [number, number][][] }
  // Closes every notification, wherever the agent works: it has no place and nothing else to say.
  | { verb: "clear"; snap: string };
/** An act whose places may be given by name; the broker looks each up just before the step. */
export type Spot = Point | Named;
/** Where a drag into another window ends when nothing there is named. */
export interface Middle { middle: true }
export type StepAct = Exclude<Act, { verb: "draw" }> extends infer A ? A extends Act ? { [K in keyof A as K extends "snap" ? never : K]: A[K] extends Point ? (K extends "to" ? Spot | Middle : Spot) : A[K] } : never : never;
/** What a press leads to. */
export const CONSEQUENCES = ["none", "send", "call", "delete", "pay", "post", "leave", "accept", "run"] as const;
export type Consequence = (typeof CONSEQUENCES)[number];
/** The same words explained, in every text an agent reads: a word without its meaning made one ask the owner before a sum. */
export const CONSEQUENCES_MEAN =
  "none = it stays here and nothing is lost: it opens, shows, types, calculates, moves, plays or changes something that can be put back; " +
  "send = a message, a mail, a form or a file goes out; call = a call starts; delete = something of the owner is removed; " +
  "pay = money moves or an order is placed; post = others can see it; leave = he ends a call, a meeting or a session, or signs out; " +
  "accept = somebody or something gets access, a permission or an agreement; " +
  "run = a command, a script or a program is started or ended, or a setting of this computer changes";
/** What a step closes when a rule asks about it for that reason alone: a manager chat may answer such a question itself. Said by the rules, never by an agent. */
export const CLOSES = ["program", "window", "windows"] as const;
export type Closes = (typeof CLOSES)[number];
/** The agent's own word on a press, the end of a step: `as "send: to Rina: 7 am works"`. It may raise a question and never takes one away. what: "" when it said none. */
export interface Claim { leads: Consequence; what: string }
export const CLAIM_MAX = 120;
/** What the owner wants to be asked before: what has a consequence (also when nothing is stored), that and whatever nobody knows, or nothing. */
export const ASK_CHOICES = ["risky", "unknown", "nothing"] as const;
export type AskChoice = (typeof ASK_CHOICES)[number];
/** text: the line as written. It may hold typed text: it goes back to the agent only, never to a log, the audit or the page. */
export type Step = { line: number; text: string; place?: Place; claim?: Claim } & (
  | { do: "app"; name: string }
  | { do: "front" } // brings the window `place`, or the one at work, to the front, also one that is minimised
  // set: check (true) and uncheck (false), sent as a click. end: where a drag ends that begins in `place`.
  | { do: "act"; act: StepAct; set?: boolean; end?: Place }
  | { do: "draw"; path: string; viewBox?: Box; in?: Spot; box?: Box } // path data; the broker fits it once it knows the place
  | { do: "wait"; for: Named; gone: boolean; ms: number }
  | { do: "pause"; ms: number }
  // The whole text of `at`, or without it of what is at work. Its own request to the helper, never an act, and never asked.
  | { do: "read"; at?: Spot; from?: number });
export const READ_FROM_MAX = 10_000_000;
/**
 * The helper's answer to `read {named? | at?+snap?, from?, on?, behind?}`. `from` and `more` (characters left after `text`)
 * count UTF-16 units, as NSString does. The text is for the agent only: never log, store or show it.
 */
export interface ReadAnswer { text: string; more?: number }
/** What the helper and the server must understand for set, select, pick, choose and the newer pointer and key fields. The helper's hello says `speaks`; missing means 1. */
export const SPEAKS = 2;
/** The same for `clear`, which came later. Asked for only by a list that holds it, so that an older helper still does all others. */
export const SPEAKS_CLEAR = 4;
/** First in a list that uses one of these acts, so that an older server refuses all of it. It is no step: the server takes it away before it counts. */
export type Needs = { line: number; text: string; do: "needs"; v: number };
/** row: the texts of its own row or list entry, also the first of `context`; an older helper does not send it. id: in macOS's own places, where names are in the language of the Mac, and where the name is empty or says only Stop; an older helper does not send it there. */
export interface Target { role: string; subrole: string; name: string; help: string; row?: string[]; context: string[]; secure: boolean; trash: boolean; id?: string }
/** key: menu command of a shortcut, or default button for Enter; null = not found. */
// hash: the target itself, with its row. around: the window's title and the texts around it. spot: the same element in a new look has the same spot
export interface Probe { hash: string; around?: string; spot: string; pid: number; app: string; bundleId: string; title: string; target: Target; to?: Target; effect?: string | null; crop?: string;
  // The focused text field Enter goes to (text "" in a web page). May hold what the owner typed: never log, store or show it.
  enterIn?: { web: boolean; text: string };
  // on: a checkbox, switch or radio button; null: mixed. Both are part of the hash.
  on?: boolean | null; enabled?: boolean;
  owner?: Owner; opens?: Opens;
  // The program and window a drag ends in, part of the hash; missing: the window it began in. category: LSApplicationCategoryType of that program; without `end`: of the program at work, which an older helper says only with `panel` and `pastes`.
  end?: Front; category?: string;
  // Part of the hash: the target lies in a web page, or the helper cannot tell. An older helper does not say it.
  web?: true;
  // Only for cmd+v and a menu item Paste, part of the hash: the clipboard holds files.
  pastes?: "files";
  // For every step in it, part of the hash: the Open or Save window in front and its default button; missing: there is none. own: the target is that button.
  // folders: only for a step that ends a Save window, the values of its pop-ups, as "Where" is not told apart from a file format; as secret as `paths`.
  // foldersCut: not all of that window was read, so "Where" can be missing in `folders`. An older helper does not say it.
  panel?: { kind: "open" | "save"; button: string; own?: true; folders?: string[]; foldersCut?: true };
  // Part of the hash: the folder a paste, move or drop in Finder goes into, and in an Open or Save window what is chosen or pressed there. Missing: not
  // known. For the rules and the yes key only: never log, store or show it.
  paths?: string[];
  // Only for `clear`: how many notifications are there. Not part of the hash, so a yes holds when new ones came. Their text is never sent.
  notifications?: number;
  /**
   * Only when the probe asked for it (`view: true`), taken anew, secrets black, and never part of the hash. image: the window (JPEG, base64), `size` in
   * its pixels. px: the middle of the target there, for keys that of what has the keyboard; crop: 300x200 points around it. Both are missing without
   * such a place. An older helper sends no view. For the second look only: never log, store or show it.
   */
  view?: { image: string; size: [number, number]; px?: [number, number]; crop?: string };
  /** Set by the server, never by the helper: the place it was looked at in. Missing: the window in front. */
  where?: Zone | "behind" }
export type Risk = "pay" | "send" | "publish" | "delete" | "login" | "install" | "sign" | "protected-app" | "unnamed" | "enter" | "shortcut";
export interface Agent { id: string; name: string }
/** What the owner is told besides the name: the typed text or the file, the key pressed, where a drag ends, or the value, rows or menu path chosen. */
export interface AskDetail { kind: "text" | "keys" | "to" | "value"; text: string }
export interface Ask { id: string; key: string; agent: Agent; verb: Act["verb"]; risk: Risk; /** What it leads to, for the words of the question only: by the agent or the second look when no name says so, never "none"; or what it closes. */ leads?: Consequence | Closes; /** Its manager chat may answer it. */ closes?: Closes; name: string; app: string; detail?: AskDetail; crop?: string; at: number; until: number }
export type Reason = "off" | "unsupported" | "permission" | "locked" | "busy" | "paused" | "asking" | "stopped" | "see-first" | "changed" | "secure" | "never" | "denied" | "helper" | "bad-input"
  | "not-found" | "ambiguous" | "covered" | "disabled" | "not-as-typed" | "other-app" | "away";
/** Something that nearly fits a name. A window also says its program, its number, where it lies ("left top") and its size ("700x500"). */
export interface NearBy { kind: string; name: string; app?: string; bundleId?: string; nth?: number; at?: string; size?: string }
/** The whole screen: a picture of each display, and every window agents may see. leftOut: how many they may not. */
export interface ScreenView {
  displays: { id: number; frame: Rect; image?: string }[];
  windows: { app: string; bundleId: string; title: string; frame: Rect; display: number; away?: boolean }[];
  leftOut: number;
}
/** text, more: of a `read`, given out once and then forgotten. again: the step that reads the rest. */
export interface DoneStep { line: number; note?: string; proof?: string; text?: string; more?: number; again?: string }
/** A list of steps, running or ended. more: still running, ask again. left: the steps not done. proof: the name of what the helper saw change ("goal": it shows what was asked), never a text of the screen. */
export interface RunView { id: string; of: number; done: DoneStep[]; ms: number; more: boolean;
  stop?: { line: number; why: Exclude<ActResult, { ok: true }>; near?: NearBy[] }; left: { line: number; text: string }[]; snap?: Snap;
  /** Of a list behind: its program's name, or the agent's words for it while it was not found. */
  behind?: string }
/**
 * A whole job of an agent (`desktop job`), running or ended. did, unsure, left: the steps as written, `left` only those of the last
 * list. held: the question the owner is asked now; `news`: it was not told before. end: the result in the session's words, or why
 * there is none; `why` when the Mac refused. Steps, `end.text` and the look are for the agent only, never for a log.
 */
export interface JobView { id: string; more: boolean; ms: number; did: string[]; unsure: string[]; left: { text: string; why?: string }[];
  held?: Ask; news?: true; end?: { done: boolean; text: string; why?: Reason; /** `text` is the session's own, which may quote the screen. */ said?: true }; snap?: Snap }
/** How far a step got: characters typed, or, for the verb `key`, presses of the key. Never both. */
export interface Count { typed?: number; presses?: number }
/** began: a button or key went out. A list that started always answers ok, also when it stopped. unconfirmed: sent, but nothing proves that it worked (`unsureText`). asks: what the window asks after a `file`, left unanswered. elsewhere: what is `away` is a window the step named, not the one at work: waiting does not bring it. */
export type ActResult = ({ ok: true; snap?: Snap; screen?: ScreenView; unconfirmed?: true; proof?: string; asks?: string; run?: RunView; job?: JobView; tidied?: string[]; /** Released, but the agent has to say what becomes of text it typed: the first line of `tidied`. */ undecided?: true; /** The question a manager chat just answered. */ answered?: string } & Count) | { ok: false; held: Ask } | ({ ok: false; refused: Reason; message: string; began?: true; elsewhere?: true } & Count);
export type Verdict = { go: true } | { ask: Risk; name: string } | { refuse: Reason; what?: string };
export type State = "unsupported" | "off" | "needs-grant" | "ready" | "working" | "paused" | "asking" | "stopped" | "locked";
export interface DesktopStatus {
  state: State; grants: Grants; lost: Which | null; hint: "old-row" | "dead" | "no-service" | "reset-failed" | null;
  user: Agent | null; since: number | null /* when the holder took the Mac, epoch ms */; queue: Agent[]; action: { verb: Act["verb"] | "see" | "app" | "wait" | "read"; name: string; app: string; step?: { n: number; of: number } } | null; ask: Ask | null; notDone: { name: string; again: number | null } | null; canAnswer: boolean; canWatch: boolean;
  seen: { at: number; app: string } | null; // the newest picture of a window agents work in, their own look or one for the page: GET /api/desktop/seen
  /** Who the last Stop stopped. `undone`: the name in the question it closed ("" without a name), null without a question. */
  halted: { name: string; at: number; undone: string | null } | null;
  /** The program the holder works in while its window need not be in front, so the owner may go on using the Mac; else null. */
  behind: string | null;
  /** While `paused` because the holder's window is minimised, hidden or on another desktop: its program's own name; else null. */
  away: string | null;
  /** What he wants to be asked before; missing: "risky". */
  asks?: AskChoice;
}
// calm: waits first until the window stands still. Like `look` of a list only for who drives lists inside the dashboard; no command sends it.
export type AgentCall = { agent: Agent; do: "see"; image: boolean; area?: { snap: string; px: Box }; behind?: string; calm?: true } | { agent: Agent; do: "picture" }
  | { agent: Agent; do: "yes"; /** The id of the question that was read. */ ask: string; why: string }
  // Its own call, so that an older server refuses it whole. A place that is a window comes to the front unless `behind` is given.
  | { agent: Agent; do: "look"; what: "screen"; image?: boolean } | { agent: Agent; do: "look"; what: Place; image: boolean; behind?: string }
  // close: also what it opened that is in front or holds text it typed. keep: the owner asked for what it opened, so all of it stays.
  | { agent: Agent; do: "act"; act: Act; claim?: Claim } | { agent: Agent; do: "wait" } | { agent: Agent; do: "release"; close?: true; keep?: true }
  // after: how many done entries the command already has.
  // behind: the running program that is looked at, or that the whole list works in, whatever is in front.
  // look: false when the caller looks itself after its last list, so that no list pays for a look that nobody reads.
  // goesOn: it follows another list of the same answer and works on where that one ended. Like `look` no command sends it.
  // shown: the window the list was written for, null when its agent was never shown one, as little sent by a command; missing: the one this agent was shown last.
  | { agent: Agent; do: "run"; steps: (Step | Needs)[]; snap?: string; behind?: string; look?: false; goesOn?: true; shown?: Shown | null } | { agent: Agent; do: "rest" } | { agent: Agent; do: "more"; run: string; after: number };
/** A whole job, done by a session of the dashboard; the broker does not know these. job: missing is the agent's own newest one. */
export type JobCall = { agent: Agent; do: "job"; goal: string; behind?: string } | { agent: Agent; do: "job-more"; job?: string } | { agent: Agent; do: "job-stop"; job?: string };
/** ~/.claude-manager/desktop/note.json, 0600: display only, never an answer. */
export interface DesktopNote { kind: "ask" | "grant"; id: string; agent: Agent | null; verb: Act["verb"] | null; /** As in Ask. */ leads?: Consequence | Closes; name: string; app: string; at: number }
