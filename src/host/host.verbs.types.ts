import type { OtherMac, SharedApp } from "../messages/messages.apps.ts";
import type { SoundEvent } from "../sounds/sounds.types.ts";
import type { EarsFrame } from "../voice/voice.ears.types.ts";
import type { ChangeDiff, ChangeEntry, ChangesList, UndoResult } from "./shadow.types.ts";

/**
 * Workspace phase 2 verbs (Undo history). `cwd` is the real project root; it is checked like a manager start, and home and `/` are refused.
 * `HostVerbs` extends this, so the verbs are in `HOST_VERBS` and `HostArgs`/`HostResult` like the rest.
 */
export interface ChangesVerbs {
  /** Newest first; `limit` 1-200 (default 50), `before` = the `at` of the last entry seen. 400 bad args. */
  "changes.list": { args: { cwd: string; limit?: number; before?: string }; result: ChangesList };
  /** Each text is capped at 2 MB (else `tooLarge`). 404 unknown entry or path, 409 `code: "open"` while the entry is still open. */
  "changes.diff": { args: { cwd: string; entryId: string; path: string }; result: ChangeDiff };
  /** Any conflict without `force` writes nothing (`entry: null`). 404; 409 `code` `open`, `untracked` or `git-missing`. */
  "changes.undo": { args: { cwd: string; entryId: string; path?: string; force?: boolean; by: string }; result: UndoResult };
  /** Best-effort snapshot bracket around a write; `entry` is set on `after`. `tracked: false` when snapshots are unavailable. 400 bad args. */
  "changes.mark": { args: { cwd: string; id: string; phase: "before" | "after"; label?: string }; result: { tracked: boolean; entry?: ChangeEntry } };
}

/** Sound verb (`sounds.frame.ts`). `HostVerbs` extends this. */
export interface SoundVerbs {
  /** A notice sound was played on this computer (or had no player): the host tells the open dashboard pages with one `sound` event. `sent: false` when off or repeated too soon. */
  "sound.rang": { args: { event: SoundEvent }; result: { sent: boolean } };
}

/** Sleep verb (`host.sleep.ts`). `HostVerbs` extends this, so the verb is in `HOST_VERBS` like the rest. */
export interface SleepVerbs {
  /** A sleep change was just logged (`sleep/events.jsonl`): the host re-reads the log and sends one `sleep` event. `sent: false` for a change already sent. */
  "sleep.changed": { args: Record<string, never>; result: { sent: boolean } };
}

/** Jobs verb (`host.dispatch.ts`). `HostVerbs` extends this, so the verb is in `HOST_VERBS` like the rest. */
export interface JobsVerbs {
  /** Run now was just asked (`jobs run`, the run route): the host runs its job tick at once, with every cap. `ran: false` when the host has no job tick yet. */
  "jobs.kick": { args: Record<string, never>; result: { ran: boolean } };
}

/** People chat verb (`host.dispatch.ts`). `HostVerbs` extends this, so the verb is in `HOST_VERBS` like the rest. */
export interface PeopleVerbs {
  /** The dashboard stored something for the private chat between people: the host sends it now. Carries nothing about it. `ran: false` when no chat loop runs. */
  "people.kick": { args: Record<string, never>; result: { ran: boolean } };
}

/** What the host knows of one macOS privacy area: `unchecked` before any probe or timeout. */
export type AreaState = "granted" | "denied" | "undecided" | "unchecked";

/** Privacy verbs (`host.fs.verbs.ts`). `HostVerbs` extends this, so the verbs are in `HOST_VERBS` like the rest. */
export interface FsVerbs {
  /** The remembered state of each area; probes nothing, so it can never raise a privacy prompt. */
  "fs.areas": { args: Record<string, never>; result: { areas: Record<"documents" | "desktop" | "downloads", AreaState> } };
  /** Lists each area (or the one `area`) from the host, with the 2 s fs.safe limit: this CAN raise the macOS prompt, so only an owner request calls it. 400 bad area. */
  "fs.probe": { args: { area?: string }; result: { areas: Record<"documents" | "desktop" | "downloads", AreaState> } };
}

/** Browser verbs (`browser.attention.ts`). `HostVerbs` extends this, so the verb is in `HOST_VERBS` like the rest. */
export interface BrowserVerbs {
  /** An agent's browser needs the owner (`browser needs-you` or a detected challenge): told once per session and state. 400 bad id. */
  "browser.needsYou": { args: { session: string }; result: { notified: boolean } };
}

/** Messages card verbs (the numbers of the owner's other Mac), all with the dashboard key. `HostVerbs` extends this. */
export interface MessagesVerbs {
  /** A stream of `messages` events; with `principal` it speaks for a laptop that follows this node. */
  "messages.follow": { args: { key: string; principal?: string }; result: { subscribed: true } };
  /** Hands over whether a card is open (`watch`), the sender's own apps, and one frame of a laptop's ears. */
  "messages.give": { args: { key: string; principal?: string; watch?: boolean; apps?: SharedApp[]; ears?: EarsFrame }; result: { ok: true } };
  /** The other Macs' last numbers; also marks the card as open here for 30 s. */
  "messages.others": { args: { key: string }; result: { devices: OtherMac[] } };
}
