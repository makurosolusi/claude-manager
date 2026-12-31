import type { TerminalAddress } from "./terminal.window.address.ts";

// Which browser window has a terminal (docs/plans/terminal-window-screen-t2598.md, Rules): a Web Lock held as long as the window
// lives, and a channel on which the windows of this browser ask each other. Nothing here draws.

export const TERMINAL_CHANNEL = "cm-terminal-window";
/** The longest another window may take to let go before the lock is taken from it. */
export const LET_GO_MS = 1_000;

export const LOCK_PREFIX = "cm-term:";
export const terminalLock = ({ root, shell }: TerminalAddress): string => `${LOCK_PREFIX}${root}:${shell}`;

/** `here`: that window has the lock. `back`: whoever has it lets go. `show`: that window comes to the front. */
export interface TerminalMessage extends TerminalAddress { type: "here" | "back" | "show" }
const TYPES: readonly unknown[] = ["here", "back", "show"] satisfies TerminalMessage["type"][];

/** A message of the channel, or null for any other shape (an older or newer page sent it). */
export function readTerminalMessage(data: unknown): TerminalMessage | null {
  const m = data as Partial<TerminalMessage> | null;
  return m && typeof m === "object" && TYPES.includes(m.type) && typeof m.root === "string" && typeof m.shell === "string" ? (m as TerminalMessage) : null;
}

/** `asking` until the lock answered, `mine`, `elsewhere` in another window, `back` once this window gave it up. */
export type TerminalPlace = "asking" | "mine" | "elsewhere" | "back";

export interface PlaceEnv {
  /** Missing in a browser without Web Locks, and on a page that is not secure: the window then works without it. */
  locks?: Pick<LockManager, "request">;
  channel: Pick<BroadcastChannel, "postMessage" | "addEventListener">;
  /** Closes this window; a browser refuses it for one that no script opened. */
  close: () => void;
  /** Brings this window to the front, as far as the browser allows it without a click in it. */
  front?: () => void;
  letGoMs?: number;
}

/** Holds the terminal at `address` for this window, from now on. */
export function holdTerminal(address: TerminalAddress, env: PlaceEnv) {
  const { locks, channel, letGoMs = LET_GO_MS } = env;
  const name = terminalLock(address);
  let place: TerminalPlace = "asking";
  let letGo: (() => void) | undefined;
  let moving = false;
  const listeners = new Set<() => void>();
  const set = (next: TerminalPlace) => { place = next; for (const f of [...listeners]) f(); };
  const say = (type: TerminalMessage["type"]) => channel.postMessage({ type, ...address } satisfies TerminalMessage);
  const have = () => { set("mine"); say("here"); };

  /** Resolves once the lock answered: true when it is held now. Rejects when it could not be asked for or `signal` ended the wait. */
  const take = (from: Pick<LockManager, "request">, options: LockOptions) => new Promise<boolean>((resolve, reject) => {
    let held = false;
    from.request(name, options, (lock) => {
      if (!lock) return void resolve(false);
      held = true;
      const until = new Promise<void>((done) => { letGo = done; });
      have();
      resolve(true);
      return until;
    }).catch((err: unknown) => {
      if (!held) return reject(err);
      letGo = undefined; // stolen: another window has it now
      if (place === "mine") set("elsewhere");
    });
  });

  async function start(): Promise<void> {
    if (!locks) return have();
    try {
      if (!(await take(locks, { ifAvailable: true })) && place === "asking") set("elsewhere");
    } catch (err) {
      console.warn(`terminal window: the lock ${name} cannot be used, going on without it: ${String(err)}`);
      have();
    }
  }

  /** Lets go, then closes; where the browser keeps the window open it says where the terminal is. */
  function giveBack(): void {
    if (place !== "mine") return;
    letGo?.();
    letGo = undefined;
    set("back");
    env.close();
  }

  /** Moves the terminal from another window to this one: that window is asked first, and after `letGoMs` it is taken. */
  async function useHere(): Promise<void> {
    if (!locks || moving || place !== "elsewhere") return;
    moving = true;
    say("back");
    try {
      await take(locks, { signal: AbortSignal.timeout(letGoMs) }).catch(() => take(locks, { steal: true })); // no answer: that window hangs
    } catch (err) {
      console.warn(`terminal window: take the lock ${name}: ${String(err)}`); // the state stays, so the button can be used again
    } finally {
      moving = false;
    }
  }

  channel.addEventListener("message", (e) => {
    const m = readTerminalMessage(e.data);
    if (m?.root !== address.root || m.shell !== address.shell) return;
    if (m.type === "back") giveBack();
    else if (m.type === "show" && place === "mine") env.front?.();
    else if (m.type === "here" && place === "back") set("elsewhere"); // it went to another window, not to the dashboard
  });
  void start();

  return {
    place: (): TerminalPlace => place,
    on: (f: () => void) => { listeners.add(f); return () => void listeners.delete(f); },
    /** Pressed in this window: the dashboard hears that he asked for it, so the terminal gets the keyboard there. */
    bringBack(): void {
      if (place !== "mine") return;
      say("back");
      giveBack();
    },
    useHere,
  };
}
export type HeldTerminal = ReturnType<typeof holdTerminal>;
