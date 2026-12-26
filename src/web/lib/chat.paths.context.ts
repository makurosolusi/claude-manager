import { createContext, useEffect, useState, type ReactNode } from "react";
import { candidatePaths, type PathPart } from "./chat.paths.ts";
import { lookupPath, type FileInfo } from "./chat.paths.lookup.ts";

/** What a path in a chat message may do here: the project the chat belongs to (for relative paths), and how to show a file in the Files panel (absent when the panel is off). */
export interface PathContextValue {
  root: string | undefined;
  onOpenFile?: (path: string) => void;
}

export const PathContext = createContext<PathContextValue>({ root: undefined });
/** The files found among the paths of the markdown being rendered (empty outside a PathsProvider: paths stay plain text). */
export const PathInfosContext = createContext<ReadonlyMap<string, FileInfo>>(new Map());

/** How the markdown renderer lets previews stand inside a reply instead of after it. */
export interface MarkdownPlace {
  /** True for a line that must be a block of its own. */
  alone: (line: string) => boolean;
  /** The rendered blocks with their previews; `sources[i]` is the markdown of `nodes[i]`. */
  wrap: (nodes: ReactNode[], sources: string[]) => ReactNode[];
}
export const MarkdownPlaceContext = createContext<MarkdownPlace | undefined>(undefined);

/** Waits before a failed check is asked again on its own, in ms; after the last one only focus or coming back online asks. */
export const RETRY_MS: readonly number[] = [3_000, 10_000, 30_000];

/**
 * The files among a message's paths: asks the server once for all of them (a streaming message is not asked: its last path is still being typed).
 * Resolves to a map from the path as written to what exists; a path that does not exist is absent. A check that failed is asked again.
 */
export function useFileInfos(parts: readonly PathPart[], root: string | undefined, enabled: boolean): ReadonlyMap<string, FileInfo> {
  const paths = candidatePaths(parts);
  const key = paths.join("\n");
  const [found, setFound] = useState<ReadonlyMap<string, FileInfo>>(new Map());
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!enabled || !key) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const again = () => { stop(); setAttempt((n) => n + 1); };
    const stop = () => {
      clearTimeout(timer);
      if (typeof window === "undefined") return;
      window.removeEventListener("focus", again);
      window.removeEventListener("online", again);
    };
    let failed = false;
    // The lookup logs why a check failed; here it only decides that it is asked again.
    void Promise.all(key.split("\n").map(async (p) => [p, await lookupPath(root, p).catch(() => { failed = true; return null; })] as const)).then((rows) => {
      if (!live) return;
      setFound(new Map(rows.flatMap(([p, info]) => (info ? [[p, info] as const] : []))));
      if (!failed) return;
      if (RETRY_MS[attempt] !== undefined) timer = setTimeout(again, RETRY_MS[attempt]);
      if (typeof window === "undefined") return;
      window.addEventListener("focus", again);
      window.addEventListener("online", again);
    });
    return () => { live = false; stop(); };
  }, [key, root, enabled, attempt]);
  return found;
}
