// Safari lets an audio element play later clips only if its play() once ran inside a click or key handler. So the tab keeps its
// elements and opens them, with a silent clip, at the first gesture: the reply clips, the voice samples and the conversation's loopback
// each have their own, so none takes the source from under another.

export type TabRole = "clips" | "samples" | "reply";
const ROLES: readonly TabRole[] = ["clips", "samples", "reply"];
const SILENT_MS = 50;
const SILENT_RATE = 8000;

const elements = new Map<TabRole, HTMLAudioElement>();
const opened = new WeakSet<object>();
const loaded = new WeakSet<object>();
const waiting = new Set<() => void>();
const openListeners = new Set<() => void>();
let silent: string | null = null;

/** A silent mono 16-bit wav. */
function silentWav(): Blob {
  const samples = (SILENT_RATE * SILENT_MS) / 1000;
  const bytes = new Uint8Array(44 + samples * 2);
  const view = new DataView(bytes.buffer);
  const text = (at: number, s: string) => { for (let i = 0; i < s.length; i++) bytes[at + i] = s.charCodeAt(i); };
  text(0, "RIFF");
  view.setUint32(4, 36 + samples * 2, true);
  text(8, "WAVEfmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, SILENT_RATE, true);
  view.setUint32(28, SILENT_RATE * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  text(36, "data");
  view.setUint32(40, samples * 2, true);
  return new Blob([bytes], { type: "audio/wav" });
}

/** The tab's one element for `role`, made on first use. */
export function tabAudio(role: TabRole = "clips"): HTMLAudioElement {
  let el = elements.get(role);
  if (!el) elements.set(role, (el = new Audio()));
  return el;
}

/** The reply clips' element has played inside a gesture. */
export function tabAudioOpen(): boolean {
  const el = elements.get("clips");
  return !!el && opened.has(el);
}

/** A player says its element holds a clip (or no longer does): it is left alone meanwhile. */
export function markLoaded(el: object, on: boolean): void {
  if (on) loaded.add(el);
  else loaded.delete(el);
}

/** `fn` runs once, at the next gesture that leaves the clips' element open. */
export function atNextGesture(fn: () => void): () => void {
  waiting.add(fn);
  return () => void waiting.delete(fn);
}

export function onTabAudioOpen(fn: () => void): void {
  openListeners.add(fn);
}

function wake(): void {
  const now = [...waiting];
  waiting.clear();
  for (const fn of now) fn();
}

/** Call synchronously from a click, key or touch handler: nothing may be awaited before play(). A refusal is tried again next time. */
export function openTabAudio(): void {
  if (typeof Audio !== "function") return;
  if (tabAudioOpen()) wake(); // still inside the gesture
  for (const role of ROLES) {
    const el = tabAudio(role);
    if (opened.has(el) || loaded.has(el) || el.srcObject) continue;
    silent ??= URL.createObjectURL(silentWav());
    if (el.src !== silent) el.src = silent;
    el.play().then(() => {
      if (opened.has(el)) return;
      opened.add(el);
      if (role !== "clips") return;
      for (const fn of openListeners) fn();
      wake();
    }, () => undefined); // not a gesture the browser counts (a modifier key, a touch's pointerdown): the next one tries again
  }
}

/** Test hook. */
export function resetTabAudio(): void {
  for (const el of elements.values()) { opened.delete(el); loaded.delete(el); }
  elements.clear();
  waiting.clear();
  silent = null;
}
