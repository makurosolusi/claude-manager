import { useEffect, useSyncExternalStore } from "react";
import { fetchNodes } from "./nodes.client.ts";
import { fetchPeers } from "./peers.client.ts";
import type { NavPresence, PresenceKey } from "./shell.routes.ts";
import { getFeedback } from "./feedback.client.ts";
import { getTelegram } from "./telegram.client.ts";

/** localStorage key of the last known presence, so a reload does not flash tabs that are about to hide. */
export const PRESENCE_KEY = "cm-nav-presence";
const KEYS: readonly PresenceKey[] = ["remotes", "peers", "telegram", "feedback"];

/** The cached presence; anything not a boolean (or unreadable text) is unknown. */
export function parsePresence(text: string | null | undefined): NavPresence {
  try {
    const raw = JSON.parse(text ?? "{}") as Record<string, unknown> | null;
    return Object.fromEntries(KEYS.flatMap((k) => (typeof raw?.[k] === "boolean" ? [[k, raw[k]]] : [])));
  } catch {
    return {};
  }
}

/** Friends count as present when messages wait for review, whatever the contacts say. */
export function withWaiting(known: NavPresence, waiting: number): NavPresence {
  return waiting > 0 ? { ...known, peers: true } : known;
}

let known: NavPresence = {};
let waiting = 0;
let current: NavPresence = {};
let loaded = false;
const listeners = new Set<() => void>();

function publish(): void {
  current = withWaiting(known, waiting);
  listeners.forEach((l) => l());
}

function remember(patch: NavPresence): void {
  if (KEYS.every((k) => !(k in patch) || known[k] === patch[k])) return;
  known = { ...known, ...patch };
  try { localStorage.setItem(PRESENCE_KEY, JSON.stringify(known)); } catch { /* storage blocked: the cache is only a flicker guard */ }
  publish();
}

function load(): void {
  if (loaded) return;
  loaded = true;
  try { known = parsePresence(localStorage.getItem(PRESENCE_KEY)); } catch { known = {}; }
  current = withWaiting(known, waiting);
}

const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
const snapshot = (): NavPresence => { load(); return current; };
const serverSnapshot = (): NavPresence => ({});

/** What exists right now (remote machines, friends, a linked Telegram), as last read; undefined = not known yet = shown. */
export const useNavPresenceValue = (): NavPresence => useSyncExternalStore(subscribe, snapshot, serverSnapshot);

/**
 * Reads the three facts again when `tick` changes and publishes them to every `useNavPresenceValue`. A failed read keeps the last
 * known value (unknown shows the tab). `messages` is how many friends' messages wait for review.
 */
export function useNavPresence(tick: number, messages: number): NavPresence {
  useEffect(() => { waiting = messages; publish(); }, [messages]);
  useEffect(() => {
    let live = true;
    const set = (patch: NavPresence) => { if (live) remember(patch); };
    // A failed read changes nothing: the last known value (or unknown = shown) stays.
    const keep = () => undefined;
    fetchNodes().then((r) => set({ remotes: r.nodes.length > 0 }), keep);
    fetchPeers().then((r) => set({ peers: r.contacts.length > 0 || r.invites.length > 0 }), keep);
    // `status` is null while the host is down: unknown, not "no owner".
    getTelegram().then((r) => { if (r.status) set({ telegram: r.status.owner !== null }); }, keep);
    // The local feedback view (no call to the feedback server): a stored token means this computer reads reports. A failed read (tunnel, agent) means no.
    getFeedback().then((v) => set({ feedback: v.reader.via !== null }), () => set({ feedback: false }));
    return () => { live = false; };
  }, [tick]);
  return useNavPresenceValue();
}
