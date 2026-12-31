import { useCallback, useEffect, useState } from "react";
import { words } from "../../lang/lang.ts";
import type { WhatsnewView } from "../../whatsnew/whatsnew.types.ts";
import { Toast } from "@/components/toaster.tsx";
import { Button, buttonVariants } from "@/components/ui/button.tsx";
import { GoBackConfirm } from "@/components/update.back.tsx";
import { useUpdate } from "@/components/update.card.tsx";
import { useWriteMode } from "@/lib/agent.write.ts";
import { useBuildWatch } from "@/lib/build.watch.ts";
import { hashHref } from "@/lib/hash.route.ts";
import { useDashboardPlace } from "@/lib/remote.only.ts";
import { mayUpdateHere } from "@/lib/update.dialog.ts";
import { firstStart, markToast, toastDue, toastKey, toastText, useWhatsnew, WHATSNEW_PATH } from "@/lib/whatsnew.client.ts";

/** How long the update toast stays before it closes itself. */
export const UPDATE_TOAST_MS = 10_000;

/** Closes the toast on Esc and after UPDATE_TOAST_MS; returns the cleanup. `target` is the document in the app. */
export function armUpdateToast(onClose: () => void, target: Pick<Document, "addEventListener" | "removeEventListener">): () => void {
  const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
  const timer = setTimeout(onClose, UPDATE_TOAST_MS);
  target.addEventListener("keydown", onKey);
  return () => { clearTimeout(timer); target.removeEventListener("keydown", onKey); };
}

const SAY = words({ view: "View", goBack: (v: string) => `Go back to ${v}` }, { view: "Lihat", goBack: (v) => `Kembali ke ${v}` });

/** The toast itself, without data hooks (tests render it): "Updated to <v> · N changes", View and, with `goBack`, Go back to that version. Esc, X or UPDATE_TOAST_MS closes it. */
export function UpdateToast({ view, onClose, goBack }: { view: Pick<WhatsnewView, "version" | "unread">; onClose: () => void; goBack?: { to: string; onClick: () => void } }) {
  useEffect(() => armUpdateToast(onClose, document), [onClose]);
  return (
    <Toast tone="info" autoDismissMs={0} onClose={onClose}>
      <span className="font-medium">{toastText(view)}</span>
      <div className="mt-2 flex flex-wrap gap-2">
        <a href={hashHref(WHATSNEW_PATH)} onClick={onClose} className={buttonVariants({ size: "xs", variant: "outline" })}>{SAY().view}</a>
        {goBack && <Button type="button" size="xs" variant="outline" onClick={() => { goBack.onClick(); onClose(); }}>{SAY().goBack(goBack.to)}</Button>}
      </div>
    </Toast>
  );
}

/**
 * The first run after an update: a non-blocking toast, once per build. It is remembered as shown the moment it appears
 * (so a reload does not show it again); it does not mark any change as seen, the unread dot stays. A brand-new install only
 * remembers the build, so the toast first shows after a real update.
 */
export function WhatsnewToast({ dataVersion }: { dataVersion?: number }) {
  const { view } = useWhatsnew(dataVersion);
  const [shown, setShown] = useState<Pick<WhatsnewView, "version" | "unread"> | null>(null);
  const due = toastDue(view);
  const first = !!view && firstStart(view);
  useEffect(() => {
    if (!view || (!due && !first)) return;
    if (!first) setShown({ version: view.version, unread: view.unread });
    markToast(toastKey(view)).catch((e: unknown) => console.warn(`whatsnew: remembering the update toast failed: ${(e as Error).message}`));
  }, [due, first, view]);
  const close = useCallback(() => setShown(null), []);
  const update = useUpdate();
  const mayAct = mayUpdateHere(useDashboardPlace(), useWriteMode());
  const previous = mayAct ? update.view?.previous?.version : undefined;
  // Kept apart from the toast, so the question stays when the toast has gone.
  const [back, setBack] = useState<{ to: string; from: string } | null>(null);
  const current = update.view?.current;
  return (
    <>
      {shown && <UpdateToast view={shown} onClose={close} goBack={previous && current ? { to: previous, onClick: () => setBack({ to: previous, from: current }) } : undefined} />}
      {back && <GoBackConfirm open to={back.to} from={back.from} openShells={update.store.openShells} onClose={() => setBack(null)} />}
      <ReloadBanner />
    </>
  );
}

/** The banner's words while a newer build waits for its safe moment. */
export const RELOAD_WORDS = words(
  { text: "A new version is ready", action: "Reload" },
  { text: "Versi baru sudah siap", action: "Muat ulang" },
);

/** The banner itself, without data hooks (tests render it): one Reload button; X hides it, the reload still comes later. */
export function ReloadNotice({ onReload, onClose }: { onReload: () => void; onClose: () => void }) {
  const say = RELOAD_WORDS();
  return <Toast tone="info" autoDismissMs={0} action={{ label: say.action, onClick: onReload }} onClose={onClose}><span className="font-medium">{say.text}</span></Toast>;
}

/** Follows the server's build (lib/build.watch.ts) and shows the Reload banner when this tab runs an older one. */
function ReloadBanner() {
  const { state, reload, dismiss } = useBuildWatch();
  return state.banner ? <ReloadNotice onReload={reload} onClose={dismiss} /> : null;
}
