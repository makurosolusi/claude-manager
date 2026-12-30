import type { OutsideAction, OutsideKey } from "../shortcuts/shortcuts.defaults.ts";

// The Mac's key listener (native/keys) and the dashboard talk in JSON lines, one object each. keys.child.ts runs the listener;
// voice.outside.ts decides what a key does. Plan: docs/plans/voice-shortcuts-outside-t2496.md.

/** What the sign on the screen shows. `on`: the microphone is open, with the running time; `note`: words only; `off`: nothing. */
export interface KeySign { kind: "on" | "note" | "off"; text?: string }

/** Dashboard to listener. The listener exits when its input closes. */
export type KeysSay = { set: OutsideKey[] } | { sign: KeySign };

/** Listener to dashboard. `taken`: that key belongs to another app or to macOS. `sign`: whether a sign shows now. `stop`: a click on an
 *  `on` sign; `open`: a click on a `note`. */
export type KeysEvent =
  | { ev: "key"; id: OutsideAction; down: boolean }
  | { ev: "taken"; id: OutsideAction; why: "app" | "system" }
  | { ev: "locked"; locked: boolean }
  | { ev: "sign"; on: boolean }
  | { ev: "stop" }
  | { ev: "open" };

/** Listener to dashboard, for keys.child.ts alone. A `taken` line also names the refused key, which may be older than the last `set`;
 *  `free`: a key that was taken is held now. */
export type KeysLineIn = Exclude<KeysEvent, { ev: "taken" }> | ({ ev: "taken" } & TakenKey) | { ev: "free"; id: OutsideAction };

/** A key that another app or macOS has. */
export interface TakenKey extends OutsideKey { why: "app" | "system" }

/** The running listener, as the rules see it. */
export interface KeysLine { sign(sign: KeySign): void }

/** The rules, as the listener sees them. `attach(null)`: the listener is gone. */
export interface OutsideRules {
  attach(line: KeysLine | null): void;
  event(ev: KeysEvent): void;
}
