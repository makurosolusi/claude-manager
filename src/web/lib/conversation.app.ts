import { useSyncExternalStore } from "react";
import { holdFocus, takeFocusLine } from "@/lib/companion.focus.ts";
import { createConversation, type ConvDeps } from "@/lib/conversation.loop.ts";
import { interruptKey } from "@/lib/conversation.bargein.ts";
import { speechActive, stopAllSpeech } from "@/lib/voice.stop.ts";
import { CONV_SAY, type ConvState } from "@/lib/conversation.vad.ts";
import { endedOnPurpose, forgetOn, rememberOn } from "@/lib/conversation.resume.ts";
import { loadEndOnLeave } from "@/lib/conversation.leave.ts";
import { callNameOf } from "@/lib/manager.callname.ts";
import { getManagerRows } from "@/lib/managers.list.store.ts";
import { chatDraftKey, loadDraft, saveDraft } from "@/lib/chat.draft.ts";
import { dropUnsent, sendCalled, type Unsent } from "@/lib/call.unsent.ts";
import { ManagersApiError, NotConfirmedError, sendUntilLanded, whyOf } from "@/lib/managers.client.ts";
import { words } from "../../lang/lang.ts";
import { sendWorkspaceMessage, type Spoken } from "@/lib/workspace.client.ts";
import { isWorking } from "@/lib/workspace.sidebar.model.ts";
import { withNote } from "@/lib/quick.client.ts";
import { isRecording } from "@/lib/shortcuts.keys.ts";

// The app's one conversation (T-857): it lives here, not in the chat's composer, so it keeps running while the owner moves between
// pages. It talks to the bound manager (the open chat's, or whoever `bindConversation` names). While that chat is on screen its composer
// lends its send, its `working` and its live-words box (`attachChat`); elsewhere the words go straight to the host and `working` comes
// from the shared managers list. Leaving the page ends it; a hidden tab only with "End conversation when I leave the tab" on.

/** What an open chat lends the conversation while it is on screen. */
export interface ChatLink { send: ConvDeps["send"]; working: () => boolean; onLive?: (text: string) => void }

export interface AppConversation {
  /** The open chat's manager (or the one bound last); null before any. */
  boundId: string | null;
  /** Central, when this host has one: the companion talks to it from any page. */
  centralId: string | null;
  /** The manager of the conversation running now, or of the last one (its note); null before any. */
  activeId: string | null;
  state: ConvState;
  /** Live words are flowing (or were, for the turn being written down). */
  hearing: boolean;
  /** The live words heard so far this turn ("" = none). */
  live: string;
  note: { text: string; href: string | null } | null;
  /** Seconds before a pause sends the turn; null when none counts down. */
  pause: number | null;
  /** The companion's pop-out window is open: a hidden tab does not end the conversation. */
  popOut: boolean;
}

const INITIAL: AppConversation = { boundId: null, centralId: null, activeId: null, state: "off", hearing: false, live: "", note: null, pause: null, popOut: false };
let snap: AppConversation = INITIAL;
let conv: ReturnType<typeof createConversation> | null = null;
const links = new Map<string, ChatLink>();
const subs = new Set<() => void>();

const told = () => subs.forEach((f) => f());
const set = (next: Partial<AppConversation>) => { snap = { ...snap, ...next }; told(); };
const subscribe = (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; };
/** Calls `fn` on every change here, also of the chat on screen; returns what ends that. For code outside React. */
export const onAppConversation: (fn: () => void) => () => void = subscribe;
export const getAppConversation = (): AppConversation => snap;
export const useAppConversation = (): AppConversation => useSyncExternalStore(subscribe, getAppConversation, getAppConversation);
export const isRunning = (s: Pick<AppConversation, "state"> = snap): boolean => s.state !== "off";

/** The manager the companion's start talks to now: the running one, else Central when there is one, else the open chat's. */
export const targetOf = (s: AppConversation = snap): string | null => (isRunning(s) ? s.activeId : s.centralId ?? s.boundId);

/** Names the open chat's manager; a running conversation keeps its own. */
export function bindConversation(managerId: string | null): void {
  if (snap.boundId !== managerId) set({ boundId: managerId });
}

/** Names Central (centralOf(managers)), or null when the host has none; it comes before the open chat for the companion. */
export function bindCentral(managerId: string | null): void {
  if (snap.centralId !== managerId) set({ centralId: managerId });
}

/** An open chat lends its send, `working` and live box while mounted, and becomes the bound manager; the returned function takes it back. */
export function attachChat(managerId: string, link: ChatLink): () => void {
  links.set(managerId, link);
  if (snap.boundId === managerId) told(); else bindConversation(managerId);
  return () => { if (links.get(managerId) === link && links.delete(managerId)) told(); };
}

/** The manager's turn runs: the open chat knows best (its stream and pending sends), else the managers list. */
function workingOf(id: string): boolean {
  const link = links.get(id);
  if (link) return link.working();
  const row = getManagerRows()?.find((r) => r.id === id);
  return row ? isWorking(row) : false;
}

/** The manager whose chat is on screen now; null on a page without one. */
export const chatOnScreen = (): string | null => (snap.boundId !== null && links.has(snap.boundId) ? snap.boundId : [...links.keys()].at(-1) ?? null);

/** Sends through the open chat (its pending bubble and draft), else straight to the host as dictated words. */
export function sendTo(id: string, text: string, spoken: Spoken = true): void | Promise<boolean | { failed: string }> {
  const link = links.get(id);
  if (link) return link.send(text, spoken);
  // One uuid over the retries: the host answers an ask again from its ledger, not with a second turn.
  return straight({ id, text, uuid: crypto.randomUUID(), context: withNote(id, text, takeFocusLine(text, true, undefined, id)), at: Date.now() }, spoken);
}
/** Words after a call that an earlier page could not send (call.unsent.ts). */
export const sendUnsent = (w: Unsent): Promise<boolean | { failed: string }> => straight(w, "called");

function straight(w: Unsent, spoken: Spoken): Promise<boolean | { failed: string }> {
  const go = () => sendWorkspaceMessage(w.id, w.text, undefined, false, false, w.uuid, spoken, w.context, w.named);
  return (spoken === "called" ? sendCalled(w, go) : sendUntilLanded(go, SEND_WAITS_MS)).then(() => true, (err: unknown) => {
    const why = sendWhy(err);
    console.warn(`conversation: sending to ${w.id} failed (${why})`, err);
    if (spoken !== "called" || dropUnsent(w.uuid)) keepWords(w.id, w.text);
    return { failed: why };
  });
}

/** Waits between asks (ms): about 30 s in all, so a host that restarts (back in 10 to 20 s) still gets the words. */
export const SEND_WAITS_MS: readonly number[] = [1000, 2000, 4000, 8000, 15000];

const WHY = words(
  { signedOut: "Not signed in.", network: "The dashboard does not answer.", restarting: "The dashboard is restarting." },
  { signedOut: "Anda belum masuk.", network: "Dashboard tidak menjawab.", restarting: "Dashboard sedang dimulai ulang." },
);

/** Why a send failed, in plain words; the status is in the console. */
export function sendWhy(err: unknown): string {
  const e = err instanceof NotConfirmedError && err.cause ? err.cause : err;
  if (e instanceof ManagersApiError && !e.startHost) {
    if (e.status === 401 || e.status === 403) return WHY().signedOut;
    if (e.status === 0) return WHY().network;
    if ([502, 503, 504].includes(e.status)) return WHY().restarting;
  }
  const said = whyOf(e);
  return /[.!?]$/.test(said) ? said : `${said}.`;
}

/** The owner's words go to the manager's chat draft, so a failed send does not lose them. */
function keepWords(id: string, text: string): void {
  try {
    const key = chatDraftKey(id);
    const old = loadDraft(key);
    saveDraft(key, old?.text ? `${old.text}\n\n${text}` : text, old?.images ?? []);
  } catch (err) {
    console.warn(`conversation: the words for ${id} could not be kept in its draft`, err);
  }
}

/** A plain Enter while the pause counts down sends the turn at once. */
export const sendsNow = (e: Pick<KeyboardEvent, "key" | "shiftKey" | "altKey" | "ctrlKey" | "metaKey" | "isComposing">, left: number | null): boolean =>
  left !== null && e.key === "Enter" && !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey && !e.isComposing;

/** Marks the companion's own controls: Esc there closes the companion's panel instead of ending the conversation. */
export const COMPANION_ATTR = "data-companion";

let unlisten: (() => void) | null = null;

/** While running: Esc ends it (while a reply is spoken, Esc or Space first cuts the reply and listens: T-877), Enter sends a
 *  counting-down turn, leaving the page ends it (a hidden tab only when the owner asked for that). */
function listen(id: string): void {
  if (unlisten || typeof window === "undefined" || typeof document === "undefined") return;
  // Leaving or reloading is not the owner ending it: the time is kept, so the reloaded page offers to resume.
  const leave = () => { rememberOn(id); conv?.stop(CONV_SAY.hidden); };
  // A hidden tab ends it only with "End conversation when I leave the tab" on (off by default, T-913): it talks and listens on.
  const hidden = () => document.visibilityState === "hidden" && !snap.popOut;
  const hide = () => { if (hidden()) void loadEndOnLeave().then((on) => { if (on && hidden()) leave(); }); };
  // Capture phase and preventDefault: the composer's Esc does not also stop the manager's turn, nor its Enter send the box.
  const key = (e: KeyboardEvent) => {
    if (isRecording()) return; // a new shortcut is typed in (Settings › Shortcuts): its keys are not for the talk
    if (e.defaultPrevented) return; // the app-wide Space/Esc handler (voice.stop.ts) already stopped a reply with this key
    const inCompanion = typeof Element !== "undefined" && e.target instanceof Element && !!e.target.closest(`[${COMPANION_ATTR}]`);
    if ((snap.state === "speaking" || speechActive()) && !(e.key === "Escape" && inCompanion) && interruptKey(e, e.target)) {
      e.preventDefault(); e.stopPropagation(); stopAllSpeech();
    } else if (e.key === "Escape") {
      if (inCompanion) return;
      e.preventDefault(); conv?.stop(CONV_SAY.stopped);
    } else if (sendsNow(e, snap.pause)) { e.preventDefault(); e.stopPropagation(); conv?.sendNow(); }
  };
  document.addEventListener("visibilitychange", hide);
  window.addEventListener("pagehide", leave);
  window.addEventListener("keydown", key, true);
  unlisten = () => {
    document.removeEventListener("visibilitychange", hide);
    window.removeEventListener("pagehide", leave);
    window.removeEventListener("keydown", key, true);
    unlisten = null;
  };
}

/** Starts the conversation with `managerId` (default: the bound manager); must run inside the click. One with another manager ends first. */
export function startConversation(managerId: string | null = targetOf()): void {
  if (!managerId) return;
  if (conv && isRunning()) {
    if (snap.activeId === managerId) return;
    conv.stop(CONV_SAY.stopped);
  }
  const id = managerId;
  const c = createConversation({ managerId: id, send: (t) => sendTo(id, t), working: () => workingOf(id),
    name: () => { const row = getManagerRows()?.find((r) => r.id === id); return row ? callNameOf(row) : null; },
    onState: (s) => {
      if (conv !== c) return;
      // A new turn starts: keep what the owner may be looking at now for its send (the chat's send or sendTo takes it).
      if (s === "hearing" && snap.state === "listening") holdFocus();
      set({ state: s, ...(s === "off" ? { hearing: false, live: "", pause: null } : {}) });
      if (s === "off") unlisten?.();
      else { rememberOn(id); listen(id); }
    },
    onNote: (text, href) => { if (conv !== c) return; if (endedOnPurpose(text)) forgetOn(id); set({ note: text ? { text, href } : null }); },
    onLive: (t) => { if (conv !== c) return; set({ live: t, hearing: t !== "" }); links.get(id)?.onLive?.(t); },
    onPause: (left) => { if (conv === c) set({ pause: left }); } });
  conv = c;
  set({ activeId: id, note: null, hearing: false, live: "", pause: null });
  c.start();
}

/** Ends the running conversation as the owner's choice; any other speech in the tab stops with it. */
export const stopConversation = (): void => { conv?.stop(CONV_SAY.stopped); stopAllSpeech(); };
/** Sends the turn now instead of waiting out the pause. */
export const sendNowConversation = (): void => conv?.sendNow();
/** Stops all speech in the tab (a tap on the companion, Stop on the message): a conversation's reply is cut and it listens, a plain
 *  spoken reply just stops (voice.stop.ts). False when nothing was playing. */
export const interruptConversation = (): boolean => stopAllSpeech();
/** Stops sending without ending the talk, like saying "manager jeda". */
export const pauseConversation = (): void => conv?.pause();
/** Listens again after a pause. */
export const resumeConversation = (): void => conv?.resume();
/** The conversation's key: starts one with `managerId`, else pauses the one that runs (whoever it is with), else goes on with it. */
export function conversationKey(managerId: string | null): void {
  if (isRunning()) conv?.togglePause();
  else startConversation(managerId);
}
/** The key that says "this is for the manager" went down or up; `long`: the press was a hold (conversation.loop.ts). */
export const forMe = (down: boolean, long?: boolean): void => conv?.forMe(down, long);
export const dismissConversationNote = (): void => { if (snap.note) set({ note: null }); };
/** The companion's pop-out window opened or closed. */
export const setPopOut = (on: boolean): void => { if (snap.popOut !== on) set({ popOut: on }); };

/** Test hook. */
export function resetAppConversation(): void {
  conv?.stop();
  conv = null;
  unlisten?.();
  links.clear();
  snap = INITIAL;
}
