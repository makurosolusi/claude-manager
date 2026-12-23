import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button.tsx";
import { focusInitial } from "@/lib/dialog.focus.ts";
import { LIMITS } from "@/lib/workspace.sidebar.ops.ts";
import type { ProjectNode } from "@/lib/workspace.sidebar.model.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  { title: "Rename project", about: "Sets the name shown here. The folder on disk keeps its name; leave it empty to go back to that name.", name: "Project name", cancel: "Cancel", save: "Save" },
  { title: "Ganti nama proyek", about: "Ini nama yang tampil di sini. Folder di disk tidak berubah namanya; kosongkan untuk kembali ke nama folder.", name: "Nama proyek", cancel: "Tidak jadi", save: "Simpan" },
);

/** Rename… dialog; an empty name resets to the folder name. */
export function RenameProjectDialog({ node, current, onCancel, onSave }: { node: ProjectNode | null; current: string; onCancel: () => void; onSave: (id: string, name: string) => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [text, setText] = useState("");
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (node && !d.open) { setText(current); d.showModal(); focusInitial(d, input.current); input.current?.select(); } else if (!node && d.open) d.close();
  }, [node]); // `current` is read once, when the dialog opens
  return (
    <dialog ref={ref} aria-label={SAY().title} onCancel={(e) => { e.preventDefault(); onCancel(); }}
      className="m-auto w-[min(26rem,calc(100vw-2rem))] rounded-lg border border-border bg-card p-5 text-card-foreground shadow-lg backdrop:bg-black/50">
      <form onSubmit={(e) => { e.preventDefault(); if (node) onSave(node.root.id, text); }}>
        <h2 className="text-base font-semibold">{SAY().title}</h2>
        <p className="mt-1 text-sm text-muted-foreground">{SAY().about}</p>
        <input ref={input} aria-label={SAY().name} value={text} maxLength={LIMITS.name} onChange={(e) => setText(e.target.value)}
          className="mt-3 h-9 w-full rounded-md border bg-background px-2 text-sm outline-hidden focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50" />
        <div className="mt-4 flex justify-end gap-2">
          <Button type="button" variant="outline" onClick={onCancel}>{SAY().cancel}</Button>
          <Button type="submit">{SAY().save}</Button>
        </div>
      </form>
    </dialog>
  );
}
