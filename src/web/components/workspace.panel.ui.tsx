import type { ReactNode } from "react";
import { Toast } from "@/components/toaster.tsx";

/** Here, not in workspace.panel.tsx: the header names the panel before the panel's code is loaded. */
export const PANEL_ID = "workspace-panel";
export const PANEL_TOGGLE_ID = "workspace-panel-toggle";
/** How long a "Saved" / "Uploaded" / "Undone" toast stays. */
const TOAST_MS = 3000;

/** The shared icon button and skeleton (ui/), kept here for the panel files that import them from this file. */
export { IconButton } from "@/components/ui/icon.button.tsx";
export { Skeleton } from "@/components/ui/skeleton.tsx";

/** What the panel's toast says: `tone` defaults to a self-closing success; other tones stay until closed, with an optional `action` button. */
export interface ToastSpec { text: ReactNode; tone?: "success" | "danger" | "warning" | "info"; action?: { label: string; onClick: () => void }; /** A second button, after `action`. */ also?: { label: string; onClick: () => void }; /** The file whose save conflict this is about: solving it takes the toast away. */ conflict?: string }

/** One toast in the shared stack; a success closes itself, a problem stays until it is closed. */
export function PanelToast({ text, tone = "success", action, also, onClose }: Partial<ToastSpec> & { onClose: () => void }) {
  if (!text) return null;
  return (
    <Toast tone={tone} onClose={onClose} autoDismissMs={tone === "success" ? TOAST_MS : undefined}>
      {text}
      <div className="flex gap-3">
        {[action, also].map((a) => a && <button key={a.label} type="button" onClick={() => { a.onClick(); onClose(); }} className="mt-1 rounded font-medium underline outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring">{a.label}</button>)}
      </div>
    </Toast>
  );
}
