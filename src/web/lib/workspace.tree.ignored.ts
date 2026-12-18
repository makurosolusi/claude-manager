import { useEffect, useState } from "react";
import { readText } from "./workspace.files.ts";
import { DEFAULT_IGNORED, parseIgnore } from "./workspace.tree.ts";

/** Folder names to mute: the fixed list plus the plain names in the project's `.gitignore`. `present` is whether the root listing
 *  has one (no request, so no 404 in the console, when it does not; a file past the first page is not read). */
export function useIgnored(root: string, present: boolean): ReadonlySet<string> {
  const [names, setNames] = useState<ReadonlySet<string>>(DEFAULT_IGNORED);
  useEffect(() => {
    let alive = true;
    setNames(DEFAULT_IGNORED);
    if (!present) return;
    // An unreadable file leaves the fixed list; the tree works the same either way.
    readText(root, ".gitignore").then((f) => alive && setNames(new Set([...DEFAULT_IGNORED, ...parseIgnore(f.text)])), () => alive && setNames(DEFAULT_IGNORED));
    return () => { alive = false; };
  }, [root, present]);
  return names;
}
