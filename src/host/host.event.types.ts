import type { LinkFrame } from "../messages/messages.apps.ts";
import type { OwnerQuestion } from "../needs/needs.types.ts";
import type { ForwardView, TunnelView } from "../nodes/nodes.view.types.ts";
import type { PeopleChatEvent } from "../people/people.types.ts";
import type { SleepEvent } from "../policy/sleep.events.ts";
import type { SoundEvent } from "../sounds/sounds.types.ts";
import type { EarsEvent } from "../voice/voice.ears.types.ts";
import type { VoiceModeEvent } from "../voice/voice.types.ts";
import type { Warning } from "./health.ts";
import type { DriveEvent } from "./drive.types.ts";
import type { BudgetState } from "./host.smart.types.ts";
import type { ManagerRecord, ManagerStatus } from "./manager.record.ts";

// The events the host pushes to subscribers (split from host.types.ts, which re-exports them).

/** Pushed to subscribers (mirrors the WebSocket frames of PLAN/10 §12). `ev` payloads come from `chat.events.ts`. */
export type HostEvent =
  | { type: "snapshot"; managerId: string; events: unknown[] }
  | { type: "ev"; managerId: string; ev: unknown }
  | { type: "status"; managerId: string; status: ManagerStatus; manager: ManagerRecord }
  | { type: "approval"; managerId: string; approval: unknown }
  /** `kind: "policy"` = a policy request was answered (`approvalId` is the request id). */
  | { type: "resolved"; managerId: string; approvalId: string; decision: string; by: string; kind?: "approval" | "policy" }
  /** Broadcast to every subscriber: pending policy requests. */
  | { type: "inbox"; count: number }
  | { type: "health"; managerId: string; health: Warning[] }
  /** Terminal output (base64), from `terminal(id).onData`; never sent through `RegistryDeps.onEvent`. */
  | { type: "pty"; managerId: string; data: string }
  /** Scrollback (base64) for a new terminal viewer: `{ type, managerId, ...terminal(id).snapshot() }`. */
  | { type: "pty.snapshot"; managerId: string; data: string; cols: number; rows: number; keyboard: string | null }
  /** The terminal child ended (`ExitReason`), from `terminal(id).onExit`; never sent through `RegistryDeps.onEvent`. */
  | { type: "pty.exit"; managerId: string; reason: string }
  /** The keyboard holder changed; the registry sends it through `RegistryDeps.onEvent` (the manager's subscribers). */
  | { type: "pty.keyboard"; managerId: string; holder: string | null }
  /** Broadcast to every subscriber after each `budget.state`. */
  | { type: "budget"; state: BudgetState }
  /** Broadcast to every subscriber: a manager's grants changed (set, revoke, forget). Expiry sends none: an expired grant just stops applying. */
  | { type: "grants"; managerId: string }
  /** Broadcast to every subscriber: sleep mode was turned on, off or extended (`event` is the last line of sleep/events.jsonl). */
  | { type: "sleep"; event: SleepEvent }
  /** Broadcast to every subscriber: a spoken update is ready for a dashboard tab; the tab fetches the mp3 by `id` (`voice.clip`). One tab may get it once per manager it watches: dedupe by `id`. */
  | { type: "voice"; id: string; text: string; at: number; managerId?: string }
  /** Broadcast to every subscriber: voice replies switched on or off for a conversation (`managerId` null = the Telegram chat). Dedupe by `id`. */
  | VoiceModeEvent
  /** Broadcast to every subscriber (`ui.show`): a manager offers to show the owner `path` (a dashboard hash route) and `focus` on it; the tab asks first. Dedupe by `id`. */
  | { type: "show"; id: string; path: string; focus?: string; label: string; by: string; at: number }
  /** Broadcast to every subscriber: a friend's message waits for review. `from` and `preview` are plain cut text; `sound` false = stay silent; `port` = the dashboard's port on the host. A tab may get it once per manager it watches: dedupe by `id`. */
  | { type: "peerMessage"; id: string; threadId: string; from: string; preview: string; at: number; sound: boolean; port: number }
  /** Broadcast to every subscriber: the host's computer played a notice sound, or would have if it had a player (off, sleep and quiet hours are already decided). No text, path or project. `port` = the dashboard's port on the host. A tab may get it once per manager it watches: dedupe by `id`. */
  | { type: "sound"; id: string; event: SoundEvent; soft: boolean; port: number; at: number }
  /** Broadcast to every subscriber: something changed in the private chat between people. Says neither who nor what; pages ask for their chats again. `at` is different in every event: dedupe by it. */
  | PeopleChatEvent
  /** Broadcast to every subscriber: a linked device's list of managers arrived or changed. Does not say whose; pages read the contacts again. Dedupe by `id`. */
  | { type: "peerDirectory"; id: string }
  /** Broadcast to every subscriber (`ui.drive`): a manager drives the owner's dashboard; the dashboard server passes it to one owner tab, which answers through `ui.drive.done`. */
  | DriveEvent
  /** Broadcast to every subscriber: work or what waits on the owner changed for these managers. No texts; pages read the board and the needs list again. Dedupe by `id`. */
  | { type: "work"; id: string; managerIds: string[] }
  /** A manager filed a question with `owner_question`; goes through `RegistryDeps.onEvent`, so Telegram can send it. Never for one found in prose. */
  | { type: "question"; managerId: string; question: OwnerQuestion }
  /** To `remotes.subscribe` connections only: every tunnel, at once and on change. */
  | { type: "remotes"; remotes: TunnelView[]; forwards?: ForwardView[] }
  /** To `messages.follow` connections only. */
  | ({ type: "messages" } & LinkFrame)
  /** To the dashboard server only (the global feed): the computer that plays the answers, and how far it is. */
  | ({ type: "ears" } & EarsEvent);
