import type { WorkspaceRoot } from "./workspace.client.ts";

// The macOS app's bridge (native/macos/WorkspaceBridge.swift): only the app has `webkit.messageHandlers.cmWorkspace`.
// The page can ask for the folder panel and learn the outcome; it never sends or receives a path.

export type OpenFolderReply =
  | { ok: true; openedAt: string }
  | { ok: false; reason: "cancelled" | "refused" | "failed"; message?: string };

interface Handler { postMessage(message: unknown): Promise<unknown> }

const handler = (): Handler | undefined =>
  (globalThis as { webkit?: { messageHandlers?: { cmWorkspace?: Handler } } }).webkit?.messageHandlers?.cmWorkspace;

const REASONS = new Set(["cancelled", "refused", "failed"]);
const failed = (message: string): OpenFolderReply => ({ ok: false, reason: "failed", message });

/** True inside the macOS app. */
export const hasNativeBridge = (): boolean => typeof handler()?.postMessage === "function";

/** Opens the app's folder panel; resolves with the outcome and never throws. */
export async function openFolder(): Promise<OpenFolderReply> {
  const bridge = handler();
  if (!bridge) return failed("Open Folder is only available in the claude-manager app");
  try {
    const r = (await bridge.postMessage({ type: "openFolder" })) as Partial<{ ok: boolean; openedAt: string; reason: string; message: string }> | null;
    if (r?.ok === true && typeof r.openedAt === "string") return { ok: true, openedAt: r.openedAt };
    if (r?.ok === false && typeof r.reason === "string" && REASONS.has(r.reason)) {
      return { ok: false, reason: r.reason as "cancelled" | "refused" | "failed", message: typeof r.message === "string" ? r.message : undefined };
    }
    return failed("the app sent an unexpected reply");
  } catch (err) {
    return failed(`the app did not answer: ${(err as Error).message}`);
  }
}

/** The folder just opened, as the roots list shows it. */
export const rootForOpened = (roots: readonly WorkspaceRoot[], openedAt: string): WorkspaceRoot | undefined =>
  roots.find((r) => r.openedAt === openedAt);

/** An agent file the app was asked to open (double-click, Open With): its base name and text; never a path. */
export interface NativeAgentFile { name: string; text: string }

/** Takes (and clears) the agent files the app has queued; [] outside the app, and when the app does not answer. */
export async function takeAgentFiles(): Promise<NativeAgentFile[]> {
  const bridge = handler();
  if (!bridge) return [];
  try {
    const r = (await bridge.postMessage({ type: "takeAgentFiles" })) as { files?: unknown } | null;
    if (!Array.isArray(r?.files)) return [];
    return r.files.filter((f): f is NativeAgentFile => typeof f?.name === "string" && typeof f?.text === "string");
  } catch (err) {
    console.warn("the app did not hand over its agent files", err);
    return [];
  }
}

/** Outcome of saving an agent file through the app's Save panel. */
export type SaveAgentReply = { path: string; shown: string } | { cancelled: true };

/** Saves `text` as `<name>.agent` through the app's Save panel; throws with the app's reason on failure. */
export async function saveAgentFile(name: string, text: string): Promise<SaveAgentReply> {
  const bridge = handler();
  if (!bridge) throw new Error("saving a file is only available in the claude-manager app");
  const r = (await bridge.postMessage({ type: "saveAgentFile", name, text })) as { path?: unknown; shown?: unknown; cancelled?: unknown } | null;
  if (r?.cancelled === true) return { cancelled: true };
  if (typeof r?.path === "string") return { path: r.path, shown: typeof r.shown === "string" ? r.shown : r.path };
  throw new Error("the app sent an unexpected reply");
}

/** Shows a file this session saved in Finder; the app refuses any other path. */
export async function revealInFinder(path: string): Promise<void> {
  await handler()?.postMessage({ type: "revealInFinder", path });
}
