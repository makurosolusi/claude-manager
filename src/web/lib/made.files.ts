import type { ChangeEntry } from "../../host/shadow.types.ts";

// The files a chat's turns made that are a result in themselves (C11): pages, documents, pictures. Code stays with "3 files changed".

const RESULT = /\.(?:html?|pdf|md|txt|csv|tsv|docx?|xlsx?|pptx?|svg|png|jpe?g|gif|webp|avif|mp4|webm|mp3|wav|zip)$/i;
/** Settings and tools keep their files in folders like `.claude/`. */
const HIDDEN = /(?:^|\/)\./;

export interface MadeFile { path: string; name: string; folder: string }

/** True for a file that can be a result: a page, document, picture or recording, not code. */
export const isResultFile = (path: string): boolean => RESULT.test(path);

/** Newest first, each once; one that was deleted or undone since is gone. `entries` come newest first, as the change history gives them. */
export function madeFiles(entries: readonly ChangeEntry[], chat: string): MadeFile[] {
  const seen = new Set<string>();
  const out: MadeFile[] = [];
  for (const e of entries) {
    if (e.state !== "done") continue;
    for (const f of e.files) {
      if (seen.has(f.path)) continue;
      if (f.status === "deleted") { seen.add(f.path); continue; }
      if (f.status !== "added" || e.kind === "manual") continue;
      seen.add(f.path);
      if (e.managerId !== chat || !isResultFile(f.path) || HIDDEN.test(f.path)) continue;
      const cut = f.path.lastIndexOf("/") + 1;
      out.push({ path: f.path, name: f.path.slice(cut), folder: f.path.slice(0, Math.max(0, cut - 1)) });
    }
  }
  return out;
}
