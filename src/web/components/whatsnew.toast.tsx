import { useCallback, useEffect, useState } from "react";
import type { WhatsnewView } from "../../whatsnew/whatsnew.types.ts";
import { Toast } from "@/components/toaster.tsx";
import { hashHref } from "@/lib/hash.route.ts";
import { markToast, toastDue, toastKey, toastText, useWhatsnew, WHATSNEW_PATH } from "@/lib/whatsnew.client.ts";

/** The toast itself, without data hooks (tests render it): "Updated to <v> · N changes" and View. It stays until closed. */
export function UpdateToast({ view, onClose }: { view: Pick<WhatsnewView, "version" | "unread">; onClose: () => void }) {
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
