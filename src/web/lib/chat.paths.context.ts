import { createContext, useEffect, useState } from "react";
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

/**
 * The files among a message's paths: asks the server once for all of them (a streaming message is not asked: its last path is still being typed).
 * Resolves to a map from the path as written to what exists; a path that does not exist, or a check that failed, is absent.
 */
export function useFileInfos(parts: readonly PathPart[], root: string | undefined, enabled: boolean): ReadonlyMap<string, FileInfo> {
  const paths = candidatePaths(parts);
  const key = paths.join("\n");
  const [found, setFound] = useState<ReadonlyMap<string, FileInfo>>(new Map());
  useEffect(() => {
    if (!enabled || !key) return;
    let live = true;
    void Promise.all(key.split("\n").map(async (p) => [p, await lookupPath(root, p).catch(() => null)] as const)).then((rows) => {
      if (live) setFound(new Map(rows.flatMap(([p, info]) => (info ? [[p, info] as const] : []))));
    });
    return () => { live = false; };
  }, [key, root, enabled]);
  return found;
}
