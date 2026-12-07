import { takeAgentFiles } from "./native.bridge.ts";

// How an agent file reaches the install dialog: dropped on the window, picked with the Install button, or handed over by
// the macOS app. Every source ends in `offerAgentFile`; the dialog host listens for it.

/** Agent files are at most this big (same cap as the server's parser). */
export const AGENT_FILE_MAX_BYTES = 4 * 1024 * 1024;
export const TOO_BIG = `Agent files are at most ${AGENT_FILE_MAX_BYTES / 1024 / 1024} MiB.`;
export const MANY_FILES = "Drop one agent file at a time.";
const OFFER_EVENT = "cm-agent-file-offer";
/** The macOS app fires this when it has queued files for the page. */
const NATIVE_EVENT = "cm-agent-files";
/** Fired after an install so open lists reload. */
export const AGENTS_CHANGED_EVENT = "cm-agents-changed";

/** A file to install (`text`), or why it cannot be (`error`). `name` is only for display. */
export type AgentFileOffer = { name: string; text: string; error?: undefined } | { name: string; error: string; text?: undefined };

/** Reads `file` unless it is over the cap (refused before reading); never throws. */
export async function readAgentFile(file: Pick<File, "name" | "size" | "text">): Promise<AgentFileOffer> {
  if (file.size > AGENT_FILE_MAX_BYTES) return { name: file.name, error: TOO_BIG };
  try {
    return { name: file.name, text: await file.text() };
  } catch (err) {
    return { name: file.name, error: `Could not read ${file.name}: ${(err as Error).message}` };
  }
}

/** Hands an offer to the dialog host. */
export const offerAgentFile = (offer: AgentFileOffer): void => { window.dispatchEvent(new CustomEvent<AgentFileOffer>(OFFER_EVENT, { detail: offer })); };
/** Listens for offers; returns the stop function. */
export function onAgentFileOffer(fn: (offer: AgentFileOffer) => void): () => void {
  const on = (e: Event) => fn((e as CustomEvent<AgentFileOffer>).detail);
  window.addEventListener(OFFER_EVENT, on);
  return () => window.removeEventListener(OFFER_EVENT, on);
}

type DropEvent = Pick<DragEvent, "defaultPrevented" | "dataTransfer" | "preventDefault">;
const carriesFiles = (e: Pick<DragEvent, "dataTransfer">) => Array.from(e.dataTransfer?.types ?? []).includes("Files");

/**
 * What a window-level drop means: undefined = not ours (another drop zone already handled it, or it carries no files),
 * else the dropped files. Only a drop nobody handled (`!defaultPrevented`) is looked at, so the Workspace upload zones win.
 */
export const unhandledDrop = (e: DropEvent): File[] | undefined => {
  if (e.defaultPrevented || !carriesFiles(e)) return undefined;
  return Array.from(e.dataTransfer?.files ?? []);
};

/** Window `drop` handler: exactly one file is offered (over 4 MiB is refused before it is read); several get an explanation. */
export async function handleDrop(e: DropEvent, offer: (o: AgentFileOffer) => void = offerAgentFile): Promise<void> {
  const files = unhandledDrop(e);
  if (!files) return;
  // Swallow every file drop nobody handled, or the browser would navigate away from the dashboard to show the file.
  e.preventDefault();
  if (files.length === 1) offer(await readAgentFile(files[0]!));
  else if (files.length > 1) offer({ name: "files", error: MANY_FILES });
}

/** Pulls the files the macOS app queued (the queue is cleared by the pull) and offers each. */
export async function pullNativeAgentFiles(offer: (o: AgentFileOffer) => void = offerAgentFile): Promise<void> {
  for (const f of await takeAgentFiles()) offer({ name: f.name, text: f.text });
}

/** Starts the window drop listener and the native pulls (once now for a cold start, again on every nudge); returns the stop function. */
export function installAgentFileListeners(): () => void {
  const drop = (e: DragEvent) => void handleDrop(e);
  // A drop only fires where dragover was cancelled; leave drags another zone already took.
  const over = (e: DragEvent) => { if (!e.defaultPrevented && carriesFiles(e)) e.preventDefault(); };
  // Window listeners run in the order they were added, and the Workspace composer adds its own when its page mounts. Ours must
  // look at `defaultPrevented` last, so every file drag moves it to the end of the list before the drop can happen.
  const last = (e: DragEvent) => {
    if (!carriesFiles(e)) return;
    window.removeEventListener("drop", drop);
    window.addEventListener("drop", drop);
  };
  const nudge = () => void pullNativeAgentFiles();
  window.addEventListener("drop", drop);
  window.addEventListener("dragenter", last);
  window.addEventListener("dragover", over);
  window.addEventListener(NATIVE_EVENT, nudge);
  nudge();
  return () => {
    window.removeEventListener("drop", drop);
    window.removeEventListener("dragenter", last);
    window.removeEventListener("dragover", over);
    window.removeEventListener(NATIVE_EVENT, nudge);
  };
}
