import { useState } from "react";
import { topLevel } from "@/components/workspace.tree.ops.tsx";
import { UNTRACKED_OP_NOTE } from "@/lib/workspace.changes.ts";
import { fileOp, parentOf, whyFailed, type TreeItem } from "@/lib/workspace.files.ts";

interface Deps {
  root: string;
  refresh: (dir: string) => void;
  expand: (dir: string, on: boolean) => void;
  say: (note: string | null) => void;
  toast: (text: string) => void;
}

/** Copy / Paste / Duplicate of tree items: the copied paths are held in the page, and a paste asks the server to copy each into a folder (it adds " copy" on a name clash). */
export function useTreeClip({ root, refresh, expand, say, toast }: Deps) {
  const [clip, setClip] = useState<readonly string[]>([]);
  /** Copies each of `paths` into `dir`; failures are named in a note, the rest still go through. */
  const copyInto = async (paths: readonly string[], dir: string) => {
    let done = 0;
    let tracked = true;
    const failed: string[] = [];
    for (const from of paths) {
      try {
        tracked &&= (await fileOp(root, { op: "copy", from, dir })).tracked !== false;
        done++;
      } catch (e) {
        failed.push(`${from}: ${whyFailed(e)}`);
      }
    }
    if (done) { refresh(dir); expand(dir, true); }
    if (failed.length) say(`Could not copy ${failed.length === 1 ? "" : `${failed.length} items. `}${failed.join(" ")}`);
    else say(tracked ? null : UNTRACKED_OP_NOTE);
    if (done) toast(done === 1 ? "Copied here" : `Copied ${done} items here`);
  };
  return {
    clip,
    copy: (items: readonly TreeItem[]) => { const paths = topLevel(items).map((i) => i.path); setClip(paths); toast(paths.length === 1 ? "Copied" : `Copied ${paths.length} items`); },
    paste: (dir: string) => (clip.length ? copyInto(clip, dir) : Promise.resolve()),
    duplicate: (item: TreeItem) => copyInto([item.path], parentOf(item.path)),
  };
}
