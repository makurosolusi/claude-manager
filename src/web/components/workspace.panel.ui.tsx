import type { ReactNode } from "react";
import { Toast } from "@/components/toaster.tsx";
import { Button } from "@/components/ui/button.tsx";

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
  const both = action && also ? [action, also] : undefined;
  return (
    // 0, not unset: a toast with an action would otherwise close itself.
    <Toast tone={tone} onClose={onClose} autoDismissMs={tone === "success" ? TOAST_MS : 0} action={both ? undefined : action ?? also}>
      {text}
      {both && (
        <div className="mt-2 flex flex-wrap gap-2">
          {both.map((a) => <Button key={a.label} type="button" size="xs" variant="outline" onClick={() => { onClose(); a.onClick(); }}>{a.label}</Button>)}
        </div>
      )}
    </Toast>
  );
}
