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
