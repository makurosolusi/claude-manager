import { useEffect, useId, useRef, useState } from "react";
import { Modal } from "@/components/managers.dialog.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import { deleteArmed } from "@/lib/divisions.list.ts";
import { DIV_SAY } from "@/lib/divisions.words.ts";

const DANGER = "border border-tone-danger-border bg-tone-danger-bg text-tone-danger-fg hover:bg-tone-danger-bg/70";

interface Props {
  name: string;
  /** The division came from a market pack: offer to fire the agents it hired. */
  fromPack?: boolean;
  open: boolean;
  busy: boolean;
  onCancel: () => void;
  onConfirm: (fireHired: boolean) => void;
}

/** Delete confirm that arms only after the division's name is typed (GitHub/Vercel pattern); Esc and Cancel close it. */
export function DivisionDeleteDialog({ name, fromPack, open, busy, onCancel, onConfirm }: Props) {
  return (
    <Modal open={open} title={DIV_SAY().deleteTitle(name)} onClose={() => { if (!busy) onCancel(); }}>
      <DeleteForm name={name} fromPack={fromPack} busy={busy} onCancel={onCancel} onConfirm={onConfirm} />
    </Modal>
  );
}

/** Body of the delete dialog (exported for tests: the Modal mounts it only while open). */
export function DeleteForm({ name, fromPack, busy, onCancel, onConfirm }: Omit<Props, "open">) {
  const id = useId();
  const [typed, setTyped] = useState("");
  const [fire, setFire] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  // showModal() runs in the Modal's effect after this one and focuses the Close button; take focus back on the next frame.
  useEffect(() => { const f = requestAnimationFrame(() => input.current?.focus()); return () => cancelAnimationFrame(f); }, []);
  const armed = deleteArmed(typed, name);
  const say = DIV_SAY();
  return (
    <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); if (armed) onConfirm(fromPack === true && fire); }}>
      <p className="text-sm text-muted-foreground">{say.deleteBody}</p>
      <div className="flex flex-col gap-1.5">
        <label htmlFor={id} className="text-sm">{say.type} <strong className="font-semibold select-all">{name}</strong> {say.toConfirm}</label>
        <Input ref={input} id={id} autoComplete="off" spellCheck={false} value={typed} onChange={(e) => setTyped(e.target.value)} />
      </div>
      {fromPack && (
        <label className="flex min-h-11 items-start gap-2 text-sm sm:min-h-0">
          <input type="checkbox" className="mt-0.5 size-4" checked={fire} disabled={busy} onChange={(e) => setFire(e.target.checked)} />
          <span>{say.fireHired}<span className="block text-xs text-muted-foreground">{say.fireKept}</span></span>
        </label>
      )}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" className="max-sm:min-h-11" disabled={busy} onClick={onCancel}>{say.cancel}</Button>
        <Button type="submit" variant="outline" className={`${DANGER} max-sm:min-h-11`} busy={busy && "tool"} disabled={!armed || busy}>{busy ? say.deleting : say.deleteDivision}</Button>
      </div>
    </form>
  );
}
