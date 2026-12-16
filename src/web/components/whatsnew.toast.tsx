import { useCallback, useEffect, useState } from "react";
import type { WhatsnewView } from "../../whatsnew/whatsnew.types.ts";
import { Toast } from "@/components/toaster.tsx";
import { hashHref } from "@/lib/hash.route.ts";
import { markToast, toastDue, toastKey, toastText, useWhatsnew, WHATSNEW_PATH } from "@/lib/whatsnew.client.ts";

/** How long the update toast stays before it closes itself. */
export const UPDATE_TOAST_MS = 12_000;

/** Closes the toast on Esc and after UPDATE_TOAST_MS; returns the cleanup. `target` is the document in the app. */
export function armUpdateToast(onClose: () => void, target: Pick<Document, "addEventListener" | "removeEventListener">): () => void {
  const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
  const timer = setTimeout(onClose, UPDATE_TOAST_MS);
  target.addEventListener("keydown", onKey);
  return () => { clearTimeout(timer); target.removeEventListener("keydown", onKey); };
}

/** The toast itself, without data hooks (tests render it): "Updated to <v> · N changes" and View. Esc, X or UPDATE_TOAST_MS closes it. */
export function UpdateToast({ view, onClose }: { view: Pick<WhatsnewView, "version" | "unread">; onClose: () => void }) {
  useEffect(() => armUpdateToast(onClose, document), [onClose]);
  return (
    <Toast tone="info" autoDismissMs={0} onClose={onClose}>
      <span className="font-medium">{toastText(view)}</span>{" "}
      <a href={hashHref(WHATSNEW_PATH)} onClick={onClose} className="font-medium underline underline-offset-2">View</a>
    </Toast>
  );
}

/**
 * The first run after an update: a non-blocking toast, once per build. It is remembered as shown the moment it appears
 * (so a reload does not show it again); it does not mark any change as seen, the unread dot stays.
 */
export function WhatsnewToast({ dataVersion }: { dataVersion?: number }) {
  const { view } = useWhatsnew(dataVersion);
  const [shown, setShown] = useState<Pick<WhatsnewView, "version" | "unread"> | null>(null);
  const due = toastDue(view);
  useEffect(() => {
    if (!due || !view) return;
    setShown({ version: view.version, unread: view.unread });
    markToast(toastKey(view)).catch((e: unknown) => console.warn(`whatsnew: remembering the update toast failed: ${(e as Error).message}`));
  }, [due, view]);
  const close = useCallback(() => setShown(null), []);
  return shown ? <UpdateToast view={shown} onClose={close} /> : null;
}
