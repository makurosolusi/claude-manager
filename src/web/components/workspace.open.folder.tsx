import { useState, type ReactNode } from "react";
import { hashHref } from "@/lib/hash.route.ts";
import { openFolder, type OpenFolderReply } from "@/lib/native.bridge.ts";
import { words } from "../../lang/lang.ts";

/** Where a finished Open Folder goes: the Workspace selects the folder by its `openedAt` (see `rootForOpened`). */
export const openedHref = (openedAt: string): string => hashHref("/workspace", { opened: openedAt });

const SAY = words(
  { refused: "That folder can't be opened", failed: "Could not open the folder", silent: "the app did not say why" },
  { refused: "Folder itu tidak bisa dibuka", failed: "Folder tidak bisa dibuka", silent: "aplikasi tidak memberi tahu sebabnya" },
);

/** The words for a reply the owner should hear about; null for success and for a cancelled panel. */
export function openFolderFailure(r: OpenFolderReply): string | null {
  if (r.ok || r.reason === "cancelled") return null;
  const t = SAY();
  return `${r.reason === "refused" ? t.refused : t.failed}: ${r.message ?? t.silent}`;
}

/** "Open Folder…": the macOS app's folder panel. Render it only when `hasNativeBridge()`; a refusal or failure shows under it. */
export function OpenFolderButton({ className, children, onDone, role }: { className: string; children: ReactNode; onDone?: () => void; /** Set in a menu, so its arrow keys reach the button. */ role?: "menuitem" }) {
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const run = async () => {
    setBusy(true);
    setFailure(null);
    const r = await openFolder();
    setBusy(false);
    setFailure(openFolderFailure(r));
    if (r.ok) { location.hash = openedHref(r.openedAt); onDone?.(); }
  };
  return (
    <>
      <button type="button" role={role} disabled={busy} onClick={() => void run()} className={className}>{children}</button>
      {failure && <p role="alert" className="px-3 py-1 text-xs text-tone-danger-fg">{failure}</p>}
    </>
  );
}
