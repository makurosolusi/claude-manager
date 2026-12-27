import { useEffect, useSyncExternalStore } from "react";
import { buildKey } from "../../whatsnew/whatsnew.types.ts";
import { loadDraft, type DraftStore } from "./chat.draft.ts";
import { isConversationOn, isPlainMicBusy } from "./conversation.lock.ts";
import { startVisiblePoll } from "./poll.visible.ts";
import { saveScroll } from "./scroll.keep.ts";
import { uploadsBusy } from "./uploads.busy.ts";
import { WHATSNEW_IO } from "./whatsnew.client.ts";

// Keeps an open tab on the dashboard's running build. The page remembers the build it loaded with (version + build time
// from GET /api/whatsnew); when the server later reports another one (a restart with a new web bundle), the tab reloads
// itself at a safe moment: hidden, or no input for IDLE_MS and nobody typing (TYPING_MS). Until then a banner offers Reload.
// At most one automatic reload per build (sessionStorage), so a flapping server can never loop the page.
// A page whose code did not load is loaded again in place (lazy.page.tsx): under the same build a reload is wanted only
// after MISSING_TRIES failures in a row with the server answering.

/** How often a visible tab asks for the server's build; focus and coming back to the tab ask at once too. */
export const BUILD_POLL_MS = 3 * 60_000;
/** No key, pointer or input event and no focused text field for this long counts as idle. */
export const IDLE_MS = 30_000;
/** A focused text field counts as typing only this long after the last key: a parked cursor is the page's normal state. */
export const TYPING_MS = 2 * 60_000;
/** How often a pending reload looks for its safe moment. */
export const SAFE_CHECK_MS = 5_000;
/** Failed downloads in a row of one page, the server answering, before the browser is taken to remember the failure. */
export const MISSING_TRIES = 3;
/** How long Try again waits for the server: a read held for a lost line may be answered long after the press, and then nobody expects a reload. */
export const RETRY_LIMIT_MS = 5_000;
/** sessionStorage: the build this tab already reloaded for by itself. */
export const RELOADED_KEY = "cm.build.reloadedFor";
/** sessionStorage: the server's build this tab already reloaded on because a page's code did not load. */
export const MISSING_KEY = "cm.build.missingFor";
const PROBE_KEY = "cm.build.probe";
const ACTIVITY = ["keydown", "pointerdown", "input", "wheel", "touchstart"] as const;

/** What the watcher touches; tests pass fakes. */
export interface BuildEnv {
  fetchBuild(): Promise<string>;
  hidden(): boolean;
  /** Voice is in use: a conversation runs or the chat mic records. Never reload then (reply playback has no getter yet). */
  voiceBusy?(): boolean;
  /** A text field (input, textarea, contenteditable) has focus. */
  editing(): boolean;
  /** The focused field holds words a reload would lose (`unsavedText`). */
  unsavedText?(): boolean;
  /** A file is still being uploaded: a reload would lose it. */
  uploadsBusy?(): boolean;
  now(): number;
  wait(ms: number): Promise<void>;
  storage: Pick<Storage, "getItem" | "setItem" | "removeItem"> | null;
  hash(): string;
  scrollY(): number;
  reload(): void;
}

/** What a page does after its code did not load: load it again after a wait, or say so (a reload is then pending). */
export type MissingNext = "again" | "stuck";

export interface BuildState { loaded: string | null; next: string | null; banner: boolean }

/** The tab's build, the newer one the server reports, and whether the Reload banner shows. */
export class BuildWatch {
  state: BuildState = { loaded: null, next: null, banner: false };
  private lastActivity: number;
  private lastKey = -Infinity;
  /** The server's build when a page stayed without its code: a reload is wanted, whether or not that build is new. */
  private missingFor: string | null = null;
  /** Per page, its failed downloads in a row. */
  private readonly failures = new Map<object, number>();
  /** The pages that reload is wanted for. */
  private readonly stuck = new Set<object>();
  private readonly listeners = new Set<() => void>();

  constructor(readonly env: BuildEnv) { this.lastActivity = env.now(); }

  subscribe = (fn: () => void): (() => void) => { this.listeners.add(fn); return () => void this.listeners.delete(fn); };
  snapshot = (): BuildState => this.state;
  private set(patch: Partial<BuildState>): void { this.state = { ...this.state, ...patch }; this.listeners.forEach((l) => l()); }

  /** Key, pointer or input event: the owner is using the page; `typed` for a key or input. */
  activity(typed = false): void {
    this.lastActivity = this.env.now();
    if (typed) this.lastKey = this.lastActivity;
  }

  /** Reads the server's build: the first answer is the tab's own; a different later one is a new version. */
  async check(): Promise<void> {
    let key: string;
    try {
      key = await this.env.fetchBuild();
    } catch (err) {
      console.warn(`build: reading the server's build failed: ${(err as Error).message}`); // restarting; the next check tries again
      return;
    }
    if (this.state.loaded === null) { this.set({ loaded: key }); return; }
    if (key === this.state.loaded || key === this.state.next) return;
    this.set({ next: key, banner: true });
    this.trySafe();
  }

  /** Whether the server answers, and with which build; null when it can't be reached. */
  private async serverBuild(): Promise<string | null> {
    try {
      return await this.env.fetchBuild();
    } catch (err) {
      console.warn(`build: reaching the server for a missing page failed: ${(err as Error).message}`);
      return null;
    }
  }

  /**
   * The code of `page` did not load. Without the server it is the line: load again. With it, the same build gets MISSING_TRIES
   * tries; then, or at once under another build, a reload is wanted at a safe moment, once per build.
   */
  async missing(page: object): Promise<MissingNext> {
    const key = await this.serverBuild();
    if (key === null) return "again";
    const { loaded, next } = this.state;
    const updated = loaded !== null && key !== loaded;
    if (updated && key !== next) this.set({ next: key, banner: true }); // the banner claims a new version only then
    const failed = (this.failures.get(page) ?? 0) + 1;
    this.failures.set(page, failed);
    if (!updated && failed < MISSING_TRIES) return "again";
    this.stuck.add(page);
    this.missingFor = key;
    this.trySafe();
    return "stuck";
  }

  /** The code of `page` is there: its failures are over, and no reload stays pending for it. */
  arrived(page: object): void {
    this.failures.delete(page);
    if (this.stuck.delete(page) && this.stuck.size === 0) this.missingFor = null;
  }

  /** The Try again button: reloads when the server answers within RETRY_LIMIT_MS, else says it did not. */
  async retry(): Promise<boolean> {
    const late = this.env.wait(RETRY_LIMIT_MS).then(() => null);
    if ((await Promise.race([this.serverBuild(), late])) === null) return false;
    this.reloadNow();
    return true;
  }

  /** A cause this tab has not reloaded for yet. Without storage that keeps the mark a reload could repeat for ever: none then. */
  private due(): boolean {
    const { storage } = this.env;
    const { next } = this.state;
    if (!storage) return false;
    try {
      storage.setItem(PROBE_KEY, "1");
      storage.removeItem(PROBE_KEY);
      return (next !== null && storage.getItem(RELOADED_KEY) !== next) || (this.missingFor !== null && storage.getItem(MISSING_KEY) !== this.missingFor);
    } catch (err) {
      console.warn(`build: storage can't remember a reload: ${(err as Error).message}`);
      return false;
    }
  }

  /** Safe: no upload runs, voice is idle, and the tab is hidden, or the page has been idle for IDLE_MS and nobody is typing in a focused field.
   *  Talking is not keys or pointer, so a busy voice counts as activity: the idle time starts when voice ends. */
  safe(): boolean {
    if (this.env.voiceBusy?.()) { this.lastActivity = this.env.now(); return false; }
    if (this.env.unsavedText?.()) return false; // losing typed words is worse than a late update
    if (this.env.uploadsBusy?.()) return false;
    const now = this.env.now();
    const typing = this.env.editing() && now - this.lastKey < TYPING_MS;
    return this.env.hidden() || (!typing && now - this.lastActivity >= IDLE_MS);
  }

  /** Reloads for a pending build or missing page when it is safe and this tab has not reloaded for it already; returns whether it did. */
  trySafe(): boolean {
    if ((this.state.next === null && this.missingFor === null) || !this.safe() || !this.due()) return false;
    this.reloadNow();
    return true;
  }

  /** Reloads now (the banner's button, or a safe moment), remembering the build and where the page was. */
  reloadNow(): void {
    try {
      if (this.state.next) this.env.storage?.setItem(RELOADED_KEY, this.state.next);
      if (this.missingFor) this.env.storage?.setItem(MISSING_KEY, this.missingFor);
      saveScroll(this.env.storage, { hash: this.env.hash(), y: this.env.scrollY() });
    } catch (err) {
      console.warn(`build: remembering the reload failed: ${(err as Error).message}`); // storage full or blocked: reload anyway
    }
    this.env.reload();
  }

  /** Hides the banner; the reload still happens at the next safe moment. */
  dismiss(): void { this.set({ banner: false }); }
}

function isEditing(el: Element | null): boolean {
  if (!el) return false;
  if ((el as HTMLElement).isContentEditable || el.tagName === "TEXTAREA" || el.tagName === "SELECT") return true;
  if (el.tagName !== "INPUT") return false;
  return !["button", "checkbox", "radio", "range", "color", "file", "submit", "reset", "image"].includes((el as HTMLInputElement).type);
}

/** The message box's id (components/workspace.composer.tsx COMPOSER_ID): its draft is always saved. */
const COMPOSER_ID = "workspace-composer";

/** True when a chat draft (lib/chat.draft.ts) holds exactly `text`: the inbox, people and popup boxes save theirs. */
function savedAsDraft(text: string, drafts: DraftStore): boolean {
  for (let i = 0; i < drafts.length; i++) {
    const key = drafts.key(i);
    if (key?.startsWith("cm.draft.") && loadDraft(key.slice("cm.draft.".length), Date.now(), drafts)?.text === text) return true;
  }
  return false;
}

/** The focused field has words in it that are kept nowhere. An empty field, a picker, the message box and a saved draft do not. */
export function unsavedText(el: Element | null, drafts: DraftStore | null): boolean {
  if (!el || el.tagName === "SELECT" || !isEditing(el) || el.id === COMPOSER_ID) return false;
  const text = (el as HTMLElement).isContentEditable ? (el.textContent ?? "") : (el as HTMLTextAreaElement).value;
  return text.trim() !== "" && !(drafts && savedAsDraft(text, drafts));
}

function local(): DraftStore | null {
  try { return window.localStorage; } catch { return null; } // blocked storage: no draft is saved, so every word holds
}

function session(): BuildEnv["storage"] {
  try { return window.sessionStorage; } catch { return null; } // blocked storage: no saved scroll, the guard lives in memory only
}

const browserEnv = (): BuildEnv => ({
  fetchBuild: async () => buildKey(await WHATSNEW_IO.get(0, 1)),
  hidden: () => document.visibilityState === "hidden",
  voiceBusy: () => isConversationOn() || isPlainMicBusy(),
  editing: () => isEditing(document.activeElement),
  unsavedText: () => unsavedText(document.activeElement, local()),
  uploadsBusy,
  now: Date.now,
  wait: (ms) => new Promise((r) => setTimeout(r, ms)),
  storage: session(),
  hash: () => location.hash,
  scrollY: () => window.scrollY,
  reload: () => location.reload(),
});

let watch: BuildWatch | null = null;
let starts = 0;
let stopAll: (() => void) | null = null;

const shared = (): BuildWatch => (watch ??= new BuildWatch(browserEnv()));

export const pageMissing = (page: object): Promise<MissingNext> => shared().missing(page);
export const pageArrived = (page: object): void => watch?.arrived(page);
export const retryMissingPage = (): Promise<boolean> => shared().retry();

/** The same safe moment for code outside React (the card that holds back the dashboard's own restart). */
export const tabSafe = (): boolean => watch?.safe() ?? true;

/** Starts the shared watcher (once per page) and wires polling, focus, hiding and activity; returns the stop function. */
function start(w: BuildWatch): () => void {
  const env = w.env;
  void w.check();
  const stopPoll = startVisiblePoll(() => w.check(), BUILD_POLL_MS);
  const onFocus = () => void w.check();
  const onVisibility = () => { if (env.hidden()) w.trySafe(); };
  const onActivity = (e: Event) => w.activity(e.type === "keydown" || e.type === "input");
  const timer = setInterval(() => w.trySafe(), SAFE_CHECK_MS);
  window.addEventListener("focus", onFocus);
  document.addEventListener("visibilitychange", onVisibility);
  for (const t of ACTIVITY) window.addEventListener(t, onActivity, { capture: true, passive: true });
  return () => {
    stopPoll();
    clearInterval(timer);
    window.removeEventListener("focus", onFocus);
    document.removeEventListener("visibilitychange", onVisibility);
    for (const t of ACTIVITY) window.removeEventListener(t, onActivity, { capture: true });
  };
}

const EMPTY: BuildState = { loaded: null, next: null, banner: false };

/** The shared watcher's state plus the banner's actions; the watcher runs while any caller is mounted. */
export function useBuildWatch(): { state: BuildState; reload: () => void; dismiss: () => void } {
  const w = shared();
  useEffect(() => {
    if (starts++ === 0) stopAll = start(w);
    return () => { if (--starts === 0) { stopAll?.(); stopAll = null; } };
  }, [w]);
  const state = useSyncExternalStore(w.subscribe, w.snapshot, () => EMPTY);
  return { state, reload: () => w.reloadNow(), dismiss: () => w.dismiss() };
}
