// The request's title in its details, with the pencil that turns it into a field.
import { useId, useRef, useState } from "react";
import { Pencil } from "lucide-react";
import type { RequestRow } from "../../tasks/requests.types.ts";
import { report, type Notice } from "@/components/requests.actions.tsx";
import { Button } from "@/components/ui/button.tsx";
import { inputClass } from "@/components/requests.input.ts";
import { rename } from "@/lib/requests.act.ts";
import { renameWhy, REQUEST_WORDS } from "@/lib/requests.words.ts";
import { taskText } from "@/lib/workspace.team.ts";

export function RequestTitle({ project, row, hidePaths, tell, onTyping }: { project: string; row: RequestRow; hidePaths: boolean | undefined; tell: (n: Notice) => void; onTyping?: (typing: boolean) => void }) {
  const t = REQUEST_WORDS();
  const fieldId = useId();
  const whyId = useId();
  const [draft, setDraft] = useState<string | null>(null);
  const [refused, setRefused] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  // Set on closing the field, so the pencil takes the focus back when it shows again.
  const back = useRef(false);
  const close = () => { back.current = true; setDraft(null); setRefused(null); onTyping?.(false); };
  const save = async (value: string) => {
    const title = value.replace(/\s+/g, " ").trim();
    if (title === row.title) return close();
    setSaving(true);
    setRefused(null);
    const out = await rename(project, row, title);
    setSaving(false);
    if (!out) return;
    if (!out.ok) return setRefused(renameWhy(out.refused));
    close();
    report(out, t.said.renamed, tell);
  };
  if (draft === null) {
    return (
      <div className="flex min-w-0 items-start gap-1">
        <span className="min-w-0 text-sm font-medium break-words">{taskText(row.title, hidePaths)}</span>
        <Button ref={(el: HTMLButtonElement | null) => { if (el && back.current) { back.current = false; el.focus(); } }} type="button" size="xs" variant="ghost" className="shrink-0 max-sm:h-11 max-sm:min-w-11" aria-label={t.rename} title={t.rename} onClick={() => { setDraft(row.title); onTyping?.(true); }}>
          <Pencil aria-hidden className="size-3.5" />
        </Button>
      </div>
    );
  }
  return (
    <form className="flex min-w-0 flex-col gap-1.5"onSubmit={(e) => { e.preventDefault(); if (!saving) void save(draft); }}>
      <label htmlFor={fieldId} className="text-xs font-medium text-muted-foreground">{t.rename}</label>
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <input id={fieldId} autoFocus value={draft} aria-invalid={refused !== null} aria-describedby={refused ? whyId : undefined} className={`${inputClass} min-w-0 flex-1 basis-48`} onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(); } }} />
        <Button type="submit" size="sm" className="max-sm:h-11" disabled={saving}>{t.save}</Button>
        <Button type="button" size="sm" variant="ghost" className="max-sm:h-11" onClick={close}>{t.cancel}</Button>
      </div>
      {refused && <p id={whyId} role="alert" className="text-xs text-tone-danger-fg">{refused}</p>}
    </form>
  );
}
