export const DESKTOP_ID = "b-desktop-1";
export const ASK_MS = 600_000, YES_MS = 120_000, QUIET_MS = 5_000, IDLE_MS = 120_000, TEXT_MAX = 2_000, NODES_MAX = 160;
export type Which = "ax" | "screen";
export type Grants = Record<Which, boolean>;
export type Rect = { x: number; y: number; w: number; h: number }; // global points
export type Display = Rect & { id: number; pxW: number; pxH: number };
/** on: a checkbox, switch or radio button, null when mixed; enabled only when false. */
export interface Node { ref: number; role: string; name: string; frame: Rect; secure: boolean; on?: boolean | null; enabled?: boolean }
/** view: what the picture shows, in global points, and its size in pixels. */
export interface Snap { id: string; app: string; bundleId: string; windowId: number; title: string; display: Display; nodes: Node[]; view?: { frame: Rect; px: [number, number] }; image?: string }
export type Point = { ref: number } | { px: [number, number] }; // px: pixel in the snap's image
export type Kind = "button" | "link" | "field" | "checkbox" | "radio" | "menu" | "tab" | "row" | "image" | "text";
/** nth counts from 1 in reading order; starts: the name may go on after this. */
export interface Named { name: string; kind?: Kind; nth?: number; starts?: true }
export type Hold = "shift" | "alt" | "cmd" | "ctrl";
export type Box = [x: number, y: number, w: number, h: number];
export type Edge = "top" | "bottom" | "left" | "right";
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
  | { verb: "fill"; snap: string; at: Point; text: string } // text may be ""
  | { verb: "set"; snap: string; at: Point; value: string } // "7", "-1.5", "40%", "2026-12-31", "14:30" or "2026-12-31 14:30"
  // mark: the text, with `end` up to the end of the first `end` after it. before, after: only the caret, next to it. nth counts from 1.
  | { verb: "select"; snap: string; at: Point; text: string; end?: string; nth?: number; mode: "mark" | "before" | "after" }
  | { verb: "pick"; snap: string; at: Point; rows: string[] } // exactly these rows, or the one value of a pop-up
  | { verb: "choose"; snap: string; path: string[] } // menus from the menu bar down; a part that ends with "…" may go on after it
  // With at: points (as Rect) from the top left corner of that element; without: pixels of the snap's picture. Fractions allowed.
  | { verb: "draw"; snap: string; at?: Point; strokes: [number, number][][] };
/** An act whose places may be given by name; the broker looks each up just before the step. */
export type Spot = Point | Named;
export type StepAct = Exclude<Act, { verb: "draw" }> extends infer A ? A extends Act ? { [K in keyof A as K extends "snap" ? never : K]: A[K] extends Point ? Spot : A[K] } : never : never;
/** text: the line as written. It may hold typed text: it goes back to the agent only, never to a log, the audit or the page. */
export type Step = { line: number; text: string } & (
  | { do: "app"; name: string }
  | { do: "act"; act: StepAct; set?: boolean } // set: check (true) and uncheck (false), sent as a click
  | { do: "draw"; path: string; viewBox?: Box; in?: Spot; box?: Box } // path data; the broker fits it once it knows the place
  | { do: "wait"; for: Named; gone: boolean; ms: number }
  | { do: "pause"; ms: number });
/** What the helper and the server must understand for set, select, pick, choose and the newer pointer and key fields. The helper's hello says `speaks`; missing means 1. */
export const SPEAKS = 2;
/** First in a list that uses one of these acts, so that an older server refuses all of it. It is no step: the server takes it away before it counts. */
export type Needs = { line: number; text: string; do: "needs"; v: number };
/** row: the texts of its own row or list entry, also the first of `context`; an older helper does not send it. */
export interface Target { role: string; subrole: string; name: string; help: string; row?: string[]; context: string[]; secure: boolean; trash: boolean }
/** key: menu command of a shortcut, or default button for Enter; null = not found. */
// hash: the target itself, with its row. around: the window's title and the texts around it. spot: the same element in a new look has the same spot
export interface Probe { hash: string; around?: string; spot: string; pid: number; app: string; bundleId: string; title: string; target: Target; to?: Target; effect?: string | null; crop?: string;
  // The focused text field Enter goes to (text "" in a web page). May hold what the owner typed: never log, store or show it.
  enterIn?: { web: boolean; text: string };
  // on: a checkbox, switch or radio button; null: mixed. Both are part of the hash.
  on?: boolean | null; enabled?: boolean }
export type Risk = "pay" | "send" | "publish" | "delete" | "login" | "install" | "sign" | "protected-app" | "unnamed" | "enter" | "shortcut";
export interface Agent { id: string; name: string }
/** What the owner is told besides the name: the typed text, the key pressed, where a drag ends, or the value, rows or menu path chosen. */
export interface AskDetail { kind: "text" | "keys" | "to" | "value"; text: string }
export interface Ask { id: string; key: string; agent: Agent; verb: Act["verb"]; risk: Risk; name: string; app: string; detail?: AskDetail; crop?: string; at: number; until: number }
export type Reason = "off" | "unsupported" | "permission" | "locked" | "busy" | "paused" | "asking" | "stopped" | "see-first" | "changed" | "secure" | "never" | "denied" | "helper" | "bad-input"
  | "not-found" | "ambiguous" | "covered" | "disabled" | "not-as-typed" | "other-app" | "away";
/** A list of steps, running or ended. more: still running, ask again. left: the steps not done. proof: the name of what the helper saw change ("goal": it shows what was asked), never a text of the screen. */
export interface RunView { id: string; of: number; done: { line: number; note?: string; proof?: string }[]; ms: number; more: boolean;
  stop?: { line: number; why: Exclude<ActResult, { ok: true }>; near?: { kind: string; name: string }[] }; left: { line: number; text: string }[]; snap?: Snap;
  /** Of a list behind: its program's name, or the agent's words for it while it was not found. */
  behind?: string }
/** began: a button or key went out. A list that started always answers ok, also when it stopped. unseen, unconfirmed: sent, but nothing proves that it worked (`unsureText`). */
export type ActResult = { ok: true; snap?: Snap; typed?: number; unseen?: true; unconfirmed?: true; proof?: string; run?: RunView } | { ok: false; held: Ask } | { ok: false; refused: Reason; message: string; typed?: number; began?: true };
export type Verdict = { go: true } | { ask: Risk; name: string } | { refuse: Reason; what?: string };
export type State = "unsupported" | "off" | "needs-grant" | "ready" | "working" | "paused" | "asking" | "stopped" | "locked";
export interface DesktopStatus {
  state: State; grants: Grants; lost: Which | null; hint: "old-row" | "dead" | "no-service" | "reset-failed" | null;
  user: Agent | null; since: number | null /* when the holder took the Mac, epoch ms */; queue: Agent[]; action: { verb: Act["verb"] | "see" | "app" | "wait"; name: string; app: string; step?: { n: number; of: number } } | null; ask: Ask | null; notDone: { name: string; again: number | null } | null; canAnswer: boolean; canWatch: boolean;
  seen: { at: number; app: string } | null; // the newest picture of a window agents work in, their own look or one for the page: GET /api/desktop/seen
  /** Who the last Stop stopped. `undone`: the name in the question it closed ("" without a name), null without a question. */
  halted: { name: string; at: number; undone: string | null } | null;
  /** The program the holder works in while its window need not be in front, so the owner may go on using the Mac; else null. */
  behind: string | null;
  /** While `paused` because the holder's window is minimised, hidden or on another desktop: its program's own name; else null. */
  away: string | null;
}
export type AgentCall = { agent: Agent; do: "see"; image: boolean; area?: { snap: string; px: Box }; behind?: string } | { agent: Agent; do: "picture" }
  | { agent: Agent; do: "act"; act: Act } | { agent: Agent; do: "wait" | "release" }
  // after: how many done entries the command already has.
  // behind: the running program that is looked at, or that the whole list works in, whatever is in front.
  | { agent: Agent; do: "run"; steps: (Step | Needs)[]; snap?: string; behind?: string } | { agent: Agent; do: "rest" } | { agent: Agent; do: "more"; run: string; after: number };
/** ~/.claude-manager/desktop/note.json, 0600: display only, never an answer. */
export interface DesktopNote { kind: "ask" | "grant"; id: string; agent: Agent | null; verb: Act["verb"] | null; name: string; app: string; at: number }
