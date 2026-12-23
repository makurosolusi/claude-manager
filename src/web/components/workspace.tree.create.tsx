import { useState, type KeyboardEvent } from "react";
import { FilePlus, FolderPlus } from "lucide-react";
import { reasonOf } from "@/components/workspace.tree.ops.tsx";
import { untrackedOpNote } from "@/lib/workspace.changes.ts";
import { words } from "../../lang/lang.ts";
import { nameProblem } from "@/lib/workspace.files.menu.ts";
import { fileOp, joinPath } from "@/lib/workspace.files.ts";

const SAY = words(
  { newFile: "New file name", newFolder: "New folder name", file: "File name", folder: "Folder name" },
  { newFile: "Nama file baru", newFolder: "Nama folder baru", file: "Nama file", folder: "Nama folder" },
);

export type NewKind = "file" | "folder";
interface Deps {
  root: string;
  refresh: (dir: string) => void;
  expand: (dir: string, on: boolean) => void;
  onOpenFile: (path: string) => void;
  say: (note: string | null) => void;
}

/** The in-tree "new file / new folder" input: where it sits (`at`), and the create call. Enter runs `submit`, Esc `cancel`. */
export function useInlineCreate({ root, refresh, expand, onOpenFile, say }: Deps) {
  const [at, setAt] = useState<{ kind: NewKind; dir: string } | null>(null);
  /** Creates `name` in the open input's folder; resolves to the error to show under the input, or null when it worked. */
  const submit = async (name: string): Promise<string | null> => {
    if (!at) return null;
    const problem = nameProblem(name);
    if (problem) return problem;
    const path = joinPath(at.dir, name.trim());
    try {
      const r = await fileOp(root, at.kind === "file" ? { op: "create", path, text: "" } : { op: "mkdir", path });
      if (r.tracked === false) say(untrackedOpNote());
      refresh(at.dir);
      expand(at.dir, true);
      setAt(null);
      if (at.kind === "file") onOpenFile(path);
      return null;
    } catch (e) {
      return reasonOf(e, name.trim());
    }
  };
  return { at, start: (kind: NewKind, dir: string) => { expand(dir, true); setAt({ kind, dir }); }, cancel: () => setAt(null), submit };
}

/** A tree row holding a name input. Enter creates (an error stays under the input), Esc or leaving it empty cancels; its keys never reach the tree. */
export function NewItemRow({ kind, depth, onSubmit, onCancel }: { kind: NewKind; depth: number; onSubmit: (name: string) => Promise<string | null>; onCancel: () => void }) {
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const Icon = kind === "file" ? FilePlus : FolderPlus;
  const onKey = (e: KeyboardEvent) => {
    e.stopPropagation();
    if (e.key === "Escape") { e.preventDefault(); onCancel(); return; }
    if (e.key !== "Enter" || busy) return;
    e.preventDefault();
    setBusy(true);
    onSubmit(name).then(setError).finally(() => setBusy(false));
  };
  return (
    <div role="presentation" style={{ paddingLeft: `${8 + depth * 12 + 18}px` }} className="flex flex-col gap-0.5 pr-2 py-0.5">
      <label className="flex items-center gap-1.5">
        <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        <span className="sr-only">{kind === "file" ? SAY().newFile : SAY().newFolder}</span>
        <input autoFocus value={name} disabled={busy} onChange={(e) => { setName(e.target.value); setError(null); }} onKeyDown={onKey} onBlur={() => { if (!name && !error) onCancel(); }}
          autoComplete="off" spellCheck={false} aria-invalid={error ? true : undefined} placeholder={kind === "file" ? SAY().file : SAY().folder}
          className="h-6 min-w-0 flex-1 rounded-sm border border-ring bg-background px-1.5 text-[13px] outline-hidden max-lg:h-9 max-lg:text-base" />
      </label>
      {error && <p role="alert" className="pl-5.5 text-xs text-tone-danger-fg">{error}</p>}
    </div>
  );
}
