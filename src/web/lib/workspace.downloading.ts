import { useCallback, useRef, useState } from "react";
import { downloadFile, whyFailed } from "./workspace.files.ts";

/** Which project paths are being downloaded: a path is busy from the click until the browser's download starts (see `downloadFile`).
 *  `start` ignores a path that is already busy; a failure goes to `onError` in the owner's words. */
export function useDownloading(root: string, onError: (text: string) => void): { busy: ReadonlySet<string>; start: (path: string) => void } {
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  const live = useRef(new Set<string>());
  const start = useCallback((path: string) => {
    if (live.current.has(path)) return;
    live.current.add(path);
    setBusy(new Set(live.current));
    downloadFile(root, path)
      .catch((e: unknown) => onError(whyFailed(e)))
      .finally(() => { live.current.delete(path); setBusy(new Set(live.current)); });
  }, [root, onError]);
  return { busy, start };
}
