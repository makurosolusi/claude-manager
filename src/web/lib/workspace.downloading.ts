import { useCallback, useRef, useState } from "react";
import { downloadFile, whyFailed } from "./workspace.files.ts";

/** Which project paths are being downloaded: a path is busy from the click until the browser's download starts (see `downloadFile`).
 *  `start` ignores a path that is already busy; a failure goes to `onError` in the owner's words. `estimate` is a folder's zip size in bytes
 *  once known (a plain browser download has no progress the page can read, so this is the size to expect, not a percent). */
export function useDownloading(root: string, onError: (text: string) => void): { busy: ReadonlySet<string>; estimate: ReadonlyMap<string, number>; start: (path: string) => void } {
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  const [estimate, setEstimate] = useState<ReadonlyMap<string, number>>(new Map());
  const live = useRef(new Set<string>());
  const start = useCallback((path: string) => {
    if (live.current.has(path)) return;
    live.current.add(path);
    setBusy(new Set(live.current));
    downloadFile(root, path, undefined, (l) => { if (l.estimate !== undefined) setEstimate((m) => new Map(m).set(path, l.estimate!)); })
      .catch((e: unknown) => onError(whyFailed(e)))
      .finally(() => {
        live.current.delete(path);
        setBusy(new Set(live.current));
        setEstimate((m) => { const n = new Map(m); n.delete(path); return n; });
      });
  }, [root, onError]);
  return { busy, estimate, start };
}
