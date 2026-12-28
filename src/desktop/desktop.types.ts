export const DESKTOP_ID = "b-desktop-1";
export const ASK_MS = 600_000, YES_MS = 120_000, QUIET_MS = 5_000, IDLE_MS = 120_000, TEXT_MAX = 2_000, NODES_MAX = 64;
export type Which = "ax" | "screen";
export type Grants = Record<Which, boolean>;
export type Rect = { x: number; y: number; w: number; h: number }; // global points
export type Display = Rect & { id: number; pxW: number; pxH: number };
export interface Node { ref: number; role: string; name: string; frame: Rect; secure: boolean }
export interface Snap { id: string; app: string; bundleId: string; windowId: number; title: string; display: Display; nodes: Node[]; image?: string }
export type Point = { ref: number } | { px: [number, number] }; // px: pixel in the snap's image
export type Act =
  | { verb: "click"; snap: string; at: Point; button?: "left" | "right"; count?: 1 | 2 }
  | { verb: "drag"; snap: string; at: Point; to: Point }
  | { verb: "scroll"; snap: string; at: Point; dx: number; dy: number }
  | { verb: "type"; snap: string; text: string }
  | { verb: "key"; snap: string; keys: string }; // "cmd+shift+s"
export interface Target { role: string; subrole: string; name: string; help: string; context: string[]; secure: boolean; trash: boolean }
/** key: menu command of a shortcut, or default button for Enter; null = not found. */
// spot: the same element in a new look has the same spot
export interface Probe { hash: string; spot: string; pid: number; app: string; bundleId: string; title: string; target: Target; to?: Target; effect?: string | null; crop?: string;
  // The focused text field Enter goes to (text "" in a web page). May hold what the owner typed: never log, store or show it.
  enterIn?: { web: boolean; text: string } }
export type Risk = "pay" | "send" | "publish" | "delete" | "login" | "install" | "sign" | "protected-app" | "unnamed" | "enter" | "shortcut";
export interface Agent { id: string; name: string }
/** What the owner is told besides the name: the typed text, the key pressed or where a drag ends. */
export interface AskDetail { kind: "text" | "keys" | "to"; text: string }
export interface Ask { id: string; key: string; agent: Agent; verb: Act["verb"]; risk: Risk; name: string; app: string; detail?: AskDetail; crop?: string; at: number; until: number }
export type Reason = "off" | "unsupported" | "permission" | "locked" | "busy" | "paused" | "asking" | "stopped" | "see-first" | "changed" | "secure" | "never" | "denied" | "helper" | "bad-input";
export type ActResult = { ok: true; snap?: Snap; typed?: number } | { ok: false; held: Ask } | { ok: false; refused: Reason; message: string; typed?: number };
export type Verdict = { go: true } | { ask: Risk; name: string } | { refuse: Reason; what?: string };
export type State = "unsupported" | "off" | "needs-grant" | "ready" | "working" | "paused" | "asking" | "stopped" | "locked";
export interface DesktopStatus {
  state: State; grants: Grants; lost: Which | null; hint: "old-row" | "dead" | "no-service" | "reset-failed" | null;
  user: Agent | null; since: number | null /* when the holder took the Mac, epoch ms */; queue: Agent[]; action: { verb: Act["verb"] | "see"; name: string; app: string } | null; ask: Ask | null; notDone: { name: string; again: number | null } | null; canAnswer: boolean; canWatch: boolean;
  seen: { at: number; app: string } | null; // the last window picture an agent got: GET /api/desktop/seen
  /** Who the last Stop stopped. `undone`: the name in the question it closed ("" without a name), null without a question. */
  halted: { name: string; at: number; undone: string | null } | null;
}
export type AgentCall = { agent: Agent; do: "see"; image: boolean } | { agent: Agent; do: "act"; act: Act } | { agent: Agent; do: "wait" | "release" };
/** ~/.claude-manager/desktop/note.json, 0600: display only, never an answer. */
export interface DesktopNote { kind: "ask" | "grant"; id: string; agent: Agent | null; verb: Act["verb"] | null; name: string; app: string; at: number }
